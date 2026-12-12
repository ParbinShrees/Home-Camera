export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export function apiUrl(path) {
  if (!path) return API_BASE;
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

export function wsUrl(path) {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (API_BASE) {
    const parsed = new URL(API_BASE);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}${cleanPath}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${cleanPath}`;
}

async function request(url, options = {}) {
  const res = await fetch(apiUrl(url), {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  // System & Hardware
  getHealth: () => request('/api/system/health'),
  scanSerialPorts: () => request('/api/system/serial-ports'),

  // Cameras
  getCameras: () => request('/api/cameras'),
  createCamera: (payload) =>
    request('/api/cameras', { method: 'POST', body: JSON.stringify(payload) }),
  deleteCamera: (id) => request(`/api/cameras/${id}`, { method: 'DELETE' }),
  getDvrRange: (id) => request(`/api/cameras/${id}/dvr/range`),
  controlCamera: (id, variable, val) =>
    request(`/api/cameras/${id}/control`, {
      method: 'POST',
      body: JSON.stringify({ var: variable, val }),
    }),
  rebootCamera: (id) => request(`/api/cameras/${id}/reboot`, { method: 'POST' }),
  captureSnapshot: (id) => request(`/api/cameras/${id}/snapshot`, { method: 'POST' }),
  simulateMotion: (id) =>
    request(`/api/cameras/${id}/simulate-motion`, { method: 'POST' }),

  // Recordings
  getRecordings: (cameraId) =>
    request(`/api/recordings${cameraId ? `?cameraId=${encodeURIComponent(cameraId)}` : ''}`),
  startRecording: (cameraId) =>
    request(`/api/cameras/${cameraId}/recordings/start`, { method: 'POST' }),
  stopRecording: (cameraId) =>
    request(`/api/cameras/${cameraId}/recordings/stop`, { method: 'POST' }),
  deleteRecording: (id) => request(`/api/recordings/${id}`, { method: 'DELETE' }),

  // Snapshots
  getSnapshots: (cameraId) =>
    request(`/api/snapshots${cameraId ? `?cameraId=${encodeURIComponent(cameraId)}` : ''}`),
  deleteSnapshot: (id) => request(`/api/snapshots/${id}`, { method: 'DELETE' }),

  // Events
  getEvents: (cameraId) =>
    request(`/api/events${cameraId ? `?cameraId=${encodeURIComponent(cameraId)}` : ''}`),

  // Webhooks
  getWebhooks: () => request('/api/webhooks'),
  createWebhook: (payload) =>
    request('/api/webhooks', { method: 'POST', body: JSON.stringify(payload) }),
  updateWebhook: (id, payload) =>
    request(`/api/webhooks/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteWebhook: (id) => request(`/api/webhooks/${id}`, { method: 'DELETE' }),
  testWebhook: (id) => request(`/api/webhooks/${id}/test`, { method: 'POST' }),
  getWebhookDeliveries: () => request('/api/webhooks/deliveries'),
};

export function createRealtimeSocket(onMessage, onStatus) {
  let ws = null;
  let closed = false;
  let reconnectTimer = null;

  function connect() {
    if (closed) return;
    let url;
    if (API_BASE) {
      const parsed = new URL(API_BASE);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${wsProto}//${parsed.host}/ws`;
    } else {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${proto}//${window.location.host}/ws`;
    }
    ws = new WebSocket(url);

    ws.onopen = () => {
      onStatus?.(true);
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        onMessage?.(parsed);
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onclose = () => {
      onStatus?.(false);
      if (!closed) {
        reconnectTimer = setTimeout(connect, 2500);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  }

  connect();

  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
