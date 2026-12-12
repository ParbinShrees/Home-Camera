import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { applyControl, captureSnapshot } from '../services/cameraControl.js';
import { startRecording, stopRecording } from '../services/recorder.js';
import { sendTestWebhook, verifySignature } from '../services/webhookDispatcher.js';

export const webhooksRouter = Router();

webhooksRouter.get('/', async (_req, res, next) => {
  try {
    const endpoints = await prisma.webhookEndpoint.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.json({
      webhooks: endpoints.map((ep) => ({
        ...ep,
        events: JSON.parse(ep.eventsJson || '["*"]'),
      })),
    });
  } catch (err) {
    next(err);
  }
});

webhooksRouter.post('/', async (req, res, next) => {
  try {
    const { name, url, secret, events, enabled } = req.body || {};
    if (!name || !url) {
      return res.status(400).json({ error: 'name and url are required' });
    }
    const normalizedEvents = Array.isArray(events) && events.length > 0 ? events : ['*'];
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        name: String(name).trim(),
        url: String(url).trim(),
        secret: secret ? String(secret) : crypto.randomBytes(16).toString('hex'),
        eventsJson: JSON.stringify(normalizedEvents),
        enabled: enabled === undefined ? true : Boolean(enabled),
      },
    });
    res.status(201).json({
      webhook: { ...endpoint, events: normalizedEvents },
    });
  } catch (err) {
    next(err);
  }
});

webhooksRouter.patch('/:id', async (req, res, next) => {
  try {
    const existing = await prisma.webhookEndpoint.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Webhook endpoint not found' });

    const { name, url, secret, events, enabled } = req.body || {};
    const updated = await prisma.webhookEndpoint.update({
      where: { id: existing.id },
      data: {
        name: name ?? existing.name,
        url: url ?? existing.url,
        secret: secret ?? existing.secret,
        eventsJson: Array.isArray(events) ? JSON.stringify(events) : existing.eventsJson,
        enabled: enabled === undefined ? existing.enabled : Boolean(enabled),
      },
    });
    res.json({
      webhook: { ...updated, events: JSON.parse(updated.eventsJson || '["*"]') },
    });
  } catch (err) {
    next(err);
  }
});

webhooksRouter.delete('/:id', async (req, res, next) => {
  try {
    await prisma.webhookEndpoint.delete({ where: { id: req.params.id } });
    res.json({ ok: true, id: req.params.id });
  } catch (err) {
    next(err);
  }
});

webhooksRouter.post('/:id/test', async (req, res, next) => {
  try {
    const delivery = await sendTestWebhook(req.params.id);
    res.json({ delivery });
  } catch (err) {
    next(err);
  }
});

webhooksRouter.get('/deliveries', async (req, res, next) => {
  try {
    const where = req.query.webhookId ? { webhookId: String(req.query.webhookId) } : {};
    const deliveries = await prisma.webhookDelivery.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        webhook: {
          select: { id: true, name: true, url: true },
        },
      },
    });
    res.json({ deliveries });
  } catch (err) {
    next(err);
  }
});

// Inbound automation webhook for external triggers (Home Assistant, IFTTT, AWS EventBridge, etc.)
webhooksRouter.post('/inbound', async (req, res, next) => {
  try {
    const headerSecret = req.get('X-Webhook-Secret');
    const signature = req.get('X-ESP32Cam-Signature');
    const rawBody = req.rawBody || JSON.stringify(req.body || {});

    const secretOk = headerSecret && headerSecret === config.inboundWebhookSecret;
    const sigOk = signature && verifySignature(rawBody, signature, config.inboundWebhookSecret);
    if (!secretOk && !sigOk) {
      return res.status(401).json({ error: 'Invalid webhook secret or HMAC signature' });
    }

    const { action, cameraId, deviceId, value, durationSec } = req.body || {};
    if (!action) {
      return res.status(400).json({ error: 'action is required' });
    }

    const camera = cameraId
      ? await prisma.camera.findUnique({ where: { id: String(cameraId) } })
      : deviceId
      ? await prisma.camera.findUnique({ where: { deviceId: String(deviceId) } })
      : await prisma.camera.findFirst({ orderBy: { createdAt: 'asc' } });

    if (!camera) {
      return res.status(404).json({ error: 'Target camera not found' });
    }

    await prisma.cameraEvent.create({
      data: {
        cameraId: camera.id,
        type: 'webhook.inbound',
        payloadJson: JSON.stringify({ action, value, durationSec }),
      },
    });

    if (action === 'start_recording') {
      const result = await startRecording(camera, {
        triggerType: 'webhook',
        maxDurationSec: durationSec || 30,
      });
      return res.json({ ok: true, action, result });
    }
    if (action === 'stop_recording') {
      const recording = await stopRecording(camera.id);
      return res.json({ ok: true, action, recording });
    }
    if (action === 'capture_snapshot') {
      const snapshot = await captureSnapshot(camera, 'webhook');
      return res.json({ ok: true, action, snapshot });
    }
    if (action === 'set_flash') {
      const result = await applyControl(camera, 'flash', Number(value ?? 0));
      return res.json({ ok: true, action, settings: result.settings });
    }

    return res.status(400).json({ error: `Unsupported action: ${action}` });
  } catch (err) {
    next(err);
  }
});

// Built-in verification sink so users can test signed outbound webhooks immediately
webhooksRouter.post('/sink', async (req, res) => {
  const event = req.get('X-ESP32Cam-Event') || req.body?.event || 'unknown';
  const deliveryId = req.get('X-ESP32Cam-Delivery') || null;
  const signature = req.get('X-ESP32Cam-Signature') || null;
  const rawBody = req.rawBody || JSON.stringify(req.body || {});

  // Match against any endpoint pointing to this sink to verify HMAC
  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { url: { contains: '/api/webhooks/sink' } },
  });
  const signatureValid = endpoints.some((ep) => verifySignature(rawBody, signature, ep.secret));

  res.json({
    received: true,
    event,
    deliveryId,
    signatureValid,
    receivedAt: new Date().toISOString(),
  });
});
