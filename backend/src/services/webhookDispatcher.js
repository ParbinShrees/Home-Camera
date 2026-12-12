import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../db.js';
import { broadcast } from './realtime.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function signPayload(rawBody, secret) {
  const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifySignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false;
  const expected = signPayload(rawBody, secret);
  const actualBuf = Buffer.from(String(signatureHeader));
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

async function deliverToEndpoint(endpoint, eventType, data) {
  const deliveryId = uuidv4();
  const timestamp = new Date().toISOString();
  const bodyObj = {
    id: deliveryId,
    event: eventType,
    timestamp,
    data,
  };
  const rawBody = JSON.stringify(bodyObj);
  const signature = signPayload(rawBody, endpoint.secret);

  const backoffs = [0, 500, 1500];
  let attempts = 0;
  let statusCode = null;
  let responseBody = null;
  let errorMessage = null;
  let success = false;
  const startedAt = Date.now();

  for (let i = 0; i < backoffs.length; i += 1) {
    if (backoffs[i] > 0) await sleep(backoffs[i]);
    attempts = i + 1;
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ESP32Cam-NVR-Webhook/1.0',
          'X-ESP32Cam-Event': eventType,
          'X-ESP32Cam-Delivery': deliveryId,
          'X-ESP32Cam-Timestamp': timestamp,
          'X-ESP32Cam-Signature': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(5000),
      });
      statusCode = res.status;
      const text = await res.text();
      responseBody = text.slice(0, 1000);
      if (res.ok) {
        success = true;
        errorMessage = null;
        break;
      }
      errorMessage = `HTTP ${res.status}`;
      if (res.status < 500 && res.status !== 429) {
        break;
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  const latencyMs = Date.now() - startedAt;
  const delivery = await prisma.webhookDelivery.create({
    data: {
      webhookId: endpoint.id,
      eventType,
      statusCode,
      success,
      attempts,
      latencyMs,
      requestBody: rawBody,
      responseBody,
      errorMessage,
    },
    include: {
      webhook: {
        select: { id: true, name: true, url: true },
      },
    },
  });

  broadcast('webhook:delivered', delivery);
  return delivery;
}

export async function dispatchEvent(eventType, data) {
  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { enabled: true },
  });

  const matching = endpoints.filter((ep) => {
    try {
      const subscribed = JSON.parse(ep.eventsJson || '["*"]');
      return subscribed.includes('*') || subscribed.includes(eventType);
    } catch {
      return false;
    }
  });

  if (matching.length === 0) return [];
  return Promise.all(matching.map((ep) => deliverToEndpoint(ep, eventType, data)));
}

export async function sendTestWebhook(webhookId) {
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: webhookId },
  });
  if (!endpoint) {
    throw new Error('Webhook endpoint not found');
  }
  return deliverToEndpoint(endpoint, 'test.ping', {
    message: 'ESP32-CAM NVR test webhook delivery',
    webhookId: endpoint.id,
    webhookName: endpoint.name,
  });
}
