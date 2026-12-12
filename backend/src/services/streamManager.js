import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import ffmpegPath from 'ffmpeg-static';
import { config } from '../config.js';
import { prisma } from '../db.js';

const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const MJPEG_BOUNDARY = 'frame';
const MAX_DVR_FRAMES = 900;

class CameraStreamSession extends EventEmitter {
  constructor(camera) {
    super();
    this.setMaxListeners(100);
    this.camera = camera;
    this.running = false;
    this.child = null;
    this.abortController = null;
    this.reconnectTimer = null;
    this.dvrFrames = [];
    this.recentFrameTs = [];
    this.latestFrame = null;
    this.latestTs = 0;
    this.viewerCount = 0;
    this.listenerCountExternal = 0;
    this.externalIngest = false;
    this.chunkBuffer = Buffer.alloc(0);
    this.idleTimer = null;
  }

  updateCamera(camera) {
    this.camera = camera;
  }

  ensureStarted() {
    this.clearIdleTimer();
    if (this.running) return;
    this.running = true;
    this.startUpstream();
  }

  scheduleIdleCheck() {
    this.clearIdleTimer();
    // Keep simulator & active cameras warm for DVR backwards scrubbing when recently viewed,
    // but stop upstream automatically if idle for 3 minutes with no viewers/listeners.
    if (this.viewerCount > 0 || this.listenerCountExternal > 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.viewerCount === 0 && this.listenerCountExternal === 0) {
        this.stop();
      }
    }, 180_000);
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  pushJpegFrame(frameBuffer) {
    const now = Date.now();
    this.latestFrame = frameBuffer;
    this.latestTs = now;
    this.recentFrameTs.push(now);
    const fpsCutoff = now - 3000;
    while (this.recentFrameTs.length > 0 && this.recentFrameTs[0] < fpsCutoff) {
      this.recentFrameTs.shift();
    }

    this.dvrFrames.push({ ts: now, buffer: frameBuffer });
    const cutoff = now - config.dvrBufferSeconds * 1000;
    while (
      this.dvrFrames.length > 0 &&
      (this.dvrFrames[0].ts < cutoff || this.dvrFrames.length > MAX_DVR_FRAMES)
    ) {
      this.dvrFrames.shift();
    }

    this.emit('frame', frameBuffer, now);
  }

  consumeStreamBytes(chunk) {
    this.chunkBuffer =
      this.chunkBuffer.length === 0 ? chunk : Buffer.concat([this.chunkBuffer, chunk]);

    while (true) {
      const soiIdx = this.chunkBuffer.indexOf(JPEG_SOI);
      if (soiIdx === -1) {
        if (this.chunkBuffer.length > 512 * 1024) {
          this.chunkBuffer = Buffer.alloc(0);
        }
        break;
      }
      if (soiIdx > 0) {
        this.chunkBuffer = this.chunkBuffer.subarray(soiIdx);
      }
      const eoiIdx = this.chunkBuffer.indexOf(JPEG_EOI, 2);
      if (eoiIdx === -1) {
        break;
      }
      const frameEnd = eoiIdx + 2;
      const frame = Buffer.from(this.chunkBuffer.subarray(0, frameEnd));
      this.chunkBuffer = this.chunkBuffer.subarray(frameEnd);
      this.pushJpegFrame(frame);
    }
  }

  startUpstream() {
    if (!this.running || this.externalIngest) return;
    this.chunkBuffer = Buffer.alloc(0);

    if (this.camera.isSimulator) {
      this.startSimulatorSource();
      return;
    }

    if (!this.camera.streamUrl) {
      this.scheduleReconnect(4000);
      return;
    }
    this.startHttpMjpegSource();
  }

  startSimulatorSource() {
    if (!ffmpegPath) {
      console.error('[StreamManager] ffmpeg-static binary not found');
      return;
    }
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-re',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x480:rate=10',
      '-q:v',
      '6',
      '-f',
      'mjpeg',
      'pipe:1',
    ];
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;

    child.stdout.on('data', (chunk) => {
      this.consumeStreamBytes(chunk);
    });

    child.stderr.on('data', (err) => {
      const msg = err.toString().trim();
      if (msg) console.warn(`[SimStream:${this.camera.deviceId}] ${msg}`);
    });

    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
      }
      if (this.running) {
        this.scheduleReconnect(1500);
      }
    });
  }

  async startHttpMjpegSource() {
    const controller = new AbortController();
    this.abortController = controller;
    try {
      const headers = {};
      if (config.deviceApiKey) {
        headers['X-Device-Key'] = config.deviceApiKey;
      }
      const res = await fetch(this.camera.streamUrl, {
        headers,
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} from ${this.camera.streamUrl}`);
      }
      const reader = res.body.getReader();
      while (this.running) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          this.consumeStreamBytes(Buffer.from(value));
        }
      }
    } catch (err) {
      if (this.running && err?.name !== 'AbortError') {
        console.warn(`[Stream:${this.camera.deviceId}] Upstream error: ${err.message}`);
      }
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
      }
      if (this.running) {
        this.scheduleReconnect(2500);
      }
    }
  }

  scheduleReconnect(delayMs) {
    if (!this.running || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.running) {
        this.startUpstream();
      }
    }, delayMs);
  }

  getLiveFps() {
    const now = Date.now();
    const fpsCutoff = now - 3000;
    while (this.recentFrameTs.length > 0 && this.recentFrameTs[0] < fpsCutoff) {
      this.recentFrameTs.shift();
    }
    if (this.recentFrameTs.length < 2) return this.recentFrameTs.length;
    const spanSec = Math.max(0.5, (now - this.recentFrameTs[0]) / 1000);
    return Math.round((this.recentFrameTs.length / spanSec) * 10) / 10;
  }

  getDvrRange() {
    const liveFps = this.getLiveFps();
    if (this.dvrFrames.length === 0) {
      return {
        oldestTs: null,
        newestTs: null,
        frameCount: 0,
        secondsAvailable: 0,
        maxBufferSeconds: config.dvrBufferSeconds,
        liveFps,
        lastFrameTs: this.latestTs || null,
      };
    }
    const oldestTs = this.dvrFrames[0].ts;
    const newestTs = this.dvrFrames[this.dvrFrames.length - 1].ts;
    return {
      oldestTs,
      newestTs,
      frameCount: this.dvrFrames.length,
      secondsAvailable: Math.max(0, Math.round((newestTs - oldestTs) / 1000)),
      maxBufferSeconds: config.dvrBufferSeconds,
      liveFps,
      lastFrameTs: this.latestTs || newestTs,
    };
  }

  getFrameAt(targetTs) {
    if (this.dvrFrames.length === 0) return null;
    if (!targetTs || targetTs >= this.dvrFrames[this.dvrFrames.length - 1].ts) {
      return this.dvrFrames[this.dvrFrames.length - 1];
    }
    if (targetTs <= this.dvrFrames[0].ts) {
      return this.dvrFrames[0];
    }

    let low = 0;
    let high = this.dvrFrames.length - 1;
    let best = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (this.dvrFrames[mid].ts <= targetTs) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return this.dvrFrames[best];
  }

  stop() {
    this.running = false;
    this.clearIdleTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.child) {
      this.child.kill('SIGTERM');
      this.child = null;
    }
  }
}

class StreamManager {
  constructor() {
    this.sessions = new Map();
  }

  getOrCreateSession(camera) {
    let session = this.sessions.get(camera.id);
    if (!session) {
      session = new CameraStreamSession(camera);
      this.sessions.set(camera.id, session);
    } else {
      session.updateCamera(camera);
    }
    return session;
  }

  async ensureActiveCamerasWarm() {
    const sims = await prisma.camera.findMany({
      where: { isSimulator: true, status: 'ONLINE' },
    });
    for (const cam of sims) {
      this.getOrCreateSession(cam).ensureStarted();
    }
  }

  writeMjpegHeaders(res) {
    res.socket?.setNoDelay?.(true);
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
  }

  writeMjpegFrame(res, frameBuffer) {
    if (res.writableEnded || res.destroyed) return false;
    // Drop stale frames if a slow viewer socket has >64KB buffered so video stays real-time live
    if (res.writableLength > 64 * 1024) return false;
    const header = `--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frameBuffer.length}\r\n\r\n`;
    res.write(header);
    res.write(frameBuffer);
    res.write('\r\n');
    return true;
  }

  attachLiveViewer(camera, req, res) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    session.viewerCount += 1;

    this.writeMjpegHeaders(res);
    if (session.latestFrame) {
      this.writeMjpegFrame(res, session.latestFrame);
    }

    const onFrame = (buf) => {
      this.writeMjpegFrame(res, buf);
    };
    session.on('frame', onFrame);

    req.on('close', () => {
      session.off('frame', onFrame);
      session.viewerCount = Math.max(0, session.viewerCount - 1);
      session.scheduleIdleCheck();
    });
  }

  attachWsViewer(camera, ws) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    session.viewerCount += 1;

    if (session.latestFrame && ws.readyState === 1) {
      ws.send(session.latestFrame, { binary: true });
    }

    const onFrame = (buf) => {
      if (ws.readyState !== 1) return;
      // Drop stale frames if viewer socket has >64KB queued so live video never lags behind
      if (ws.bufferedAmount > 64 * 1024) return;
      ws.send(buf, { binary: true });
    };
    session.on('frame', onFrame);

    ws.on('close', () => {
      session.off('frame', onFrame);
      session.viewerCount = Math.max(0, session.viewerCount - 1);
      session.scheduleIdleCheck();
    });
  }

  attachDvrStream(camera, fromTs, speed, req, res) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    session.viewerCount += 1;
    this.writeMjpegHeaders(res);

    const safeSpeed = Math.min(4, Math.max(0.5, Number(speed) || 1));
    let closed = false;
    let timer = null;
    let liveAttached = false;

    const onLiveFrame = (buf) => {
      if (!closed) this.writeMjpegFrame(res, buf);
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (liveAttached) session.off('frame', onLiveFrame);
      session.viewerCount = Math.max(0, session.viewerCount - 1);
      session.scheduleIdleCheck();
    };
    req.on('close', cleanup);

    const snapshotFrames = session.dvrFrames.slice();
    let idx = snapshotFrames.findIndex((f) => f.ts >= fromTs);
    if (idx === -1) {
      idx = Math.max(0, snapshotFrames.length - 1);
    }

    const step = () => {
      if (closed) return;
      if (idx < snapshotFrames.length) {
        const current = snapshotFrames[idx];
        this.writeMjpegFrame(res, current.buffer);
        const next = snapshotFrames[idx + 1];
        idx += 1;
        if (next) {
          const delta = Math.max(25, Math.min(500, (next.ts - current.ts) / safeSpeed));
          timer = setTimeout(step, delta);
          return;
        }
      }
      // Caught up to live edge: seamlessly transition into live stream
      if (!liveAttached) {
        liveAttached = true;
        session.on('frame', onLiveFrame);
      }
    };

    step();
  }

  async getLatestFrame(camera, timeoutMs = 5000) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    if (session.latestFrame) {
      return session.latestFrame;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.off('frame', onFrame);
        reject(new Error('Timed out waiting for camera frame'));
      }, timeoutMs);

      const onFrame = (buf) => {
        clearTimeout(timer);
        session.off('frame', onFrame);
        session.scheduleIdleCheck();
        resolve(buf);
      };
      session.on('frame', onFrame);
    });
  }

  getDvrRange(camera) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    return session.getDvrRange();
  }

  async getDvrFrameAt(camera, ts) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    const match = session.getFrameAt(ts);
    if (match) return match;
    const latest = await this.getLatestFrame(camera);
    return { ts: Date.now(), buffer: latest };
  }

  addFrameListener(camera, fn) {
    const session = this.getOrCreateSession(camera);
    session.ensureStarted();
    session.listenerCountExternal += 1;
    session.on('frame', fn);
    return () => {
      session.off('frame', fn);
      session.listenerCountExternal = Math.max(0, session.listenerCountExternal - 1);
      session.scheduleIdleCheck();
    };
  }

  setExternalIngest(camera, active) {
    const session = this.getOrCreateSession(camera);
    session.externalIngest = Boolean(active);
    if (active) {
      session.clearIdleTimer();
      session.running = true;
    } else {
      session.scheduleIdleCheck();
    }
    return session;
  }

  pushExternalFrame(camera, jpegBuffer) {
    const session = this.setExternalIngest(camera, true);
    session.pushJpegFrame(jpegBuffer);
  }

  stopCamera(cameraId) {
    const session = this.sessions.get(cameraId);
    if (session) {
      session.stop();
      this.sessions.delete(cameraId);
    }
  }

  stopAll() {
    for (const session of this.sessions.values()) {
      session.stop();
    }
    this.sessions.clear();
  }
}

export const streamManager = new StreamManager();
