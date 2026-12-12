import { WebSocketServer } from 'ws';

let wss = null;

export function initRealtime(server) {
  wss = new WebSocketServer({ server, path: '/ws' });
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
