import { Router } from 'express';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { broadcast } from '../services/realtime.js';
import { getActiveRecording, startRecording } from '../services/recorder.js';
import { dispatchEvent } from '../services/webhookDispatcher.js';

export const eventsRouter = Router();

eventsRouter.get('/', async (req, res, next) => {
  try {
    const where = req.query.cameraId ? { cameraId: String(req.query.cameraId) } : {};
    const events = await prisma.cameraEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        camera: {
          select: { id: true, name: true, deviceId: true },
        },
      },
    });
    res.json({ events });
  } catch (err) {
    next(err);
  }
});

eventsRouter.post('/ingest', async (req, res, next) => {
  try {
    const { deviceId, cameraId, type, payload } = req.body || {};
    if (!type || (!deviceId && !cameraId)) {
      return res.status(400).json({ error: 'type and deviceId (or cameraId) are required' });
    }

    const camera = cameraId
      ? await prisma.camera.findUnique({ where: { id: String(cameraId) } })
      : await prisma.camera.findUnique({ where: { deviceId: String(deviceId) } });

    if (!camera) {
      return res.status(404).json({ error: 'Camera not found' });
    }

    const event = await prisma.cameraEvent.create({
      data: {
        cameraId: camera.id,
        type: String(type),
        payloadJson: JSON.stringify(payload || {}),
      },
      include: {
        camera: { select: { id: true, name: true, deviceId: true } },
      },
    });

    broadcast('camera:event', event);
    dispatchEvent(String(type), {
      eventId: event.id,
      cameraId: camera.id,
      deviceId: camera.deviceId,
      cameraName: camera.name,
      payload: payload || {},
    }).catch(() => {});

    let autoRecording = null;
    if (
      String(type) === 'motion.detected' &&
      config.autoRecordOnMotion &&
      !getActiveRecording(camera.id)
    ) {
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
