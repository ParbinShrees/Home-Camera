import crypto from 'node:crypto';
import { config } from './config.js';
import { prisma } from './db.js';
import { DEFAULT_CAMERA_SETTINGS } from './services/cameraControl.js';

export async function seedIfEmpty() {
  const cameraCount = await prisma.camera.count();
  if (cameraCount === 0) {
    await prisma.camera.create({
      data: {
        deviceId: 'esp32-sim-01',
        name: 'Virtual ESP32-CAM Simulator',
        ipAddress: '127.0.0.1',
        streamUrl: 'simulator://testsrc2',
        controlUrl: 'simulator://control',
        isSimulator: true,
        status: 'ONLINE',
        rssi: -42,
        freeHeap: 214528,
        uptimeMs: 0,
        lastSeenAt: new Date(),
        settingsJson: JSON.stringify(DEFAULT_CAMERA_SETTINGS),
      },
    });
  }

  const webhookCount = await prisma.webhookEndpoint.count();
  if (webhookCount === 0) {
    const baseUrl = config.publicBaseUrl || `http://127.0.0.1:${config.port}`;
    await prisma.webhookEndpoint.create({
      data: {
        name: 'Local Webhook Test Sink',
        url: `${baseUrl}/api/webhooks/sink`,
        secret: crypto.randomBytes(16).toString('hex'),
        eventsJson: JSON.stringify(['*']),
        enabled: true,
      },
    });
  }
}
