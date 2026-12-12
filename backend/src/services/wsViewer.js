import { WebSocketServer } from 'ws';
import { prisma } from '../db.js';
import { streamManager } from './streamManager.js';

const viewerWss = new WebSocketServer({ noServer: true });

viewerWss.on('connection', async (ws, req) => {
  const url = new URL(req.url || '/ws/viewer', 'http://localhost');
  const cameraId = (url.searchParams.get('cameraId') || '').trim();
  if (!cameraId) {
    ws.close(1008, 'cameraId query param is required');
    return;
  }

  try {
    const camera = await prisma.camera.findUnique({ where: { id: cameraId } });
    if (!camera) {
      ws.close(1008, 'Camera not found');
      return;
    }
    streamManager.attachWsViewer(camera, ws);
  } catch (err) {
    console.error('[WsViewer] Failed to attach viewer:', err.message);
    ws.close(1011, 'Server error');
  }
});

export function handleViewerUpgrade(req, socket, head) {
  viewerWss.handleUpgrade(req, socket, head, (ws) => {
    viewerWss.emit('connection', ws, req);
  });
}
