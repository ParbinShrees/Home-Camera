import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { DEFAULT_CAMERA_SETTINGS, parseSettings } from './cameraControl.js';
import { broadcast } from './realtime.js';
import { streamManager } from './streamManager.js';

const ingestWss = new WebSocketServer({ noServer: true });
const activeIngests = new Map(); // cameraId -> { ws, camera, pending, ... }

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

async function ensureCameraUpserted(entry, updates = {}) {
  const deviceId = entry.deviceId;
  const oldId = entry.camera?.id;
  const baseSettings = parseSettings(entry.camera?.settingsJson);
  const nextSettings =
    updates.settings && typeof updates.settings === 'object'
      ? { ...baseSettings, ...updates.settings }
      : baseSettings;

  const camera = await prisma.camera.upsert({
    where: { deviceId },
    create: {
      deviceId,
      name: updates.name || entry.camera?.name || deviceId,
      ipAddress: updates.ipAddress ?? entry.camera?.ipAddress ?? null,
      streamUrl: `cloud-push://${deviceId}`,
      controlUrl: `cloud-push://${deviceId}`,
      isSimulator: false,
      status: 'ONLINE',
      rssi: typeof updates.rssi === 'number' ? updates.rssi : entry.camera?.rssi ?? null,
      freeHeap:
        typeof updates.freeHeap === 'number' ? updates.freeHeap : entry.camera?.freeHeap ?? null,
      uptimeMs:
        typeof updates.uptimeMs === 'number' ? updates.uptimeMs : entry.camera?.uptimeMs ?? null,
      lastSeenAt: new Date(),
      settingsJson: JSON.stringify(nextSettings),
    },
    update: {
      name: updates.name || entry.camera?.name || deviceId,
      ipAddress: updates.ipAddress ?? entry.camera?.ipAddress,
      streamUrl: `cloud-push://${deviceId}`,
      controlUrl: `cloud-push://${deviceId}`,
      status: 'ONLINE',
      rssi: typeof updates.rssi === 'number' ? updates.rssi : entry.camera?.rssi,
      freeHeap: typeof updates.freeHeap === 'number' ? updates.freeHeap : entry.camera?.freeHeap,
      uptimeMs: typeof updates.uptimeMs === 'number' ? updates.uptimeMs : entry.camera?.uptimeMs,
      lastSeenAt: new Date(),
      settingsJson: JSON.stringify(nextSettings),
    },
  });

  if (oldId && oldId !== camera.id) {
    activeIngests.delete(oldId);
    activeIngests.set(camera.id, entry);
  }
  entry.camera = camera;
  streamManager.setExternalIngest(camera, true);
  return { camera, settings: nextSettings, recreated: Boolean(oldId && oldId !== camera.id) };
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

  const earlyMessages = [];
  let entry = null;
  let closedEarly = false;
  let pingInterval = null;

  const handleMessage = async (targetEntry, data, isBinary) => {
    targetEntry.lastActivityAt = Date.now();
    if (isBinary) {
      const jpegBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      streamManager.pushExternalFrame(targetEntry.camera, jpegBuf);

      const now = Date.now();
      if (now - targetEntry.lastDbHeartbeat >= 10_000) {
        targetEntry.lastDbHeartbeat = now;
        ensureCameraUpserted(targetEntry).catch(() => {});
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'pong', ts: msg.ts || Date.now() }));
      }
      return;
    }

    if (msg.type === 'hello') {
      try {
        const res = await ensureCameraUpserted(targetEntry, {
          name: msg.name,
          ipAddress: msg.ipAddress,
          rssi: msg.rssi,
          freeHeap: msg.freeHeap,
          uptimeMs: msg.uptimeMs,
          settings: msg.settings,
        });
        broadcast('camera:updated', {
          ...res.camera,
          settings: res.settings,
        });
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore transient telemetry update errors
      }
      return;
    }

    if (msg.type === 'control_result' && msg.requestId) {
      const waiter = targetEntry.pending.get(msg.requestId);
      if (waiter) {
        targetEntry.pending.delete(msg.requestId);
        if (msg.ok) {
          waiter.resolve(msg);
        } else {
          waiter.reject(new Error(msg.error || 'Camera control failed via bridge'));
        }
      }
    }
  };

  ws.on('message', (data, isBinary) => {
    if (!entry) {
      earlyMessages.push({ data, isBinary });
      return;
    }
    handleMessage(entry, data, isBinary);
  });

  ws.on('close', async () => {
    closedEarly = true;
    if (pingInterval) clearInterval(pingInterval);
    if (!entry) return;
    for (const waiter of entry.pending.values()) {
      waiter.reject(new Error('Camera bridge disconnected'));
    }
    entry.pending.clear();

    const currentId = entry.camera?.id;
    const current = activeIngests.get(currentId);
    if (current?.ws === ws) {
      activeIngests.delete(currentId);
      streamManager.setExternalIngest(entry.camera, false);
      try {
        const offline = await prisma.camera.update({
          where: { id: currentId },
          data: { status: 'OFFLINE' },
        });
        broadcast('camera:updated', {
          ...offline,
          settings: parseSettings(offline.settingsJson),
        });
      } catch {
        // Ignore if camera row was already deleted
      }
      console.log(`[CloudIngest] Disconnected: ${deviceId}`);
    }
  });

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

  if (closedEarly || ws.readyState !== 1) {
    return;
  }

  const prev = activeIngests.get(camera.id);
  if (prev && prev.ws !== ws) {
    prev.ws.close(1000, 'Replaced by newer ingest connection');
  }

  entry = {
    ws,
    deviceId,
    camera,
    pending: new Map(),
    lastDbHeartbeat: Date.now(),
    lastActivityAt: Date.now(),
  };
  activeIngests.set(camera.id, entry);
  streamManager.setExternalIngest(camera, true);
  broadcast('camera:updated', {
    ...camera,
    settings: parseSettings(camera.settingsJson),
  });
  console.log(`[CloudIngest] Connected: ${camera.deviceId} (${camera.ipAddress || 'unknown IP'})`);

  pingInterval = setInterval(() => {
    if (ws.readyState !== 1) return;
    if (Date.now() - entry.lastActivityAt > 60_000) {
      console.warn(`[CloudIngest] Inactivity timeout for ${entry.deviceId}, terminating`);
      ws.terminate();
    }
  }, 30_000);

  for (const m of earlyMessages.splice(0)) {
    await handleMessage(entry, m.data, m.isBinary);
  }
});

export function handleIngestUpgrade(req, socket, head) {
  ingestWss.handleUpgrade(req, socket, head, (ws) => {
    ingestWss.emit('connection', ws, req);
  });
}
