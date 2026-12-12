import { WebSocket } from 'ws';

const CLOUD_URL = (process.env.CLOUD_URL || 'https://home-camera-backend.onrender.com').replace(/\/+$/, '');
const CAMERA_IP = (process.env.CAMERA_IP || '192.168.1.83').trim();
const MAX_FPS = Math.max(1, Number(process.env.MAX_FPS || 8));
const DEVICE_API_KEY = process.env.DEVICE_API_KEY || 'dev-esp32-secret-key';

const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildWsUrl(httpBase, meta) {
  const parsed = new URL(httpBase);
  const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const qs = new URLSearchParams({
    deviceId: meta.deviceId || 'esp32-cam-01',
    name: meta.name || 'ESP32-CAM Main',
    ip: CAMERA_IP,
    key: DEVICE_API_KEY,
  });
  return `${proto}//${parsed.host}/ws/camera-ingest?${qs.toString()}`;
}

async function fetchCameraMeta() {
  try {
    const [healthRes, statusRes] = await Promise.all([
      fetch(`http://${CAMERA_IP}/health`, { signal: AbortSignal.timeout(4000) }),
      fetch(`http://${CAMERA_IP}/status`, { signal: AbortSignal.timeout(4000) }),
    ]);
    const health = healthRes.ok ? await healthRes.json() : {};
    const settings = statusRes.ok ? await statusRes.json() : {};
    return {
      deviceId: health.deviceId || 'esp32-cam-01',
      name: health.name || 'ESP32-CAM Main',
      ipAddress: health.ip || CAMERA_IP,
      rssi: health.rssi ?? null,
      freeHeap: health.freeHeap ?? null,
      uptimeMs: health.uptimeMs ?? null,
      settings,
    };
  } catch {
    return {
      deviceId: 'esp32-cam-01',
      name: 'ESP32-CAM Main',
      ipAddress: CAMERA_IP,
      settings: {},
    };
  }
}

async function resolveStreamUrl(deviceId) {
  const localBackend = (process.env.LOCAL_BACKEND_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
  try {
    const res = await fetch(`${localBackend}/api/cameras`, {
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data = await res.json();
      const cam = (data.cameras || []).find(
        (c) => c.deviceId === deviceId && !c.isSimulator
      );
      if (cam?.id) {
        return `${localBackend}/api/cameras/${cam.id}/stream`;
      }
    }
  } catch {
    // Local backend not running; pull directly from ESP32-CAM
  }
  return `http://${CAMERA_IP}:81/stream`;
}

async function pumpMjpegToWs(ws, deviceId, isClosed, onFrameSent) {
  const minIntervalMs = Math.round(1000 / MAX_FPS);
  let lastSentAt = 0;

  while (!isClosed()) {
    const controller = new AbortController();
    const onClose = () => controller.abort();
    ws.once('close', onClose);

    let lastChunkAt = Date.now();
    const stallWatchdog = setInterval(() => {
      if (Date.now() - lastChunkAt > 15_000) {
        console.warn('[CloudBridge] Frame stream stalled for 15s, reconnecting source...');
        controller.abort();
      }
    }, 3000);

    try {
      const streamUrl = await resolveStreamUrl(deviceId);
      console.log(`[CloudBridge] Pulling MJPEG from ${streamUrl}`);
      const res = await fetch(streamUrl, {
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} from ${streamUrl}`);
      }

      const reader = res.body.getReader();
      let buf = Buffer.alloc(0);

      while (!isClosed()) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        lastChunkAt = Date.now();

        buf = buf.length === 0 ? Buffer.from(value) : Buffer.concat([buf, Buffer.from(value)]);
        while (true) {
          const soi = buf.indexOf(JPEG_SOI);
          if (soi === -1) {
            if (buf.length > 512 * 1024) buf = Buffer.alloc(0);
            break;
          }
          if (soi > 0) buf = buf.subarray(soi);
          const eoi = buf.indexOf(JPEG_EOI, 2);
          if (eoi === -1) break;

          const frame = Buffer.from(buf.subarray(0, eoi + 2));
          buf = buf.subarray(eoi + 2);

          const now = Date.now();
          if (
            ws.readyState === 1 &&
            ws.bufferedAmount < 512 * 1024 &&
            now - lastSentAt >= minIntervalMs
          ) {
            lastSentAt = now;
            ws.send(frame, { binary: true });
            onFrameSent?.();
          }
        }
      }
    } catch (err) {
      if (!isClosed() && err?.name !== 'AbortError') {
        console.warn(`[CloudBridge] Stream pull error: ${err.message}`);
      }
    } finally {
      clearInterval(stallWatchdog);
      ws.off('close', onClose);
    }

    if (!isClosed()) await sleep(2000);
  }
}

async function connectLoop() {
  while (true) {
    const meta = await fetchCameraMeta();
    const wsUrl = buildWsUrl(CLOUD_URL, meta);
    console.log(`[CloudBridge] Connecting ${CAMERA_IP} -> ${CLOUD_URL} ...`);

    await new Promise((resolve) => {
      const ws = new WebSocket(wsUrl);
      let closed = false;
      let telemetryTimer = null;
      let pingTimer = null;
      let pongTimeout = null;
      let statsTimer = null;
      let framesThisMinute = 0;

      const finish = () => {
        if (closed) return;
        closed = true;
        if (telemetryTimer) clearInterval(telemetryTimer);
        if (pingTimer) clearInterval(pingTimer);
        if (pongTimeout) clearTimeout(pongTimeout);
        if (statsTimer) clearInterval(statsTimer);
        resolve();
      };

      const clearPongTimeout = () => {
        if (pongTimeout) {
          clearTimeout(pongTimeout);
          pongTimeout = null;
        }
      };

      ws.on('open', async () => {
        console.log(`[CloudBridge] Connected! Streaming http://${CAMERA_IP}:81/stream to Render`);
        ws.send(JSON.stringify({ type: 'hello', ...meta }));

        telemetryTimer = setInterval(async () => {
          if (ws.readyState !== 1) return;
          const latest = await fetchCameraMeta();
          ws.send(JSON.stringify({ type: 'hello', ...latest }));
        }, 15_000);

        pingTimer = setInterval(() => {
          if (ws.readyState !== 1) return;
          clearPongTimeout();
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          pongTimeout = setTimeout(() => {
            console.warn('[CloudBridge] Keepalive pong timeout, reconnecting...');
            ws.terminate();
          }, 20_000);
        }, 20_000);

        statsTimer = setInterval(() => {
          console.log(`[CloudBridge] Active: sent ${framesThisMinute} frames/min`);
          framesThisMinute = 0;
        }, 60_000);

        pumpMjpegToWs(
          ws,
          meta.deviceId || 'esp32-cam-01',
          () => closed,
          () => {
            framesThisMinute += 1;
          }
        );
      });

      ws.on('message', async (raw) => {
        clearPongTimeout();
        let msg;
        try {
          msg = JSON.parse(raw.toString('utf8'));
        } catch {
          return;
        }
        if (msg.type === 'pong') {
          return;
        }
        if (msg.type === 'control' && msg.requestId) {
          try {
            const res = await fetch(
              `http://${CAMERA_IP}/control?var=${encodeURIComponent(msg.var)}&val=${encodeURIComponent(msg.val)}`,
              { signal: AbortSignal.timeout(4000) }
            );
            const data = await res.json().catch(() => ({}));
            ws.send(
              JSON.stringify({
                type: 'control_result',
                requestId: msg.requestId,
                ok: res.ok,
                settings: data.settings,
                error: res.ok ? undefined : data.error || `HTTP ${res.status}`,
              })
            );
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: 'control_result',
                requestId: msg.requestId,
                ok: false,
                error: err.message,
              })
            );
          }
        } else if (msg.type === 'reboot' && msg.requestId) {
          try {
            const res = await fetch(`http://${CAMERA_IP}/reboot`, {
              method: 'POST',
              signal: AbortSignal.timeout(4000),
            });
            ws.send(
              JSON.stringify({
                type: 'control_result',
                requestId: msg.requestId,
                ok: res.ok,
                rebooting: true,
              })
            );
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: 'control_result',
                requestId: msg.requestId,
                ok: false,
                error: err.message,
              })
            );
          }
        }
      });

      ws.on('error', (err) => {
        console.warn(`[CloudBridge] WebSocket error: ${err.message}`);
      });

      ws.on('close', (code, reason) => {
        console.warn(`[CloudBridge] Disconnected (${code} ${reason?.toString() || ''}), retrying in 3s...`);
        finish();
      });
    });

    await sleep(3000);
  }
}

connectLoop();
