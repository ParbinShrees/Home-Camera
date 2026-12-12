import { Router } from 'express';
import { config } from '../config.js';
import { prisma } from '../db.js';
import {
  applyControl,
  captureSnapshot,
  DEFAULT_CAMERA_SETTINGS,
  fetchCameraStatus,
  parseSettings,
  rebootCamera,
} from '../services/cameraControl.js';
import { broadcast } from '../services/realtime.js';
import { getActiveRecording, startRecording, stopRecording } from '../services/recorder.js';
import { streamManager } from '../services/streamManager.js';
import { dispatchEvent } from '../services/webhookDispatcher.js';

export const camerasRouter = Router();

function serializeCamera(cam) {
  const activeRecording = getActiveRecording(cam.id);
  const dvr = streamManager.getDvrRange(cam);
  return {
    ...cam,
    settings: parseSettings(cam.settingsJson),
    activeRecording,
    dvr,
  };
}

async function handleHeartbeat(req, res, next) {
  try {
    const {
      deviceId,
      name,
      ipAddress,
      streamUrl,
      controlUrl,
      rssi,
      freeHeap,
      uptimeMs,
      settings,
    } = req.body || {};

    if (!deviceId) {
      return res.status(400).json({ error: 'deviceId is required' });
    }

    const existing = await prisma.camera.findUnique({ where: { deviceId } });
    const wasOffline = !existing || existing.status !== 'ONLINE';
    const mergedSettings = {
      ...(existing ? parseSettings(existing.settingsJson) : DEFAULT_CAMERA_SETTINGS),
      ...(settings && typeof settings === 'object' ? settings : {}),
    };

    const camera = await prisma.camera.upsert({
      where: { deviceId },
      create: {
        deviceId,
        name: name || deviceId,
        ipAddress: ipAddress || null,
        streamUrl: streamUrl || (ipAddress ? `http://${ipAddress}:81/stream` : null),
        controlUrl: controlUrl || (ipAddress ? `http://${ipAddress}` : null),
        isSimulator: false,
        status: 'ONLINE',
        rssi: typeof rssi === 'number' ? rssi : null,
        freeHeap: typeof freeHeap === 'number' ? freeHeap : null,
        uptimeMs: typeof uptimeMs === 'number' ? uptimeMs : null,
        lastSeenAt: new Date(),
        settingsJson: JSON.stringify(mergedSettings),
      },
      update: {
        name: name || existing?.name || deviceId,
        ipAddress: ipAddress ?? existing?.ipAddress,
        streamUrl: streamUrl ?? (ipAddress ? `http://${ipAddress}:81/stream` : existing?.streamUrl),
        controlUrl: controlUrl ?? (ipAddress ? `http://${ipAddress}` : existing?.controlUrl),
        status: 'ONLINE',
        rssi: typeof rssi === 'number' ? rssi : existing?.rssi,
        freeHeap: typeof freeHeap === 'number' ? freeHeap : existing?.freeHeap,
        uptimeMs: typeof uptimeMs === 'number' ? uptimeMs : existing?.uptimeMs,
        lastSeenAt: new Date(),
        settingsJson: JSON.stringify(mergedSettings),
      },
    });

    if (wasOffline) {
      await prisma.cameraEvent.create({
        data: {
          cameraId: camera.id,
          type: 'camera.online',
          payloadJson: JSON.stringify({ ipAddress: camera.ipAddress, rssi: camera.rssi }),
        },
      });
      dispatchEvent('camera.online', {
        cameraId: camera.id,
        deviceId: camera.deviceId,
        name: camera.name,
        ipAddress: camera.ipAddress,
      }).catch(() => {});
    }

    broadcast('camera:updated', serializeCamera(camera));
    return res.json({ ok: true, camera: serializeCamera(camera) });
  } catch (err) {
    return next(err);
  }
}

export const deviceHeartbeatHandler = handleHeartbeat;

camerasRouter.get('/', async (_req, res, next) => {
  try {
    const cameras = await prisma.camera.findMany({
      orderBy: [{ isSimulator: 'asc' }, { createdAt: 'asc' }],
    });
    res.json({ cameras: cameras.map(serializeCamera) });
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/', async (req, res, next) => {
  try {
    const { deviceId, name, ipAddress, streamUrl, controlUrl, isSimulator } = req.body || {};
    if (!deviceId || !name) {
      return res.status(400).json({ error: 'deviceId and name are required' });
    }
    const camera = await prisma.camera.create({
      data: {
        deviceId: String(deviceId).trim(),
        name: String(name).trim(),
        ipAddress: ipAddress || null,
        streamUrl: streamUrl || (ipAddress ? `http://${ipAddress}:81/stream` : null),
        controlUrl: controlUrl || (ipAddress ? `http://${ipAddress}` : null),
        isSimulator: Boolean(isSimulator),
        status: isSimulator ? 'ONLINE' : 'OFFLINE',
        settingsJson: JSON.stringify(DEFAULT_CAMERA_SETTINGS),
      },
    });
    broadcast('camera:updated', serializeCamera(camera));
    res.status(201).json({ camera: serializeCamera(camera) });
  } catch (err) {
    next(err);
  }
});

camerasRouter.patch('/:id', async (req, res, next) => {
  try {
    const { name, ipAddress, streamUrl, controlUrl } = req.body || {};
    const existing = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Camera not found' });

    const updated = await prisma.camera.update({
      where: { id: existing.id },
      data: {
        name: name ?? existing.name,
        ipAddress: ipAddress !== undefined ? ipAddress : existing.ipAddress,
        streamUrl: streamUrl !== undefined ? streamUrl : existing.streamUrl,
        controlUrl: controlUrl !== undefined ? controlUrl : existing.controlUrl,
      },
    });
    broadcast('camera:updated', serializeCamera(updated));
    res.json({ camera: serializeCamera(updated) });
  } catch (err) {
    next(err);
  }
});

camerasRouter.delete('/:id', async (req, res, next) => {
  try {
    const existing = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Camera not found' });

    await stopRecording(existing.id).catch(() => {});
    streamManager.stopCamera(existing.id);
    await prisma.camera.delete({ where: { id: existing.id } });
    broadcast('camera:deleted', { id: existing.id });
    res.json({ ok: true, id: existing.id });
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/heartbeat', handleHeartbeat);

camerasRouter.get('/:id/stream', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    streamManager.attachLiveViewer(camera, req, res);
  } catch (err) {
    next(err);
  }
});

camerasRouter.get('/:id/poster', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const frame = await streamManager.getLatestFrame(camera, 4000);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': frame.length,
      'Cache-Control': 'no-store',
      'X-Frame-Timestamp': String(Date.now()),
    });
    res.end(frame);
  } catch (err) {
    next(err);
  }
});

camerasRouter.get('/:id/dvr/range', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    res.json(streamManager.getDvrRange(camera));
  } catch (err) {
    next(err);
  }
});

camerasRouter.get('/:id/dvr/frame', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });

    const tsParam = req.query.ts ? Number(req.query.ts) : Date.now();
    const frame = await streamManager.getDvrFrameAt(camera, tsParam);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': frame.buffer.length,
      'Cache-Control': 'no-store',
      'X-Frame-Timestamp': String(frame.ts),
    });
    res.end(frame.buffer);
  } catch (err) {
    next(err);
  }
});

camerasRouter.get('/:id/dvr/stream', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const fromTs = req.query.fromTs ? Number(req.query.fromTs) : Date.now() - 10_000;
    const speed = req.query.speed ? Number(req.query.speed) : 1;
    streamManager.attachDvrStream(camera, fromTs, speed, req, res);
  } catch (err) {
    next(err);
  }
});

camerasRouter.get('/:id/status', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const settings = await fetchCameraStatus(camera);
    res.json({
      cameraId: camera.id,
      status: camera.status,
      settings,
      activeRecording: getActiveRecording(camera.id),
      dvr: streamManager.getDvrRange(camera),
    });
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/:id/control', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const { var: variable, val } = req.body || {};
    if (!variable || val === undefined) {
      return res.status(400).json({ error: 'var and val are required' });
    }
    const result = await applyControl(camera, String(variable), val);
    res.json({ ok: true, ...result, camera: serializeCamera(result.camera) });
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/:id/reboot', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const result = await rebootCamera(camera);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/:id/snapshot', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });
    const triggerType = req.body?.triggerType || 'manual';
    const snapshot = await captureSnapshot(camera, triggerType);
    res.status(201).json({ snapshot });
  } catch (err) {
    next(err);
  }
});

camerasRouter.post('/:id/simulate-motion', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });

    const payload = {
      deltaPercent: req.body?.deltaPercent ?? 34,
      simulated: true,
    };

    const event = await prisma.cameraEvent.create({
      data: {
        cameraId: camera.id,
        type: 'motion.detected',
        payloadJson: JSON.stringify(payload),
      },
    });
    broadcast('camera:event', { ...event, camera });

    dispatchEvent('motion.detected', {
      eventId: event.id,
      cameraId: camera.id,
      deviceId: camera.deviceId,
      cameraName: camera.name,
      ...payload,
    }).catch(() => {});

    let autoRecording = null;
    if (config.autoRecordOnMotion && !getActiveRecording(camera.id)) {
      const started = await startRecording(camera, {
        triggerType: 'motion',
        maxDurationSec: config.motionRecordDurationSec,
      });
      autoRecording = started.recording;
    }

    res.status(201).json({ ok: true, event, autoRecording });
  } catch (err) {
    next(err);
  }
});
