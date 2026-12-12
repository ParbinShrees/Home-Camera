import { Router } from 'express';
import { prisma } from '../db.js';
import { broadcast } from '../services/realtime.js';
import {
  deleteFile,
  getStreamOrSignedUrl,
  streamLocalFileWithRange,
} from '../services/storage.js';

export const snapshotsRouter = Router();

snapshotsRouter.get('/', async (req, res, next) => {
  try {
    const where = req.query.cameraId ? { cameraId: String(req.query.cameraId) } : {};
    const snapshots = await prisma.snapshot.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        camera: {
          select: { id: true, name: true, deviceId: true },
        },
      },
    });
    res.json({ snapshots });
  } catch (err) {
    next(err);
  }
});

snapshotsRouter.get('/:id/image', async (req, res, next) => {
  try {
    const snapshot = await prisma.snapshot.findUnique({ where: { id: req.params.id } });
    if (!snapshot) return res.status(404).json({ error: 'Snapshot not found' });

    const loc = await getStreamOrSignedUrl({
      key: snapshot.storageKey,
      storageDriver: snapshot.storageDriver,
    });
    if (loc.mode === 'redirect') {
      return res.redirect(302, loc.url);
    }

    const downloadName = req.query.download === '1' ? `snapshot_${snapshot.id}.jpg` : null;
    if (!downloadName) {
      res.setHeader('Cache-Control', 'public, max-age=3600, immutable');
    }
    await streamLocalFileWithRange(req, res, loc.filePath, 'image/jpeg', downloadName);
  } catch (err) {
    next(err);
  }
});

snapshotsRouter.delete('/:id', async (req, res, next) => {
  try {
    const snapshot = await prisma.snapshot.findUnique({ where: { id: req.params.id } });
    if (!snapshot) return res.status(404).json({ error: 'Snapshot not found' });

    await deleteFile({ key: snapshot.storageKey, storageDriver: snapshot.storageDriver });
    await prisma.snapshot.delete({ where: { id: snapshot.id } });
    broadcast('snapshot:deleted', { id: snapshot.id });
    res.json({ ok: true, id: snapshot.id });
  } catch (err) {
    next(err);
  }
});
