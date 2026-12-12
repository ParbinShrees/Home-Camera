import assert from 'node:assert/strict';

const BASE = process.env.API_BASE || 'http://127.0.0.1:4000';

async function jsonFetch(path, options = {}) {
  const { headers: extraHeaders, ...rest } = options;
  const res = await fetch(`${BASE}${path}`, {
    ...rest,
    headers: { 'Content-Type': 'application/json', ...(extraHeaders || {}) },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`${options.method || 'GET'} ${path} -> HTTP ${res.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run() {
  console.log('1. Checking /api/system/health...');
  const health = await jsonFetch('/api/system/health');
  assert.equal(health.ok, true);
  assert.equal(health.ffmpegAvailable, true);
  console.log('   OK:', health);

  console.log('2. Checking /api/system/serial-ports...');
  const serial = await jsonFetch('/api/system/serial-ports');
  assert.equal(typeof serial.detectedEsp32, 'boolean');
  console.log(`   OK: detectedEsp32=${serial.detectedEsp32}, totalPorts=${serial.ports.length}`);

  console.log('3. Fetching seeded cameras...');
  const { cameras } = await jsonFetch('/api/cameras');
  assert.ok(cameras.length >= 1, 'Expected at least 1 seeded camera');
  const cam = cameras.find((c) => c.isSimulator) || cameras[0];
  console.log(`   OK: ${cam.name} (${cam.deviceId}, status=${cam.status})`);

  console.log('4. Testing live MJPEG stream frames...');
  const streamCtrl = new AbortController();
  const streamRes = await fetch(`${BASE}/api/cameras/${cam.id}/stream`, {
    signal: streamCtrl.signal,
  });
  assert.equal(streamRes.status, 200);
  assert.ok(streamRes.headers.get('content-type')?.includes('multipart/x-mixed-replace'));
  const reader = streamRes.body.getReader();
  let collected = Buffer.alloc(0);
  while (collected.length < 4096) {
    const { value, done } = await reader.read();
    if (done) break;
    collected = Buffer.concat([collected, Buffer.from(value)]);
  }
  streamCtrl.abort();
  assert.ok(collected.includes(Buffer.from([0xff, 0xd8])), 'Expected JPEG SOI marker in live stream');
  assert.ok(collected.includes(Buffer.from([0xff, 0xd9])), 'Expected JPEG EOI marker in live stream');
  console.log(`   OK: Received ${collected.length} bytes of live MJPEG stream`);

  // Wait briefly so DVR buffer accumulates frames
  await sleep(1500);

  console.log('5. Testing DVR backwards range and frame lookup...');
  const dvrRange = await jsonFetch(`/api/cameras/${cam.id}/dvr/range`);
  assert.ok(dvrRange.frameCount > 0, 'Expected DVR buffer to have frames');
  const dvrFrameRes = await fetch(`${BASE}/api/cameras/${cam.id}/dvr/frame?ts=${dvrRange.oldestTs}`);
  assert.equal(dvrFrameRes.status, 200);
  assert.equal(dvrFrameRes.headers.get('content-type'), 'image/jpeg');
  const dvrFrameBuf = Buffer.from(await dvrFrameRes.arrayBuffer());
  assert.ok(dvrFrameBuf.length > 500, 'Expected valid JPEG frame from DVR');

  const dvrStreamCtrl = new AbortController();
  const dvrStreamRes = await fetch(
    `${BASE}/api/cameras/${cam.id}/dvr/stream?fromTs=${dvrRange.oldestTs}&speed=2`,
    { signal: dvrStreamCtrl.signal }
  );
  assert.equal(dvrStreamRes.status, 200);
  const dvrReader = dvrStreamRes.body.getReader();
  let dvrCollected = Buffer.alloc(0);
  while (dvrCollected.length < 4096) {
    const { value, done } = await dvrReader.read();
    if (done) break;
    dvrCollected = Buffer.concat([dvrCollected, Buffer.from(value)]);
  }
  dvrStreamCtrl.abort();
  assert.ok(dvrCollected.includes(Buffer.from([0xff, 0xd8])), 'Expected JPEG frame in DVR backwards stream');
  console.log(`   OK: DVR buffered ${dvrRange.frameCount} frames (${dvrRange.secondsAvailable}s), oldest JPEG ${dvrFrameBuf.length} bytes, DVR stream ${dvrCollected.length} bytes`);

  console.log('6. Testing MP4 Recording Start -> Wait -> Stop -> HTTP 206 Range playback...');
  const startRes = await jsonFetch(`/api/cameras/${cam.id}/recordings/start`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'manual' }),
  });
  assert.ok(startRes.recording?.id);
  await sleep(2500);
  const stopRes = await jsonFetch(`/api/cameras/${cam.id}/recordings/stop`, {
    method: 'POST',
  });
  assert.equal(stopRes.recording.status, 'COMPLETED');
  assert.ok(stopRes.recording.sizeBytes > 1000, 'Expected non-empty MP4 recording');

  const videoRangeRes = await fetch(`${BASE}/api/recordings/${stopRes.recording.id}/video`, {
    headers: { Range: 'bytes=0-1023' },
  });
  assert.equal(videoRangeRes.status, 206);
  assert.equal(videoRangeRes.headers.get('content-type'), 'video/mp4');
  console.log(`   OK: Recording ${stopRes.recording.id} (${stopRes.recording.sizeBytes} bytes, ${stopRes.recording.durationSec}s) streamed with HTTP 206`);

  console.log('7. Testing Snapshot capture...');
  const snapRes = await jsonFetch(`/api/cameras/${cam.id}/snapshot`, {
    method: 'POST',
    body: JSON.stringify({ triggerType: 'manual' }),
  });
  const snapImgRes = await fetch(`${BASE}/api/snapshots/${snapRes.snapshot.id}/image`);
  assert.equal(snapImgRes.status, 200);
  assert.equal(snapImgRes.headers.get('content-type'), 'image/jpeg');
  console.log(`   OK: Snapshot ${snapRes.snapshot.id} (${snapRes.snapshot.sizeBytes} bytes)`);

  console.log('8. Testing Camera Control update...');
  const ctrlRes = await jsonFetch(`/api/cameras/${cam.id}/control`, {
    method: 'POST',
    body: JSON.stringify({ var: 'flash', val: 128 }),
  });
  assert.equal(ctrlRes.settings.flash, 128);
  await jsonFetch(`/api/cameras/${cam.id}/control`, {
    method: 'POST',
    body: JSON.stringify({ var: 'flash', val: 0 }),
  });
  console.log('   OK: Flash control updated and reset');

  console.log('9. Testing Signed Outbound Webhook Delivery & Inbound Webhook...');
  const createdSink = await jsonFetch('/api/webhooks', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Verify Temporary Sink',
      url: `${BASE}/api/webhooks/sink`,
      events: ['*'],
    }),
  });
  const testDelivery = await jsonFetch(`/api/webhooks/${createdSink.webhook.id}/test`, {
    method: 'POST',
  });
  assert.equal(testDelivery.delivery.success, true);
  assert.equal(testDelivery.delivery.statusCode, 200);
  const parsedSinkResp = JSON.parse(testDelivery.delivery.responseBody);
  assert.equal(parsedSinkResp.signatureValid, true);
  await jsonFetch(`/api/webhooks/${createdSink.webhook.id}`, { method: 'DELETE' });

  const inbound = await jsonFetch('/api/webhooks/inbound', {
    method: 'POST',
    headers: { 'X-Webhook-Secret': 'dev-inbound-secret' },
    body: JSON.stringify({ action: 'capture_snapshot', cameraId: cam.id }),
  });
  assert.equal(inbound.ok, true);
  console.log('   OK: Outbound HMAC signature verified + inbound webhook executed');

  // Cleanup test artifacts created by verify.mjs so user starts clean
  await jsonFetch(`/api/recordings/${stopRes.recording.id}`, { method: 'DELETE' });
  await jsonFetch(`/api/snapshots/${snapRes.snapshot.id}`, { method: 'DELETE' });
  await jsonFetch(`/api/snapshots/${inbound.snapshot.id}`, { method: 'DELETE' });

  console.log('\nALL BACKEND E2E CHECKS PASSED!');
}

run().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
