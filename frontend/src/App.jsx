import { useCallback, useEffect, useState } from 'react';
import {
  Camera as CameraIcon,
  Cloud,
  Cpu,
  Film,
  HardDrive,
  Sliders,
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
import { api, createRealtimeSocket } from './lib/api.js';

const TABS = [
  { id: 'controls', label: 'Controls', icon: Sliders },
  { id: 'recordings', label: 'Recordings', icon: Film },
  { id: 'snapshots', label: 'Snapshots', icon: CameraIcon },
  { id: 'webhooks', label: 'Webhooks & Events', icon: Webhook },
  { id: 'hardware', label: 'Hardware & AWS Setup', icon: Usb },
];

export default function App() {
  const [cameras, setCameras] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState(null);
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
  const [activeTab, setActiveTab] = useState('controls');
  const [busyAction, setBusyAction] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, tone = 'info') => {
    setToast({ message, tone, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const loadAll = useCallback(async () => {
    try {
      const [camRes, healthRes, serialRes, whRes, delRes] = await Promise.all([
        api.getCameras(),
        api.getHealth(),
        api.scanSerialPorts(),
        api.getWebhooks(),
        api.getWebhookDeliveries(),
      ]);
      setCameras(camRes.cameras || []);
      setHealth(healthRes);
      setSerialStatus(serialRes);
      setWebhooks(whRes.webhooks || []);
      setDeliveries(delRes.deliveries || []);

      setSelectedCameraId((prev) => {
        if (prev && camRes.cameras?.some((c) => c.id === prev)) return prev;
        return camRes.cameras?.[0]?.id || null;
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [showToast]);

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

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedCameraId) {
      loadCameraMedia(selectedCameraId);
    }
  }, [selectedCameraId, loadCameraMedia]);

  useEffect(() => {
    const disconnect = createRealtimeSocket(
      (msg) => {
        if (!msg?.type) return;
        if (
          msg.type.startsWith('camera:') ||
          msg.type.startsWith('recording:') ||
          msg.type.startsWith('snapshot:')
        ) {
          api.getCameras().then((r) => setCameras(r.cameras || [])).catch(() => {});
          if (selectedCameraId) loadCameraMedia(selectedCameraId);
        }
        if (msg.type === 'webhook:delivered') {
          api.getWebhookDeliveries().then((r) => setDeliveries(r.deliveries || [])).catch(() => {});
        }
      },
      (connected) => setWsConnected(connected)
    );
    return disconnect;
  }, [selectedCameraId, loadCameraMedia]);

  const selectedCamera = cameras.find((c) => c.id === selectedCameraId) || null;
  const onlinePhysicalCam = cameras.find((c) => !c.isSimulator && c.status === 'ONLINE') || null;
  const isCloudHost = Boolean(serialStatus?.platform && serialStatus.platform !== 'win32');

  const handleStartRecording = async () => {
    if (!selectedCamera) return;
    setBusyAction('start-rec');
    try {
      await api.startRecording(selectedCamera.id);
      showToast('MP4 recording started', 'success');
      await loadAll();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopRecording = async () => {
    if (!selectedCamera) return;
    setBusyAction('stop-rec');
    try {
      await api.stopRecording(selectedCamera.id);
      showToast('MP4 recording saved', 'success');
      await loadAll();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSnapshot = async () => {
    if (!selectedCamera) return;
    setBusyAction('snapshot');
    try {
      await api.captureSnapshot(selectedCamera.id);
      showToast('Snapshot captured', 'success');
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateMotion = async () => {
    if (!selectedCamera) return;
    setBusyAction('motion');
    try {
      await api.simulateMotion(selectedCamera.id);
      showToast('Motion detected! Webhook dispatched & auto-record triggered.', 'success');
      await loadAll();
      await loadCameraMedia(selectedCamera.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleControl = async (variable, val) => {
    if (!selectedCamera) return;
    try {
      await api.controlCamera(selectedCamera.id, variable, val);
      const camRes = await api.getCameras();
      setCameras(camRes.cameras || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleToggleFlash = async () => {
    if (!selectedCamera) return;
    const isOn = Number(selectedCamera.settings?.flash || 0) > 0;
    await handleControl('flash', isOn ? 0 : 180);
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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400">
              <Video className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white">
                ESP32-CAM Cloud NVR
              </h1>
              <p className="text-[11px] text-slate-400">
                Live MJPEG • Backwards DVR • MP4 Recording • Webhooks • AWS S3/RDS Ready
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
                ESP32 USB Detected
              </span>
            ) : isCloudHost ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-300">
                <Cloud className="h-3.5 w-3.5" />
                Cloud Host (Waiting for Camera)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-300">
                <Usb className="h-3.5 w-3.5" />
                No ESP32 USB Connected
              </span>
            )}

            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300">
              {health?.storage?.driver === 's3' || health?.storage?.driver === 'r2' ? (
                <Cloud className="h-3.5 w-3.5 text-sky-400" />
              ) : (
                <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
              )}
              Storage:{' '}
              {health?.storage?.label ||
                (health?.storage?.driver === 'r2'
                  ? 'Cloudflare R2'
                  : health?.storage?.driver === 's3'
                    ? 'AWS S3'
                    : 'Local')}
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                wsConnected
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              {wsConnected ? 'Realtime WS' : 'Reconnecting'}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6">
        {/* Camera Selector Strip */}
        <div className="flex flex-wrap items-center gap-2">
          {cameras.map((cam) => {
            const active = cam.id === selectedCameraId;
            return (
              <div
                key={cam.id}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                  active
                    ? 'border-sky-500/60 bg-sky-500/15 text-white'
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
                      await loadAll();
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

        {/* Main Viewport */}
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
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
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
        {activeTab === 'controls' && (
          <CameraControls
            camera={selectedCamera}
            onControl={handleControl}
            onReboot={handleReboot}
          />
        )}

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

        {activeTab === 'webhooks' && (
          <WebhooksPanel
            webhooks={webhooks}
            deliveries={deliveries}
            events={events}
            onCreateWebhook={async (payload) => {
              await api.createWebhook(payload);
              showToast('Webhook endpoint created', 'success');
              const whRes = await api.getWebhooks();
              setWebhooks(whRes.webhooks || []);
            }}
            onToggleWebhook={async (wh) => {
              await api.updateWebhook(wh.id, { enabled: !wh.enabled });
              const whRes = await api.getWebhooks();
              setWebhooks(whRes.webhooks || []);
            }}
            onDeleteWebhook={async (id) => {
              await api.deleteWebhook(id);
              const whRes = await api.getWebhooks();
              setWebhooks(whRes.webhooks || []);
            }}
            onTestWebhook={async (id) => {
              const res = await api.testWebhook(id);
              showToast(
                res.delivery?.success
                  ? `Test webhook delivered (${res.delivery.statusCode})`
                  : `Test webhook failed (${res.delivery?.errorMessage || res.delivery?.statusCode})`,
                res.delivery?.success ? 'success' : 'error'
              );
              const delRes = await api.getWebhookDeliveries();
              setDeliveries(delRes.deliveries || []);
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
                await loadAll();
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
          className={`fixed right-4 bottom-4 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl ${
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
