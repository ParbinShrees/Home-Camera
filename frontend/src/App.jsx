import { useCallback, useEffect, useState } from 'react';
import {
  Camera as CameraIcon,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  Film,
  Flashlight,
  FlipHorizontal2,
  FlipVertical2,
  HardDrive,
  Play,
  Sliders,
  Sparkles,
  Trash2,
  Usb,
  Video,
  Webhook,
  Wifi,
} from 'lucide-react';
import { CameraControls } from './components/CameraControls.jsx';
import { CameraPlayer } from './components/CameraPlayer.jsx';
import { HardwareSetupPanel } from './components/HardwareSetupPanel.jsx';
import { RecordingsPanel } from './components/RecordingsPanel.jsx';
import { SnapshotsPanel } from './components/SnapshotsPanel.jsx';
import { WebhooksPanel } from './components/WebhooksPanel.jsx';
import { api, createRealtimeSocket, formatDuration } from './lib/api.js';

const TABS = [
  { id: 'recordings', label: 'Recordings', icon: Film },
  { id: 'snapshots', label: 'Snapshots', icon: CameraIcon },
  { id: 'controls', label: 'Camera Tuning', icon: Sliders },
  { id: 'webhooks', label: 'Webhooks & Events', icon: Webhook },
  { id: 'hardware', label: 'Cloud Storage & Setup', icon: Cloud },
];

const QUALITY_PRESETS = [
  { id: 'fast', label: 'Fast', framesize: 7, quality: 16, hint: 'VGA • lowest latency' },
  { id: 'balanced', label: 'Balanced', framesize: 8, quality: 12, hint: 'SVGA • recommended' },
  { id: 'sharp', label: 'Sharp', framesize: 10, quality: 10, hint: 'HD 720p • high detail' },
];

export default function App() {
  const [cameras, setCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState(null);
  const [showSimulator, setShowSimulator] = useState(false);
  const [viewMode, setViewMode] = useState('live'); // 'live' | 'dvr' | 'recording'
  const [selectedRecording, setSelectedRecording] = useState(null);
  const [recordings, setRecordings] = useState([]);
  const [snapshots, setSnapshots] = useState([]);
  const [events, setEvents] = useState([]);
  const [webhooks, setWebhooks] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [health, setHealth] = useState(null);
  const [serialStatus, setSerialStatus] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [activeTab, setActiveTab] = useState('recordings');
  const [busyAction, setBusyAction] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, tone = 'info') => {
    setToast({ message, tone, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // Fast initial load: fetch cameras first so live video starts immediately without blocking
  const loadCamerasFast = useCallback(async () => {
    try {
      const camRes = await api.getCameras();
      const list = camRes.cameras || [];
      setCameras(list);
      setSelectedCameraId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id || null;
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [showToast]);

  const loadHealth = useCallback(async () => {
    try {
      const h = await api.getHealth();
      setHealth(h);
    } catch {
      // Non-blocking
    }
  }, []);

  const loadWebhooksData = useCallback(async () => {
    try {
      const [whRes, delRes] = await Promise.all([
        api.getWebhooks(),
        api.getWebhookDeliveries(),
      ]);
      setWebhooks(whRes.webhooks || []);
      setDeliveries(delRes.deliveries || []);
    } catch {
      // Ignore transient errors
    }
  }, []);

  const loadSerialPorts = useCallback(async () => {
    try {
      const res = await api.scanSerialPorts();
      setSerialStatus(res);
    } catch {
      // Non-blocking
    }
  }, []);

  const loadCameraMedia = useCallback(async (cameraId) => {
    if (!cameraId) return;
    try {
      const [recRes, snapRes, evRes] = await Promise.all([
        api.getRecordings(cameraId),
        api.getSnapshots(cameraId),
        api.getEvents(cameraId),
      ]);
      setRecordings(recRes.recordings || []);
      setSnapshots(snapRes.snapshots || []);
      setEvents(evRes.events || []);
    } catch {
      // Ignore transient errors
    }
  }, []);

  // Boot sequence: camera stream first, health in parallel, secondary metadata lazily
  useEffect(() => {
    loadCamerasFast();
    loadHealth();
    const bgTimer = setTimeout(() => {
      loadSerialPorts();
    }, 800);
    return () => clearTimeout(bgTimer);
  }, [loadCamerasFast, loadHealth, loadSerialPorts]);

  useEffect(() => {
    if (selectedCameraId) {
      loadCameraMedia(selectedCameraId);
    }
  }, [selectedCameraId, loadCameraMedia]);

  // Lazy-load tab-specific endpoints when user opens them
  useEffect(() => {
    if (activeTab === 'webhooks') {
      loadWebhooksData();
    } else if (activeTab === 'hardware' && !serialStatus) {
      loadSerialPorts();
    }
  }, [activeTab, loadWebhooksData, loadSerialPorts, serialStatus]);

  useEffect(() => {
    const disconnect = createRealtimeSocket(
      (msg) => {
        if (!msg?.type) return;
        if (
          msg.type.startsWith('camera:') ||
          msg.type.startsWith('recording:') ||
          msg.type.startsWith('snapshot:')
        ) {
          loadCamerasFast();
          if (selectedCameraId) loadCameraMedia(selectedCameraId);
        }
        if (msg.type === 'webhook:delivered') {
          api.getWebhookDeliveries().then((r) => setDeliveries(r.deliveries || [])).catch(() => {});
        }
      },
      (connected) => setWsConnected(connected)
    );
    return disconnect;
  }, [selectedCameraId, loadCamerasFast, loadCameraMedia]);

  const selectedCamera = cameras.find((c) => c.id === selectedCameraId) || null;
  const onlinePhysicalCam = cameras.find((c) => !c.isSimulator && c.status === 'ONLINE') || null;
  const hasPhysicalCam = cameras.some((c) => !c.isSimulator);
  const isCloudHost = Boolean(serialStatus?.platform && serialStatus.platform !== 'win32');

  const visibleCameras =
    hasPhysicalCam && !showSimulator
      ? cameras.filter((c) => !c.isSimulator || c.id === selectedCameraId)
      : cameras;

  const handleStartRecording = useCallback(async () => {
    if (!selectedCamera) return;
    setBusyAction('start-rec');
    try {
      await api.startRecording(selectedCamera.id);
      showToast('MP4 recording started', 'success');
      await loadCamerasFast();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  }, [selectedCamera, showToast, loadCamerasFast, loadCameraMedia]);

  const handleStopRecording = useCallback(async () => {
    if (!selectedCamera) return;
    setBusyAction('stop-rec');
    try {
      await api.stopRecording(selectedCamera.id);
      showToast('MP4 recording saved', 'success');
      await loadCamerasFast();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  }, [selectedCamera, showToast, loadCamerasFast, loadCameraMedia]);

  const handleSnapshot = useCallback(async () => {
    if (!selectedCamera) return;
    setBusyAction('snapshot');
    try {
      await api.captureSnapshot(selectedCamera.id);
      showToast('Snapshot saved', 'success');
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  }, [selectedCamera, showToast, loadCameraMedia]);

  const handleSimulateMotion = useCallback(async () => {
    if (!selectedCamera) return;
    setBusyAction('motion');
    try {
      await api.simulateMotion(selectedCamera.id);
      showToast('Motion alert dispatched & recording started', 'success');
      await loadCamerasFast();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  }, [selectedCamera, showToast, loadCamerasFast, loadCameraMedia]);

  const handleControl = useCallback(
    async (variable, val) => {
      if (!selectedCamera) return;
      try {
        await api.controlCamera(selectedCamera.id, variable, val);
        await loadCamerasFast();
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
    [selectedCamera, loadCamerasFast, showToast]
  );

  const handleToggleFlash = useCallback(async () => {
    if (!selectedCamera) return;
    const isOn = Number(selectedCamera.settings?.flash || 0) > 0;
    await handleControl('flash', isOn ? 0 : 180);
  }, [selectedCamera, handleControl]);

  const handleQualityPreset = async (preset) => {
    if (!selectedCamera) return;
    setBusyAction(`preset-${preset.id}`);
    try {
      await api.controlCamera(selectedCamera.id, 'framesize', preset.framesize);
      await api.controlCamera(selectedCamera.id, 'quality', preset.quality);
      await loadCamerasFast();
      showToast(`Applied ${preset.label} preset (${preset.hint})`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReboot = async () => {
    if (!selectedCamera) return;
    try {
      await api.rebootCamera(selectedCamera.id);
      showToast('Reboot command sent to camera', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // Ergonomic keyboard shortcuts (R = Record, S = Snapshot, F = Flash, L = Return to Live)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'r' && selectedCamera) {
        if (selectedCamera.activeRecording) handleStopRecording();
        else handleStartRecording();
      } else if (key === 's' && selectedCamera) {
        handleSnapshot();
      } else if (key === 'f' && selectedCamera) {
        handleToggleFlash();
      } else if (key === 'l') {
        setSelectedRecording(null);
        setViewMode('live');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedCamera,
    handleStartRecording,
    handleStopRecording,
    handleSnapshot,
    handleToggleFlash,
  ]);

  const storageDriver = health?.storage?.driver || 'local';
  const isCloudStorage = ['cloudinary', 'supabase', 'r2', 's3'].includes(storageDriver);
  const storageLabel =
    health?.storage?.label ||
    (storageDriver === 'cloudinary'
      ? 'Cloudinary'
      : storageDriver === 'supabase'
        ? 'Supabase Storage'
        : storageDriver === 'r2'
          ? 'Cloudflare R2'
          : storageDriver === 's3'
            ? 'AWS S3'
            : 'Local');

  const recentRecordings = recordings.filter((r) => r.status === 'COMPLETED').slice(0, 4);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Compact Glass Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400">
              <Video className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white">Home Camera NVR</h1>
              <p className="text-[11px] text-slate-400">
                Real-Time ESP32-CAM • Instant Rewind • Cloud Recordings
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {onlinePhysicalCam ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-300">
                <Cpu className="h-3.5 w-3.5" />
                ESP32-CAM Online
              </span>
            ) : serialStatus?.detectedEsp32 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-300">
                <Usb className="h-3.5 w-3.5" />
                ESP32 USB Ready
              </span>
            ) : isCloudHost ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-300">
                <Cloud className="h-3.5 w-3.5" />
                Waiting for Camera
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-400">
                <Usb className="h-3.5 w-3.5" />
                No ESP32 USB
              </span>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('hardware')}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900 px-2.5 py-1 text-slate-200 transition hover:border-sky-500/40 hover:bg-slate-800"
              title="Configure Supabase / Cloudinary / R2 storage"
            >
              {isCloudStorage ? (
                <Cloud className="h-3.5 w-3.5 text-sky-400" />
              ) : (
                <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
              )}
              {storageLabel}
            </button>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                wsConnected
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              {wsConnected ? 'Live Sync' : 'Syncing…'}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-5 px-4 py-4">
        {/* Clean Camera Selector Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {visibleCameras.map((cam) => {
              const active = cam.id === selectedCameraId;
              return (
                <div
                  key={cam.id}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition ${
                    active
                      ? 'border-sky-500/60 bg-sky-500/15 text-white shadow-sm shadow-sky-500/10'
                      : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800/80'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCameraId(cam.id);
                      setSelectedRecording(null);
                      setViewMode('live');
                    }}
                    className="flex items-center gap-2 text-left"
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        cam.status === 'ONLINE' ? 'bg-emerald-400' : 'bg-slate-500'
                      }`}
                    />
                    <Cpu className="h-3.5 w-3.5 text-sky-400" />
                    <span className="font-semibold">{cam.name}</span>
                    {cam.activeRecording && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                        REC
                      </span>
                    )}
                  </button>
                  {!cam.isSimulator && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteCamera(cam.id);
                        await loadCamerasFast();
                      }}
                      title="Remove camera"
                      className="ml-1 text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {hasPhysicalCam && (
            <button
              type="button"
              onClick={() => setShowSimulator((s) => !s)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            >
              {showSimulator ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              {showSimulator ? 'Hide Simulator' : 'Show Simulator'}
            </button>
          )}
        </div>

        {/* Studio 2-Column Layout: Cinema Viewport + Ergonomic Quick Control Dock */}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
          <CameraPlayer
            camera={selectedCamera}
            mode={viewMode}
            selectedRecording={selectedRecording}
            onReturnToLive={(nextMode = 'live') => {
              if (nextMode === 'live') setSelectedRecording(null);
              setViewMode(nextMode);
            }}
            onStartRecording={handleStartRecording}
            onStopRecording={handleStopRecording}
            onCaptureSnapshot={handleSnapshot}
            onSimulateMotion={handleSimulateMotion}
            onToggleFlash={handleToggleFlash}
            busyAction={busyAction}
          />

          {/* Quick Control Dock */}
          <aside className="flex flex-col gap-4 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-sky-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Quick Studio Controls
                </h3>
              </div>
              <span className="text-[10px] text-slate-500">Keys: R · S · F · L</span>
            </div>

            {/* Video Speed / Quality Presets */}
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-slate-400">Video Clarity Preset</div>
              <div className="grid grid-cols-3 gap-1.5">
                {QUALITY_PRESETS.map((preset) => {
                  const active = Number(selectedCamera?.settings?.framesize) === preset.framesize;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={!selectedCamera || busyAction === `preset-${preset.id}`}
                      onClick={() => handleQualityPreset(preset)}
                      title={preset.hint}
                      className={`rounded-xl border px-2 py-2 text-center text-xs font-semibold transition ${
                        active
                          ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                          : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Flash Intensity & Orientation */}
            <div className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-slate-300">
                    <Flashlight className="h-3.5 w-3.5 text-amber-400" />
                    Flash Brightness
                  </span>
                  <span className="font-mono text-amber-300">
                    {Math.round(((selectedCamera?.settings?.flash || 0) / 255) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={255}
                  value={selectedCamera?.settings?.flash ?? 0}
                  onChange={(e) => handleControl('flash', Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer accent-amber-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleControl('hmirror', selectedCamera?.settings?.hmirror ? 0 : 1)
                  }
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    selectedCamera?.settings?.hmirror
                      ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <FlipHorizontal2 className="h-3.5 w-3.5" /> Mirror
                </button>
                <button
                  type="button"
                  onClick={() => handleControl('vflip', selectedCamera?.settings?.vflip ? 0 : 1)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    selectedCamera?.settings?.vflip
                      ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <FlipVertical2 className="h-3.5 w-3.5" /> Flip
                </button>
              </div>
            </div>

            {/* Instant Recent Recordings */}
            <div className="flex-1 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-400">Recent Clips</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('recordings')}
                  className="text-sky-400 hover:underline"
                >
                  View all ({recordings.length})
                </button>
              </div>
              {recentRecordings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-[11px] text-slate-500">
                  Press <strong>Record MP4</strong> (or <kbd className="rounded bg-slate-800 px-1">R</kbd>) to save a clip.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {recentRecordings.map((rec) => {
                    const playing = selectedRecording?.id === rec.id && viewMode === 'recording';
                    return (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => {
                          setSelectedRecording(rec);
                          setViewMode('recording');
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition ${
                          playing
                            ? 'border-sky-500/50 bg-sky-500/15 text-white'
                            : 'border-slate-800/90 bg-slate-950/60 text-slate-300 hover:bg-slate-800/80'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Play className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <div className="truncate">
                            <div className="truncate font-medium text-slate-200">
                              {new Date(rec.startedAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {rec.triggerType} • {rec.storageDriver}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">
                          {formatDuration(rec.durationSec)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Workspace Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? 'bg-sky-600 text-white shadow-lg shadow-sky-600/20'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        {activeTab === 'recordings' && (
          <RecordingsPanel
            recordings={recordings}
            selectedRecordingId={selectedRecording?.id}
            onPlayRecording={(rec) => {
              setSelectedRecording(rec);
              setViewMode('recording');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onDeleteRecording={async (id) => {
              if (selectedRecording?.id === id) {
                setSelectedRecording(null);
                setViewMode('live');
              }
              await api.deleteRecording(id);
              showToast('Recording deleted', 'info');
              await loadCameraMedia(selectedCameraId);
            }}
          />
        )}

        {activeTab === 'snapshots' && (
          <SnapshotsPanel
            snapshots={snapshots}
            onDeleteSnapshot={async (id) => {
              await api.deleteSnapshot(id);
              showToast('Snapshot deleted', 'info');
              await loadCameraMedia(selectedCameraId);
            }}
          />
        )}

        {activeTab === 'controls' && (
          <CameraControls
            camera={selectedCamera}
            onControl={handleControl}
            onReboot={handleReboot}
          />
        )}

        {activeTab === 'webhooks' && (
          <WebhooksPanel
            webhooks={webhooks}
            deliveries={deliveries}
            events={events}
            onCreateWebhook={async (payload) => {
              await api.createWebhook(payload);
              showToast('Webhook endpoint created', 'success');
              await loadWebhooksData();
            }}
            onToggleWebhook={async (wh) => {
              await api.updateWebhook(wh.id, { enabled: !wh.enabled });
              await loadWebhooksData();
            }}
            onDeleteWebhook={async (id) => {
              await api.deleteWebhook(id);
              await loadWebhooksData();
            }}
            onTestWebhook={async (id) => {
              const res = await api.testWebhook(id);
              showToast(
                res.delivery?.success
                  ? `Test webhook delivered (${res.delivery.statusCode})`
                  : `Test webhook failed (${res.delivery?.errorMessage || res.delivery?.statusCode})`,
                res.delivery?.success ? 'success' : 'error'
              );
              await loadWebhooksData();
            }}
          />
        )}

        {activeTab === 'hardware' && (
          <HardwareSetupPanel
            serialStatus={serialStatus}
            health={health}
            onlinePhysicalCam={onlinePhysicalCam}
            onRescanSerial={async () => {
              const res = await api.scanSerialPorts();
              setSerialStatus(res);
              showToast(
                res.detectedEsp32
                  ? 'ESP32-CAM USB programmer detected!'
                  : 'No ESP32-CAM USB programmer detected.',
                res.detectedEsp32 ? 'success' : 'info'
              );
            }}
            onAddCamera={async (payload) => {
              try {
                const res = await api.createCamera(payload);
                await loadCamerasFast();
                if (res.camera?.id) setSelectedCameraId(res.camera.id);
                showToast('Physical ESP32-CAM registered', 'success');
              } catch (err) {
                showToast(err.message, 'error');
              }
            }}
          />
        )}
      </main>

      {toast && (
        <div
          className={`fixed right-4 bottom-4 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl backdrop-blur-md ${
            toast.tone === 'error'
              ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
              : toast.tone === 'success'
                ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                : 'border-sky-500/40 bg-slate-900/95 text-sky-200'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
