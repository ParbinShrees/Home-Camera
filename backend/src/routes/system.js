import { Router } from 'express';
import ffmpegPath from 'ffmpeg-static';
import { config } from '../config.js';
import { scanSerialPorts } from '../services/serialScanner.js';
import { getStorageStatus } from '../services/storage.js';

export const systemRouter = Router();

systemRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    ffmpegAvailable: Boolean(ffmpegPath),
    dvrBufferSeconds: config.dvrBufferSeconds,
    autoRecordOnMotion: config.autoRecordOnMotion,
    storage: getStorageStatus(),
    databaseProvider: config.databaseUrl.startsWith('postgres') ? 'postgresql' : 'sqlite',
  });
});

systemRouter.get('/serial-ports', async (_req, res, next) => {
  try {
    const result = await scanSerialPorts();
    res.json(result);
  } catch (err) {
    next(err);
  }
});
