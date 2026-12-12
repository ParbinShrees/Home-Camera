import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { config } from './config.js';
import { prisma } from './db.js';
import { camerasRouter, deviceHeartbeatHandler } from './routes/cameras.js';
import { eventsRouter } from './routes/events.js';
import { recordingsRouter } from './routes/recordings.js';
import { snapshotsRouter } from './routes/snapshots.js';
import { systemRouter } from './routes/system.js';
import { webhooksRouter } from './routes/webhooks.js';
import { seedIfEmpty } from './seed.js';
import { handleIngestUpgrade } from './services/cloudIngest.js';
import { broadcast, handleRealtimeUpgrade, initRealtime } from './services/realtime.js';
import { handleViewerUpgrade } from './services/wsViewer.js';
import { stopAllRecordings } from './services/recorder.js';
import { ensureStorageDirs } from './services/storage.js';
import { streamManager } from './services/streamManager.js';
import { dispatchEvent } from './services/webhookDispatcher.js';

const app = express();
app.set('trust proxy', 1);

function buildCorsOrigin() {
  if (config.corsOrigin === '*') return true;
  const configured = config.corsOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return Array.from(
    new Set([...configured, 'http://localhost:5173', 'http://127.0.0.1:5173'])
  );
}

app.use(
  cors({
    origin: buildCorsOrigin(),
    credentials: true,
  })
);

app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

app.get('/', (_req, res) => {
  res.json({
    service: 'esp32-cam-nvr-backend',
    ok: true,
    health: '/api/system/health',
  });
});

app.use('/api/cameras', camerasRouter);
app.post('/api/devices/heartbeat', deviceHeartbeatHandler);
app.use('/api', recordingsRouter);
app.use('/api/snapshots', snapshotsRouter);
app.use('/api/events', eventsRouter);
app.use('/api/webhooks', webhooksRouter);
app.use('/api/system', systemRouter);

app.use((err, _req, res, _next) => {
  console.error('[API Error]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

const server = http.createServer(app);
initRealtime();

server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname === '/ws') {
    handleRealtimeUpgrade(req, socket, head);
    return;
  }
  if (pathname === '/ws/camera-ingest') {
    handleIngestUpgrade(req, socket, head);
    return;
  }
  if (pathname === '/ws/viewer') {
    handleViewerUpgrade(req, socket, head);
    return;
  }
  socket.destroy();
});

let stalenessTimer = null;

async function checkOfflineCameras() {
  try {
    const cutoff = new Date(Date.now() - 45_000);
    const stale = await prisma.camera.findMany({
      where: {
        isSimulator: false,
        status: 'ONLINE',
        lastSeenAt: { lt: cutoff },
      },
    });

    for (const cam of stale) {
      const updated = await prisma.camera.update({
        where: { id: cam.id },
        data: { status: 'OFFLINE' },
      });
      await prisma.cameraEvent.create({
        data: {
          cameraId: cam.id,
          type: 'camera.offline',
          payloadJson: JSON.stringify({ lastSeenAt: cam.lastSeenAt }),
        },
      });
      broadcast('camera:updated', updated);
      dispatchEvent('camera.offline', {
        cameraId: cam.id,
        deviceId: cam.deviceId,
        name: cam.name,
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[StalenessCheck]', err.message);
  }
}

async function shutdown() {
  console.log('\n[Server] Shutting down...');
  if (stalenessTimer) clearInterval(stalenessTimer);
  await stopAllRecordings();
  streamManager.stopAll();
  server.close(() => {
    prisma.$disconnect().finally(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

async function start() {
  await ensureStorageDirs();
  await seedIfEmpty();
  if (!config.isProduction) {
    await streamManager.ensureActiveCamerasWarm();
  }

  stalenessTimer = setInterval(checkOfflineCameras, 15_000);

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[Server] ESP32-CAM NVR Backend running on http://0.0.0.0:${config.port}`);
  });
}

start().catch((err) => {
  console.error('[Server] Startup failed:', err);
  process.exit(1);
});
