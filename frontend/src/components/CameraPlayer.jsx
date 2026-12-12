import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  Circle,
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
} from 'lucide-react';
import { api, apiUrl, formatDuration } from '../lib/api.js';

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
  const [dvrRange, setDvrRange] = useState({
    oldestTs: null,
    newestTs: null,
    frameCount: 0,
    secondsAvailable: 0,
    maxBufferSeconds: 60,
  });
  const [dvrPlayTs, setDvrPlayTs] = useState(null);
  const [dvrOffsetSec, setDvrOffsetSec] = useState(0);
  const [dvrSpeed, setDvrSpeed] = useState(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTs, setScrubTs] = useState(null);
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamState, setStreamState] = useState('connecting');
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  const activeRecording = camera?.activeRecording || null;
  const flashOn = Number(camera?.settings?.flash || 0) > 0;

  useEffect(() => {
    setStreamState('connecting');
  }, [camera?.id, mode, streamNonce, dvrPlayTs, scrubTs]);

  useEffect(() => {
    if (streamState !== 'connecting' || mode === 'recording') return undefined;
    const timer = setTimeout(() => setStreamState('error'), 10000);
    return () => clearTimeout(timer);
  }, [streamState, mode, camera?.id, streamNonce, dvrPlayTs, scrubTs]);

  // Poll DVR rolling buffer range while on a camera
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
    const timer = setInterval(loadRange, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [camera?.id]);

  // Live recording timer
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

  // Reset DVR state when switching back to live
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
      <div className="flex h-96 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/60 text-slate-400">
        No camera selected.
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

  return (
    <div
      ref={containerRef}
      className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/90 shadow-2xl"
    >
      {/* Top HUD */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/80 px-4 py-3">
        <div className="flex items-center gap-3">
          {mode === 'live' && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          )}
          {mode === 'dvr' && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300">
              <History className="h-3.5 w-3.5" />
              DVR TIME-SHIFT (-{dvrOffsetSec}s)
            </span>
          )}
          {mode === 'recording' && selectedRecording && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-300">
              <Play className="h-3.5 w-3.5" />
              PLAYBACK ({formatDuration(selectedRecording.durationSec)})
            </span>
          )}

          <div>
            <h2 className="text-sm font-semibold text-white">{camera.name}</h2>
            <p className="text-xs text-slate-400">
              {camera.isSimulator ? 'Virtual ESP32-CAM Simulator' : camera.ipAddress || camera.deviceId}
              {camera.rssi != null ? ` • RSSI ${camera.rssi} dBm` : ''}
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
            className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 transition hover:bg-slate-700 hover:text-white"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Viewport */}
      <div className="relative flex aspect-video w-full items-center justify-center bg-slate-950">
        {mode === 'recording' && selectedRecording ? (
          <video
            ref={videoRef}
            key={selectedRecording.id}
            src={apiUrl(`/api/recordings/${selectedRecording.id}/video`)}
            controls
            autoPlay
            className="h-full w-full object-contain"
          />
        ) : (
          <img
            key={`${camera.id}-${mode}-${streamNonce}-${dvrPlayTs || scrubTs || 'live'}`}
            src={mediaSrc}
            alt={`${camera.name} ${mode}`}
            onLoad={() => setStreamState('live')}
            onError={() => setStreamState('error')}
            className={`h-full w-full object-contain select-none ${streamState === 'error' ? 'invisible' : ''}`}
          />
        )}
        {mode !== 'recording' && streamState !== 'live' && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-md rounded-2xl border border-slate-700/90 bg-slate-900/95 p-5 text-center shadow-2xl">
              <div className={`mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full ${streamState === 'error' ? 'bg-rose-500/15 text-rose-300' : 'bg-sky-500/15 text-sky-300'}`}>
                {streamState === 'error' ? <Camera className="h-5 w-5" /> : <Radio className="h-5 w-5 animate-pulse" />}
              </div>
              <h3 className="text-sm font-semibold text-white">
                {streamState === 'error' ? 'Camera stream unavailable' : 'Connecting to camera…'}
              </h3>
              <p className="mt-2 text-xs leading-5 text-slate-400">
                {streamState === 'error'
                  ? camera.isSimulator
                    ? 'The simulator stream stopped. Check that the backend is running, then retry.'
                    : `Check camera power and Wi-Fi, then open http://${camera.ipAddress || 'CAMERA_IP'}/health on the same network. The backend must also be able to reach the camera’s LAN IP.`
                  : camera.status === 'ONLINE'
                    ? 'Waiting for the first video frame.'
                    : 'No recent heartbeat. Check the camera power, Wi-Fi credentials, and backend address in firmware/include/config.h.'}
              </p>
              {streamState === 'error' && (
                <button
                  type="button"
                  onClick={() => {
                    setStreamState('connecting');
                    setStreamNonce((n) => n + 1);
                  }}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Retry stream
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* DVR Backwards Scrubber OR Recording Playback Controls */}
      {mode === 'recording' && selectedRecording ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-slate-950/70 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <span>Recorded {new Date(selectedRecording.startedAt).toLocaleString()}</span>
            <span className="rounded bg-slate-800 px-2 py-0.5 uppercase text-slate-300">
              {selectedRecording.triggerType}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              <Rewind className="h-3.5 w-3.5" /> -10s
            </button>
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) videoRef.current.currentTime += 10;
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              +10s <FastForward className="h-3.5 w-3.5" />
            </button>
            <select
              value={playbackSpeed}
              onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200"
            >
              <option value={0.5}>0.5x</option>
              <option value={1}>1x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>
            <a
              href={apiUrl(`/api/recordings/${selectedRecording.id}/video?download=1`)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" /> MP4
            </a>
          </div>
        </div>
      ) : (
        <div className="border-t border-slate-800 bg-slate-950/70 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <History className="h-3.5 w-3.5 text-amber-400" />
              <span className="font-medium text-slate-200">See Backwards (Rolling DVR Buffer)</span>
              <span>
                {dvrRange.secondsAvailable}s buffered ({dvrRange.frameCount} frames)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canSeekBack}
                onClick={() => jumpBackwards(Math.min(maxBackSec, (dvrOffsetSec || 0) + 10))}
                className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
              >
                -10s
              </button>
              <button
                type="button"
                disabled={!canSeekBack}
                onClick={() => jumpBackwards(Math.min(maxBackSec, (dvrOffsetSec || 0) + 30))}
                className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
              >
                -30s
              </button>
              {mode === 'dvr' && (
                <>
                  <select
                    value={dvrSpeed}
                    onChange={(e) => setDvrSpeed(Number(e.target.value))}
                    className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200"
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
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/30"
                  >
                    <RotateCcw className="h-3 w-3" /> Live
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="mt-2 flex items-center gap-3">
            <span className="w-12 text-right font-mono text-[11px] text-slate-400">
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
            <span className="w-12 font-mono text-[11px] text-emerald-400">
              {dvrOffsetSec === 0 ? 'LIVE' : `-${dvrOffsetSec}s`}
            </span>
          </div>
        </div>
      )}

      {/* Primary Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {activeRecording ? (
            <button
              type="button"
              disabled={busyAction === 'stop-rec'}
              onClick={onStopRecording}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop Recording
            </button>
          ) : (
            <button
              type="button"
              disabled={busyAction === 'start-rec'}
              onClick={onStartRecording}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600/90 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
            >
              <Circle className="h-3.5 w-3.5 fill-current" />
              Record MP4
            </button>
          )}

          <button
            type="button"
            disabled={busyAction === 'snapshot'}
            onClick={onCaptureSnapshot}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <Camera className="h-3.5 w-3.5 text-sky-400" />
            Snapshot
          </button>

          <button
            type="button"
            disabled={busyAction === 'motion'}
            onClick={onSimulateMotion}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <Activity className="h-3.5 w-3.5 text-amber-400" />
            Simulate Motion + Webhook
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleFlash}
          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition ${
            flashOn
              ? 'border-amber-400/50 bg-amber-400/20 text-amber-200'
              : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
          }`}
        >
          <Flashlight className="h-3.5 w-3.5" />
          Flash LED: {flashOn ? 'ON' : 'OFF'}
        </button>
      </div>
    </div>
  );
}
