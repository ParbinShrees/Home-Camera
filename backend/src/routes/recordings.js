import { Router } from 'express';
import { prisma } from '../db.js';
import { broadcast } from '../services/realtime.js';
import { startRecording, stopRecording } from '../services/recorder.js';
import {
  deleteFile,
  getStreamOrSignedUrl,
  streamLocalFileWithRange,
} from '../services/storage.js';

export const recordingsRouter = Router();

recordingsRouter.get('/recordings', async (req, res, next) => {
  try {
    const where = req.query.cameraId ? { cameraId: String(req.query.cameraId) } : {};
    const recordings = await prisma.recording.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      take: 100,
      include: {
        camera: {
          select: { id: true, name: true, deviceId: true },
        },
      },
    });
    res.json({ recordings });
  } catch (err) {
    next(err);
  }
});

recordingsRouter.post('/cameras/:id/recordings/start', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });

    const { triggerType, maxDurationSec } = req.body || {};
    const result = await startRecording(camera, { triggerType, maxDurationSec });
    res.status(result.alreadyRecording ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

recordingsRouter.post('/cameras/:id/recordings/stop', async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Camera not found' });

    const recording = await stopRecording(camera.id);
    if (!recording) {
      return res.status(404).json({ error: 'No active recording for this camera' });
    }
    res.json({ recording });
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get('/recordings/:id/video', async (req, res, next) => {
  try {
    const recording = await prisma.recording.findUnique({ where: { id: req.params.id } });
    if (!recording || !recording.storageKey) {
      return res.status(404).json({ error: 'Recording video not found' });
    }

    const loc = await getStreamOrSignedUrl({
      key: recording.storageKey,
      storageDriver: recording.storageDriver,
    });

    if (loc.mode === 'redirect') {
      return res.redirect(302, loc.url);
    }

    const downloadName = req.query.download === '1' ? `recording_${recording.id}.mp4` : null;
    await streamLocalFileWithRange(req, res, loc.filePath, recording.mimeType, downloadName);
  } catch (err) {
    next(err);
  }
});

recordingsRouter.get('/recordings/:id/thumbnail', async (req, res, next) => {
  try {
    const recording = await prisma.recording.findUnique({ where: { id: req.params.id } });
    if (!recording || !recording.thumbnailKey) {
      return res.status(404).json({ error: 'Thumbnail not found' });
    }

    const loc = await getStreamOrSignedUrl({
      key: recording.thumbnailKey,
      storageDriver: recording.storageDriver,
    });

    if (loc.mode === 'redirect') {
      return res.redirect(302, loc.url);
    }

    res.setHeader('Cache-Control', 'public, max-age=3600, immutable');
    await streamLocalFileWithRange(req, res, loc.filePath, 'image/jpeg');
  } catch (err) {
    next(err);
  }
});

recordingsRouter.delete('/recordings/:id', async (req, res, next) => {
  try {
    const recording = await prisma.recording.findUnique({ where: { id: req.params.id } });
    if (!recording) return res.status(404).json({ error: 'Recording not found' });

    await deleteFile({ key: recording.storageKey, storageDriver: recording.storageDriver });
    if (recording.thumbnailKey) {
      await deleteFile({ key: recording.thumbnailKey, storageDriver: recording.storageDriver });
    }
    await prisma.recording.delete({ where: { id: recording.id } });
    broadcast('recording:deleted', { id: recording.id });
    res.json({ ok: true, id: recording.id });
  } catch (err) {
    next(err);
  }
});
