import { WebSocketServer } from 'ws';

let wss = null;

export function initRealtime() {
  wss = new WebSocketServer({ noServer: true });
  wss.on('connection', (socket) => {
    socket.send(
      JSON.stringify({
        type: 'connected',
        ts: new Date().toISOString(),
      })
    );
  });
  return wss;
}

export function handleRealtimeUpgrade(req, socket, head) {
  if (!wss) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
}

export function broadcast(type, data) {
  if (!wss) return;
  const payload = JSON.stringify({
    type,
    data,
    ts: new Date().toISOString(),
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}
