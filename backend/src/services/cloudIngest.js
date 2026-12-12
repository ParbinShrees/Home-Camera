import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { DEFAULT_CAMERA_SETTINGS, parseSettings } from './cameraControl.js';
import { broadcast } from './realtime.js';
import { streamManager } from './streamManager.js';

const ingestWss = new WebSocketServer({ noServer: true });
const activeIngests = new Map(); // cameraId -> { ws, camera, pending }

export function isIngestConnected(cameraId) {
  const entry = activeIngests.get(cameraId);
  return Boolean(entry && entry.ws.readyState === 1);
}

export function sendCommandToIngest(cameraId, command, timeoutMs = 5000) {
  const entry = activeIngests.get(cameraId);
  if (!entry || entry.ws.readyState !== 1) {
    return Promise.reject(new Error('Camera cloud bridge is not connected'));
  }

  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pending.delete(requestId);
      reject(new Error('Timed out waiting for camera bridge response'));
    }, timeoutMs);

    entry.pending.set(requestId, {
      resolve: (payload) => {
        clearTimeout(timer);
        resolve(payload);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });

    entry.ws.send(JSON.stringify({ ...command, requestId }));
  });
}

ingestWss.on('connection', async (ws, req) => {
  const url = new URL(req.url || '/ws/camera-ingest', 'http://localhost');
  const deviceId = (url.searchParams.get('deviceId') || '').trim();
  const name = (url.searchParams.get('name') || deviceId || 'ESP32-CAM Cloud').trim();
  const ipAddress = (url.searchParams.get('ip') || '').trim() || null;
  const providedKey = url.searchParams.get('key') || req.headers['x-device-key'] || '';

  if (!deviceId) {
    ws.close(1008, 'deviceId query param is required');
    return;
  }

  if (process.env.REQUIRE_INGEST_KEY === 'true' && providedKey !== config.deviceApiKey) {
    ws.close(1008, 'Unauthorized device key');
    return;
  }

  let camera;
  try {
    const existing = await prisma.camera.findUnique({ where: { deviceId } });
    camera = await prisma.camera.upsert({
      where: { deviceId },
      create: {
        deviceId,
        name,
        ipAddress,
        streamUrl: `cloud-push://${deviceId}`,
        controlUrl: `cloud-push://${deviceId}`,
        isSimulator: false,
        status: 'ONLINE',
        lastSeenAt: new Date(),
        settingsJson: JSON.stringify(DEFAULT_CAMERA_SETTINGS),
      },
      update: {
        name: name || existing?.name || deviceId,
        ipAddress: ipAddress ?? existing?.ipAddress,
        streamUrl: `cloud-push://${deviceId}`,
        controlUrl: `cloud-push://${deviceId}`,
        status: 'ONLINE',
        lastSeenAt: new Date(),
      },
    });
  } catch (err) {
    console.error('[CloudIngest] Failed to upsert camera:', err.message);
    ws.close(1011, 'Database error');
    return;
  }

  const prev = activeIngests.get(camera.id);
  if (prev && prev.ws !== ws) {
    prev.ws.close(1000, 'Replaced by newer ingest connection');
  }

  const entry = { ws, camera, pending: new Map(), lastDbHeartbeat: Date.now() };
  activeIngests.set(camera.id, entry);
  streamManager.setExternalIngest(camera, true);
  broadcast('camera:updated', {
    ...camera,
    settings: parseSettings(camera.settingsJson),
  });
  console.log(`[CloudIngest] Connected: ${camera.deviceId} (${camera.ipAddress || 'unknown IP'})`);

  ws.on('message', async (data, isBinary) => {
    if (isBinary) {
      const jpegBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      streamManager.pushExternalFrame(entry.camera, jpegBuf);

      const now = Date.now();
      if (now - entry.lastDbHeartbeat >= 10_000) {
        entry.lastDbHeartbeat = now;
        prisma.camera
          .update({
            where: { id: entry.camera.id },
            data: { status: 'ONLINE', lastSeenAt: new Date() },
          })
          .catch(() => {});
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'hello') {
      try {
        const mergedSettings = {
          ...parseSettings(entry.camera.settingsJson),
          ...(msg.settings && typeof msg.settings === 'object' ? msg.settings : {}),
        };
        entry.camera = await prisma.camera.update({
          where: { id: entry.camera.id },
          data: {
            name: msg.name || entry.camera.name,
            ipAddress: msg.ipAddress ?? entry.camera.ipAddress,
            rssi: typeof msg.rssi === 'number' ? msg.rssi : entry.camera.rssi,
            freeHeap: typeof msg.freeHeap === 'number' ? msg.freeHeap : entry.camera.freeHeap,
            uptimeMs: typeof msg.uptimeMs === 'number' ? msg.uptimeMs : entry.camera.uptimeMs,
            status: 'ONLINE',
            lastSeenAt: new Date(),
            settingsJson: JSON.stringify(mergedSettings),
          },
        });
        broadcast('camera:updated', {
          ...entry.camera,
          settings: mergedSettings,
        });
      } catch {
        // Ignore transient telemetry update errors
      }
      return;
    }

    if (msg.type === 'control_result' && msg.requestId) {
      const waiter = entry.pending.get(msg.requestId);
      if (waiter) {
        entry.pending.delete(msg.requestId);
        if (msg.ok) {
          waiter.resolve(msg);
        } else {
          waiter.reject(new Error(msg.error || 'Camera control failed via bridge'));
        }
      }
    }
  });

  ws.on('close', async () => {
    for (const waiter of entry.pending.values()) {
      waiter.reject(new Error('Camera bridge disconnected'));
    }
    entry.pending.clear();

    const current = activeIngests.get(camera.id);
    if (current?.ws === ws) {
      activeIngests.delete(camera.id);
      streamManager.setExternalIngest(entry.camera, false);
      try {
        const offline = await prisma.camera.update({
          where: { id: camera.id },
          data: { status: 'OFFLINE' },
        });
        broadcast('camera:updated', {
          ...offline,
          settings: parseSettings(offline.settingsJson),
        });
      } catch {
        // Ignore on shutdown
      }
      console.log(`[CloudIngest] Disconnected: ${camera.deviceId}`);
    }
  });
});

export function handleIngestUpgrade(req, socket, head) {
  ingestWss.handleUpgrade(req, socket, head, (ws) => {
    ingestWss.emit('connection', ws, req);
  });
}
