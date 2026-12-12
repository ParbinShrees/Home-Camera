import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  Circle,
  Clock,
  Download,
  FastForward,
  Flashlight,
  History,
  Maximize2,
  Play,
  Radio,
  RotateCcw,
  Rewind,
  Square,
  Wifi,
} from 'lucide-react';
import { api, apiUrl, formatDuration, wsUrl } from '../lib/api.js';

export function CameraPlayer({
  camera,
  mode,
  selectedRecording,
  onReturnToLive,
  onStartRecording,
  onStopRecording,
  onCaptureSnapshot,
  onSimulateMotion,
  onToggleFlash,
  busyAction,
}) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [dvrRange, setDvrRange] = useState({
    oldestTs: null,
    newestTs: null,
    frameCount: 0,
    secondsAvailable: 0,
    maxBufferSeconds: 60,
    liveFps: 0,
    lastFrameTs: null,
  });
  const [dvrPlayTs, setDvrPlayTs] = useState(null);
  const [dvrOffsetSec, setDvrOffsetSec] = useState(0);
  const [dvrSpeed, setDvrSpeed] = useState(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTs, setScrubTs] = useState(null);
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamState, setStreamState] = useState('connecting');
  const [clientFps, setClientFps] = useState(0);
  const [lastFrameReceivedAt, setLastFrameReceivedAt] = useState(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeRecording = camera?.activeRecording || null;
  const flashOn = Number(camera?.settings?.flash || 0) > 0;

  // Live ticking 1-second wall-clock for accurate real-time HUD
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setStreamState('connecting');
    setClientFps(0);
  }, [camera?.id, mode, streamNonce, dvrPlayTs, scrubTs]);

  // Real-time binary WebSocket video stream for Live mode (bypasses Render/Cloudflare HTTP MJPEG proxy buffering!)
  useEffect(() => {
    if (!camera?.id || mode !== 'live') return undefined;
    let disposed = false;
    let ws = null;
    let reconnectTimer = null;
    let decoding = false;
    let pendingBlob = null;
    const frameTimes = [];

    const drawNext = async () => {
      if (disposed || decoding || !pendingBlob) return;
      decoding = true;
      const blob = pendingBlob;
      pendingBlob = null;
      try {
        const bmp = await createImageBitmap(blob);
        const canvas = canvasRef.current;
        if (!disposed && canvas) {
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(bmp, 0, 0);
          const now = Date.now();
          setStreamState('live');
          setLastFrameReceivedAt(now);
          frameTimes.push(now);
          while (frameTimes.length > 0 && frameTimes[0] < now - 3000) {
            frameTimes.shift();
          }
          if (frameTimes.length >= 2) {
            const span = Math.max(0.5, (now - frameTimes[0]) / 1000);
            setClientFps(Math.round((frameTimes.length / span) * 10) / 10);
          }
        }
        bmp.close();
      } catch {
        // Ignore corrupt partial frame
      } finally {
        decoding = false;
        if (!disposed && pendingBlob) {
          drawNext();
        }
      }
    };

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(wsUrl(`/ws/viewer?cameraId=${encodeURIComponent(camera.id)}`));
      ws.binaryType = 'blob';

      ws.onmessage = (event) => {
        if (disposed || !(event.data instanceof Blob)) return;
        pendingBlob = event.data;
        drawNext();
      };

      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = setTimeout(connect, 1500);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [camera?.id, mode, streamNonce]);

  useEffect(() => {
    if (streamState !== 'connecting' || mode === 'recording') return undefined;
    const timer = setTimeout(() => setStreamState('error'), 15000);
    return () => clearTimeout(timer);
  }, [streamState, mode, camera?.id, streamNonce, dvrPlayTs, scrubTs]);

  // Poll DVR rolling buffer range & live FPS
  useEffect(() => {
    if (!camera?.id) return undefined;
    let cancelled = false;

    const loadRange = async () => {
      try {
        const range = await api.getDvrRange(camera.id);
        if (!cancelled) setDvrRange(range);
      } catch {
        // Ignore transient poll errors
      }
    };

    loadRange();
    const timer = setInterval(loadRange, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [camera?.id]);

  // Live recording elapsed timer
  useEffect(() => {
    if (!activeRecording?.startedAt) {
      setRecElapsedSec(0);
      return undefined;
    }
    const update = () => {
      const diff = Math.max(
        0,
        Math.floor((Date.now() - new Date(activeRecording.startedAt).getTime()) / 1000)
      );
      setRecElapsedSec(diff);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [activeRecording?.startedAt]);

  useEffect(() => {
    if (mode === 'live') {
      setDvrOffsetSec(0);
      setDvrPlayTs(null);
      setIsScrubbing(false);
      setScrubTs(null);
    }
  }, [mode]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed, selectedRecording?.id]);

  if (!camera) {
    return (
      <div className="flex aspect-video items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/60 text-sm text-slate-400">
        Connecting to cameras...
      </div>
    );
  }

  const maxBackSec = Math.max(1, dvrRange.secondsAvailable || 0);
  const canSeekBack = Boolean(dvrRange.oldestTs && dvrRange.newestTs && maxBackSec > 0);

  const jumpBackwards = (secondsBack) => {
    if (!dvrRange.newestTs || !dvrRange.oldestTs) return;
    const clampedBack = Math.min(maxBackSec, Math.max(1, secondsBack));
    const targetTs = Math.max(dvrRange.oldestTs, dvrRange.newestTs - clampedBack * 1000);
    setDvrOffsetSec(clampedBack);
    setDvrPlayTs(targetTs);
    onReturnToLive('dvr');
  };

  const handleScrubChange = (e) => {
    if (!dvrRange.newestTs || !dvrRange.oldestTs) return;
    const offset = Number(e.target.value);
    setDvrOffsetSec(offset);
    if (offset === 0) {
      setIsScrubbing(false);
      setScrubTs(null);
      onReturnToLive('live');
      return;
    }
    const targetTs = Math.max(dvrRange.oldestTs, dvrRange.newestTs - offset * 1000);
    setIsScrubbing(true);
    setScrubTs(targetTs);
    onReturnToLive('dvr');
  };

  const commitScrub = () => {
    if (!isScrubbing || !scrubTs) return;
    setIsScrubbing(false);
    setDvrPlayTs(scrubTs);
  };

  const handleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      containerRef.current.requestFullscreen().catch(() => {});
    }
  };

  let mediaSrc = apiUrl(`/api/cameras/${camera.id}/stream?n=${streamNonce}`);
  if (mode === 'dvr') {
    if (isScrubbing && scrubTs) {
      mediaSrc = apiUrl(`/api/cameras/${camera.id}/dvr/frame?ts=${scrubTs}`);
    } else if (dvrPlayTs) {
      mediaSrc = apiUrl(`/api/cameras/${camera.id}/dvr/stream?fromTs=${dvrPlayTs}&speed=${dvrSpeed}`);
    }
  }

  const displayClockTs =
    mode === 'dvr' ? scrubTs || dvrPlayTs || nowMs - dvrOffsetSec * 1000 : nowMs;
  const formattedClock = new Date(displayClockTs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const formattedDate = new Date(displayClockTs).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });

  const liveFps = clientFps || dvrRange.liveFps || camera?.dvr?.liveFps || 0;
  const freshAgeSec =
    lastFrameReceivedAt != null
      ? Math.max(0, Math.round((nowMs - lastFrameReceivedAt) / 1000))
      : dvrRange.lastFrameTs
        ? Math.max(0, Math.round((nowMs - dvrRange.lastFrameTs) / 1000))
        : null;

  return (
    <div
      ref={containerRef}
      className="overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/90 shadow-2xl"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-slate-950/80 px-4 py-2.5">
        <div className="flex items-center gap-3">
          {mode === 'live' && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          )}
          {mode === 'dvr' && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
              <History className="h-3.5 w-3.5" />
              REWIND -{dvrOffsetSec}s
            </span>
          )}
          {mode === 'recording' && selectedRecording && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-xs font-semibold text-sky-300">
              <Play className="h-3.5 w-3.5" />
              CLIP ({formatDuration(selectedRecording.durationSec)})
            </span>
          )}

          <div>
            <h2 className="text-sm font-semibold text-white">{camera.name}</h2>
            <p className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>
                {camera.isSimulator
                  ? 'Virtual Simulator'
                  : camera.ipAddress || camera.deviceId}
              </span>
              {camera.rssi != null && (
                <span className="inline-flex items-center gap-1 text-slate-400">
                  <Wifi className="h-3 w-3 text-emerald-400" />
                  {camera.rssi} dBm
                </span>
              )}
              {mode === 'live' && liveFps > 0 && (
                <span className="font-mono text-sky-300">{liveFps.toFixed(1)} FPS</span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {activeRecording && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/20 px-3 py-1 text-xs font-semibold text-rose-200">
              <span className="h-2 w-2 animate-ping rounded-full bg-rose-500" />
              REC {formatDuration(recElapsedSec)}
            </span>
          )}

          {mode !== 'live' && (
            <button
              type="button"
              onClick={() => {
                setStreamNonce((n) => n + 1);
                onReturnToLive('live');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400"
            >
              <Radio className="h-3.5 w-3.5" />
              Return to Live
            </button>
          )}

          <button
            type="button"
            onClick={handleFullscreen}
            title="Fullscreen"
            className="rounded-lg border border-slate-700/80 bg-slate-800/80 p-1.5 text-slate-300 transition hover:bg-slate-700 hover:text-white"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Video Viewport */}
      <div className="relative flex aspect-video w-full items-center justify-center bg-black">
        {mode === 'recording' && selectedRecording ? (
          <video
            ref={videoRef}
            key={selectedRecording.id}
            src={apiUrl(`/api/recordings/${selectedRecording.id}/video`)}
            controls
            autoPlay
            playsInline
            className="h-full w-full object-contain"
          />
        ) : mode === 'live' ? (
          <canvas
            ref={canvasRef}
            className={`h-full w-full object-contain select-none transition-opacity duration-200 ${
              streamState === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <img
            key={`${camera.id}-${mode}-${streamNonce}-${dvrPlayTs || scrubTs || 'dvr'}`}
            src={mediaSrc}
            alt={`${camera.name} ${mode}`}
            decoding="async"
            onLoad={() => setStreamState('live')}
            onError={() => setStreamState('error')}
            className={`h-full w-full object-contain select-none transition-opacity duration-200 ${
              streamState === 'error' ? 'opacity-0' : 'opacity-100'
            }`}
          />
        )}

        {/* Real-Time Live Wall-Clock & Freshness HUD Overlay */}
        {mode !== 'recording' && streamState === 'live' && (
          <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2 rounded-lg border border-white/10 bg-black/65 px-2.5 py-1 text-[11px] font-mono text-slate-100 backdrop-blur-md">
            <Clock className="h-3 w-3 text-sky-400" />
            <span>
              {formattedDate} {formattedClock}
            </span>
            {mode === 'live' && freshAgeSec != null && freshAgeSec <= 3 && (
              <span className="rounded bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                REAL-TIME
              </span>
            )}
            {mode === 'dvr' && (
              <span className="rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                -{dvrOffsetSec}s
              </span>
            )}
          </div>
        )}

        {/* Connecting / Retry Overlay */}
        {mode !== 'recording' && streamState !== 'live' && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 p-6 backdrop-blur-xs">
            <div className="max-w-sm rounded-2xl border border-slate-700/80 bg-slate-900/95 p-5 text-center shadow-2xl">
              <div
                className={`mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full ${
                  streamState === 'error'
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-sky-500/15 text-sky-300'
                }`}
              >
                {streamState === 'error' ? (
                  <Camera className="h-5 w-5" />
                ) : (
                  <Radio className="h-5 w-5 animate-pulse" />
                )}
              </div>
              <h3 className="text-sm font-semibold text-white">
                {streamState === 'error' ? 'Camera stream paused' : 'Opening live stream…'}
              </h3>
              <p className="mt-1.5 text-xs leading-5 text-slate-400">
                {streamState === 'error'
                  ? camera.isSimulator
                    ? 'The simulator stream stopped. Click Retry to reconnect.'
                    : `Unable to pull live frames from ${camera.name}. Make sure the camera is powered on and connected.`
                  : 'Fetching real-time frames from your ESP32-CAM...'}
              </p>
              {streamState === 'error' && (
                <button
                  type="button"
                  onClick={() => {
                    setStreamState('connecting');
                    setStreamNonce((n) => n + 1);
                  }}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Retry Stream
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* DVR Time-Shift Scrubber OR Recording Playback Bar */}
      {mode === 'recording' && selectedRecording ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-slate-950/80 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <span>{new Date(selectedRecording.startedAt).toLocaleString()}</span>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] uppercase text-slate-300">
              {selectedRecording.triggerType}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (videoRef.current)
                  videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              <Rewind className="h-3.5 w-3.5" /> -10s
            </button>
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) videoRef.current.currentTime += 10;
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              +10s <FastForward className="h-3.5 w-3.5" />
            </button>
            <select
              value={playbackSpeed}
              onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200"
            >
              <option value={0.5}>0.5x</option>
              <option value={1}>1x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>
            <a
              href={apiUrl(`/api/recordings/${selectedRecording.id}/video?download=1`)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" /> MP4
            </a>
          </div>
        </div>
      ) : (
        <div className="border-t border-slate-800 bg-slate-950/75 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-400">
              <History className="h-3.5 w-3.5 text-amber-400" />
              <span className="font-medium text-slate-200">Instant Rewind</span>
              <span className="text-[11px] text-slate-400">
                {dvrRange.secondsAvailable}s buffered
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {[5, 15, 30].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  disabled={!canSeekBack}
                  onClick={() => jumpBackwards(Math.min(maxBackSec, (dvrOffsetSec || 0) + sec))}
                  className="rounded-md border border-slate-700/80 bg-slate-800/90 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
                >
                  -{sec}s
                </button>
              ))}
              {mode === 'dvr' && (
                <>
                  <select
                    value={dvrSpeed}
                    onChange={(e) => setDvrSpeed(Number(e.target.value))}
                    className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value={0.5}>0.5x</option>
                    <option value={1}>1x</option>
                    <option value={2}>2x</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setStreamNonce((n) => n + 1);
                      onReturnToLive('live');
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/30"
                  >
                    <RotateCcw className="h-3 w-3" /> Live
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-3">
            <span className="w-11 text-right font-mono text-[11px] text-slate-400">
              -{maxBackSec}s
            </span>
            <input
              type="range"
              min={0}
              max={maxBackSec}
              step={1}
              disabled={!canSeekBack}
              value={dvrOffsetSec}
              onChange={handleScrubChange}
              onMouseUp={commitScrub}
              onTouchEnd={commitScrub}
              style={{ direction: 'rtl' }}
              className="h-2 flex-1 cursor-pointer accent-amber-400 disabled:opacity-40"
            />
            <span className="w-16 font-mono text-[11px] text-emerald-400">
              {dvrOffsetSec === 0 ? '● LIVE' : formattedClock}
            </span>
          </div>
        </div>
      )}

      {/* Mobile / Compact Action Strip (always handy below video) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 bg-slate-900/90 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {activeRecording ? (
            <button
              type="button"
              disabled={busyAction === 'stop-rec'}
              onClick={onStopRecording}
              title="Shortcut: R"
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-rose-600/20 transition hover:bg-rose-500 disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Recording
            </button>
          ) : (
            <button
              type="button"
              disabled={busyAction === 'start-rec'}
              onClick={onStartRecording}
              title="Shortcut: R"
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600/90 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-rose-600/15 transition hover:bg-rose-500 disabled:opacity-50"
            >
              <Circle className="h-3.5 w-3.5 fill-current" />
              Record MP4
            </button>
          )}

          <button
            type="button"
            disabled={busyAction === 'snapshot'}
            onClick={onCaptureSnapshot}
            title="Shortcut: S"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5 text-sky-400" />
            Snapshot
          </button>

          <button
            type="button"
            disabled={busyAction === 'motion'}
            onClick={onSimulateMotion}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <Activity className="h-3.5 w-3.5 text-amber-400" />
            Test Motion
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleFlash}
          title="Shortcut: F"
          className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
            flashOn
              ? 'border-amber-400/50 bg-amber-400/20 text-amber-200 shadow-lg shadow-amber-500/10'
              : 'border-slate-700/80 bg-slate-800 text-slate-300 hover:bg-slate-700'
          }`}
        >
          <Flashlight className="h-3.5 w-3.5" />
          Flash: {flashOn ? 'ON' : 'OFF'}
        </button>
      </div>
    </div>
  );
}
