import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { broadcast } from './realtime.js';
import { ensureStorageDirs, saveFile } from './storage.js';
import { streamManager } from './streamManager.js';
import { dispatchEvent } from './webhookDispatcher.js';

const activeRecordings = new Map();

export function getActiveRecording(cameraId) {
  const active = activeRecordings.get(cameraId);
  if (!active) return null;
  return {
    recordingId: active.recordingId,
    cameraId,
    startedAt: active.startedAt,
    triggerType: active.triggerType,
    frameCount: active.frameCount,
  };
}

export async function startRecording(camera, options = {}) {
  const existing = activeRecordings.get(camera.id);
  if (existing) {
    return {
      alreadyRecording: true,
      recording: await prisma.recording.findUnique({ where: { id: existing.recordingId } }),
    };
  }

  if (!ffmpegPath) {
    throw new Error('ffmpeg-static binary is unavailable');
  }

  await ensureStorageDirs();
  const triggerType = options.triggerType || 'manual';
  const maxDurationSec = Math.min(
    config.maxRecordingSeconds,
    Math.max(3, Number(options.maxDurationSec || config.maxRecordingSeconds))
  );

  const recording = await prisma.recording.create({
    data: {
      cameraId: camera.id,
      status: 'RECORDING',
      triggerType,
      storageDriver: 'local',
      storageKey: '',
    },
  });

  const baseName = `${camera.deviceId}_${recording.id}`;
  const tempVideoPath = path.join(config.tempDir, `${baseName}.mp4`);
  const tempThumbPath = path.join(config.tempDir, `${baseName}.jpg`);

  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'mjpeg',
    '-use_wallclock_as_timestamps',
    '1',
    '-i',
    'pipe:0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '10',
    '-movflags',
    '+faststart',
    tempVideoPath,
  ];

  const ffmpegProc = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  const stderrChunks = [];
  ffmpegProc.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString()));

  // Ensure ffmpeg exits cleanly
  const exitPromise = new Promise((resolve) => {
    ffmpegProc.on('close', (code) => resolve(code));
  });

  const state = {
    recordingId: recording.id,
    camera,
    triggerType,
    startedAt: recording.startedAt,
    tempVideoPath,
    tempThumbPath,
    ffmpegProc,
    exitPromise,
    frameCount: 0,
    thumbSaved: false,
    writingBlocked: false,
    autoStopTimer: null,
    unsubscribe: null,
    stopping: false,
  };

  ffmpegProc.stdin.on('drain', () => {
    state.writingBlocked = false;
  });
  ffmpegProc.stdin.on('error', () => {
    state.writingBlocked = true;
  });

  const onFrame = (jpegBuffer) => {
    if (state.stopping || ffmpegProc.stdin.destroyed) return;
    if (!state.thumbSaved) {
      state.thumbSaved = true;
      fsp.writeFile(tempThumbPath, jpegBuffer).catch(() => {});
    }
    if (state.writingBlocked) return;
    state.frameCount += 1;
    const ok = ffmpegProc.stdin.write(jpegBuffer);
    if (!ok) {
      state.writingBlocked = true;
    }
  };

  state.unsubscribe = streamManager.addFrameListener(camera, onFrame);
  state.autoStopTimer = setTimeout(() => {
    stopRecording(camera.id).catch((err) => {
      console.error(`[Recorder] Auto-stop failed for ${camera.id}:`, err);
    });
  }, maxDurationSec * 1000);

  activeRecordings.set(camera.id, state);

  await prisma.cameraEvent.create({
    data: {
      cameraId: camera.id,
      type: 'recording.started',
      payloadJson: JSON.stringify({ recordingId: recording.id, triggerType }),
    },
  });

  broadcast('recording:started', {
    recordingId: recording.id,
    cameraId: camera.id,
    triggerType,
    startedAt: recording.startedAt,
  });

  dispatchEvent('recording.started', {
    recordingId: recording.id,
    cameraId: camera.id,
    deviceId: camera.deviceId,
    triggerType,
  }).catch(() => {});

  return { alreadyRecording: false, recording };
}

export async function stopRecording(cameraId) {
  const state = activeRecordings.get(cameraId);
  if (!state) {
    return null;
  }
  if (state.stopping) {
    return prisma.recording.findUnique({ where: { id: state.recordingId } });
  }

  state.stopping = true;
  if (state.autoStopTimer) clearTimeout(state.autoStopTimer);
  if (state.unsubscribe) state.unsubscribe();

  if (!state.ffmpegProc.stdin.destroyed) {
    state.ffmpegProc.stdin.end();
  }

  const exitCode = await state.exitPromise;
  activeRecordings.delete(cameraId);

  const endedAt = new Date();
  const durationSec = Math.max(
    1,
    Math.round((endedAt.getTime() - state.startedAt.getTime()) / 1000)
  );

  let updated;
  try {
    const hasFile = fs.existsSync(state.tempVideoPath) && state.frameCount > 0;
    if (!hasFile || exitCode !== 0) {
      throw new Error(`Recording produced no frames or ffmpeg exited with ${exitCode}`);
    }

    const videoKey = `recordings/${state.camera.deviceId}/${state.recordingId}.mp4`;
    const savedVideo = await saveFile({
      key: videoKey,
      filePath: state.tempVideoPath,
      contentType: 'video/mp4',
    });

    let thumbKey = null;
    if (fs.existsSync(state.tempThumbPath)) {
      const desiredThumbKey = `thumbnails/${state.camera.deviceId}/${state.recordingId}.jpg`;
      const savedThumb = await saveFile({
        key: desiredThumbKey,
        filePath: state.tempThumbPath,
        contentType: 'image/jpeg',
      });
      thumbKey = savedThumb.storageKey;
    }

    updated = await prisma.recording.update({
      where: { id: state.recordingId },
      data: {
        status: 'COMPLETED',
        endedAt,
        durationSec,
        sizeBytes: savedVideo.sizeBytes,
        storageDriver: savedVideo.storageDriver,
        storageKey: savedVideo.storageKey,
        thumbnailKey: thumbKey,
      },
    });

    await prisma.cameraEvent.create({
      data: {
        cameraId,
        type: 'recording.completed',
        payloadJson: JSON.stringify({
          recordingId: updated.id,
          durationSec,
          sizeBytes: updated.sizeBytes,
          storageDriver: updated.storageDriver,
        }),
      },
    });

    broadcast('recording:completed', updated);
    dispatchEvent('recording.completed', {
      recordingId: updated.id,
      cameraId,
      deviceId: state.camera.deviceId,
      durationSec,
      sizeBytes: updated.sizeBytes,
      storageDriver: updated.storageDriver,
    }).catch(() => {});
  } catch (err) {
    updated = await prisma.recording.update({
      where: { id: state.recordingId },
      data: {
        status: 'FAILED',
        endedAt,
        durationSec,
      },
    });
    console.error(`[Recorder] Finalize failed for ${state.recordingId}:`, err.message);
    broadcast('recording:failed', updated);
  } finally {
    await fsp.rm(state.tempVideoPath, { force: true }).catch(() => {});
    await fsp.rm(state.tempThumbPath, { force: true }).catch(() => {});
  }

  return updated;
}

export async function stopAllRecordings() {
  const ids = Array.from(activeRecordings.keys());
  await Promise.all(ids.map((id) => stopRecording(id).catch(() => {})));
}
