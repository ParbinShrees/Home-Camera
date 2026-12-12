import { config } from '../config.js';
import { prisma } from '../db.js';
import { isIngestConnected, sendCommandToIngest } from './cloudIngest.js';
import { broadcast } from './realtime.js';
import { saveFile } from './storage.js';
import { streamManager } from './streamManager.js';
import { dispatchEvent } from './webhookDispatcher.js';

export const DEFAULT_CAMERA_SETTINGS = {
  framesize: 8, // SVGA 800x600
  quality: 12,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  hmirror: 0,
  vflip: 0,
  awb: 1,
  aec: 1,
  flash: 0,
  motion_enabled: 1,
  motion_threshold: 22,
};

export function parseSettings(settingsJson) {
  try {
    return { ...DEFAULT_CAMERA_SETTINGS, ...JSON.parse(settingsJson || '{}') };
  } catch {
    return { ...DEFAULT_CAMERA_SETTINGS };
  }
}

export async function applyControl(camera, variable, value) {
  const numericVal = Number(value);
  if (!Number.isFinite(numericVal)) {
    throw new Error('Control value must be numeric');
  }

  let updatedSettings = {
    ...parseSettings(camera.settingsJson),
    [variable]: numericVal,
  };

  if (!camera.isSimulator && isIngestConnected(camera.id)) {
    const payload = await sendCommandToIngest(camera.id, {
      type: 'control',
      var: variable,
      val: numericVal,
    });
    if (payload?.settings) {
      updatedSettings = { ...updatedSettings, ...payload.settings };
    }
  } else if (!camera.isSimulator && camera.controlUrl && !camera.controlUrl.startsWith('cloud-push://')) {
    const baseUrl = camera.controlUrl.replace(/\/+$/, '');
    const targetUrl = `${baseUrl}/control?var=${encodeURIComponent(variable)}&val=${encodeURIComponent(numericVal)}`;
    const res = await fetch(targetUrl, {
      headers: config.deviceApiKey ? { 'X-Device-Key': config.deviceApiKey } : {},
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      throw new Error(`ESP32-CAM rejected control command (HTTP ${res.status})`);
    }
    const payload = await res.json().catch(() => null);
    if (payload?.settings) {
      updatedSettings = { ...updatedSettings, ...payload.settings };
    }
  }

  const savedCamera = await prisma.camera.update({
    where: { id: camera.id },
    data: { settingsJson: JSON.stringify(updatedSettings) },
  });

  broadcast('camera:updated', savedCamera);
  return { camera: savedCamera, settings: updatedSettings };
}

export async function fetchCameraStatus(camera) {
  if (!camera.isSimulator && isIngestConnected(camera.id)) {
    return parseSettings(camera.settingsJson);
  }
  if (!camera.isSimulator && camera.controlUrl && !camera.controlUrl.startsWith('cloud-push://')) {
    try {
      const baseUrl = camera.controlUrl.replace(/\/+$/, '');
      const res = await fetch(`${baseUrl}/status`, {
        headers: config.deviceApiKey ? { 'X-Device-Key': config.deviceApiKey } : {},
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const remote = await res.json();
        const merged = { ...parseSettings(camera.settingsJson), ...remote };
        await prisma.camera.update({
          where: { id: camera.id },
          data: { settingsJson: JSON.stringify(merged), status: 'ONLINE', lastSeenAt: new Date() },
        });
        return merged;
      }
    } catch {
      // Fall back to cached settings when device is temporarily unreachable
    }
  }
  return parseSettings(camera.settingsJson);
}

export async function captureSnapshot(camera, triggerType = 'manual') {
  let jpegBuffer = null;

  if (!camera.isSimulator && !isIngestConnected(camera.id) && camera.controlUrl && !camera.controlUrl.startsWith('cloud-push://')) {
    try {
      const baseUrl = camera.controlUrl.replace(/\/+$/, '');
      const res = await fetch(`${baseUrl}/capture`, {
        headers: config.deviceApiKey ? { 'X-Device-Key': config.deviceApiKey } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        jpegBuffer = Buffer.from(await res.arrayBuffer());
      }
    } catch {
      // Fall back to latest buffered stream frame
    }
  }

  if (!jpegBuffer) {
    jpegBuffer = await streamManager.getLatestFrame(camera);
  }

  const stamp = Date.now();
  const key = `snapshots/${camera.deviceId}/snap_${stamp}.jpg`;
  const saved = await saveFile({
    key,
    buffer: jpegBuffer,
    contentType: 'image/jpeg',
  });

  const snapshot = await prisma.snapshot.create({
    data: {
      cameraId: camera.id,
      triggerType,
      storageDriver: saved.storageDriver,
      storageKey: saved.storageKey,
      sizeBytes: saved.sizeBytes,
    },
  });

  await prisma.cameraEvent.create({
    data: {
      cameraId: camera.id,
      type: 'snapshot.captured',
      payloadJson: JSON.stringify({
        snapshotId: snapshot.id,
        triggerType,
        sizeBytes: snapshot.sizeBytes,
      }),
    },
  });

  broadcast('snapshot:created', snapshot);
  dispatchEvent('snapshot.captured', {
    snapshotId: snapshot.id,
    cameraId: camera.id,
    deviceId: camera.deviceId,
    triggerType,
    sizeBytes: snapshot.sizeBytes,
  }).catch(() => {});

  return snapshot;
}

export async function rebootCamera(camera) {
  if (camera.isSimulator) {
    await prisma.cameraEvent.create({
      data: {
        cameraId: camera.id,
        type: 'camera.reboot',
        payloadJson: JSON.stringify({ simulator: true }),
      },
    });
    broadcast('camera:updated', camera);
    return { ok: true, rebooting: true, simulator: true };
  }

  if (!camera.isSimulator && isIngestConnected(camera.id)) {
    const res = await sendCommandToIngest(camera.id, { type: 'reboot' });
    await prisma.cameraEvent.create({
      data: {
        cameraId: camera.id,
        type: 'camera.reboot',
        payloadJson: JSON.stringify({ viaBridge: true }),
      },
    });
    return res;
  }

  if (!camera.controlUrl || camera.controlUrl.startsWith('cloud-push://')) {
    throw new Error('Camera is offline or has no reachable controlUrl');
  }

  const baseUrl = camera.controlUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/reboot`, {
    method: 'POST',
    headers: config.deviceApiKey ? { 'X-Device-Key': config.deviceApiKey } : {},
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`Reboot failed with HTTP ${res.status}`);
  }
  await prisma.cameraEvent.create({
    data: {
      cameraId: camera.id,
      type: 'camera.reboot',
      payloadJson: JSON.stringify({ simulator: false }),
    },
  });
  return res.json();
}
