import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config.js';

export function resolveObjectStorageConfig(cfg = config) {
  const r2Endpoint =
    (cfg.r2?.endpoint || '').replace(/\/+$/, '') ||
    (cfg.r2?.accountId ? `https://${cfg.r2.accountId}.r2.cloudflarestorage.com` : '');
  const r2Configured = Boolean(
    cfg.r2?.bucket && cfg.r2?.accessKeyId && cfg.r2?.secretAccessKey && r2Endpoint
  );
  const s3Configured = Boolean(
    cfg.aws?.bucket && cfg.aws?.accessKeyId && cfg.aws?.secretAccessKey
  );

  if (cfg.storageDriver === 'r2' || (cfg.storageDriver === 'local' && r2Configured && process.env.AUTO_ENABLE_R2 === 'true')) {
    if (r2Configured) {
      return {
        provider: 'r2',
        label: 'Cloudflare R2',
        bucket: cfg.r2.bucket,
        region: 'auto',
        endpoint: r2Endpoint,
        accessKeyId: cfg.r2.accessKeyId,
        secretAccessKey: cfg.r2.secretAccessKey,
        publicUrl: (cfg.r2.publicUrl || '').replace(/\/+$/, ''),
        forcePathStyle: true,
        r2Configured,
        s3Configured,
      };
    }
  }

  if (cfg.storageDriver === 's3' && s3Configured) {
    return {
      provider: 's3',
      label: 'AWS S3',
      bucket: cfg.aws.bucket,
      region: cfg.aws.region || 'us-east-1',
      endpoint: cfg.aws.endpoint || '',
      accessKeyId: cfg.aws.accessKeyId,
      secretAccessKey: cfg.aws.secretAccessKey,
      publicUrl: '',
      forcePathStyle: Boolean(cfg.aws.endpoint),
      r2Configured,
      s3Configured,
    };
  }

  return {
    provider: 'local',
    label: 'Local',
    bucket: null,
    region: cfg.aws?.region || 'us-east-1',
    endpoint: null,
    accessKeyId: '',
    secretAccessKey: '',
    publicUrl: '',
    forcePathStyle: false,
    r2Configured,
    s3Configured,
  };
}

let cachedClient = null;
let cachedSignature = '';

function getObjectClient(resolved = resolveObjectStorageConfig()) {
  if (resolved.provider === 'local') return null;
  const sig = `${resolved.provider}|${resolved.endpoint}|${resolved.region}|${resolved.bucket}|${resolved.accessKeyId}`;
  if (!cachedClient || cachedSignature !== sig) {
    const clientConfig = {
      region: resolved.region,
      credentials: {
        accessKeyId: resolved.accessKeyId,
        secretAccessKey: resolved.secretAccessKey,
      },
      // Required for Cloudflare R2 compatibility with AWS SDK v3 >= 3.729
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    };
    if (resolved.endpoint) {
      clientConfig.endpoint = resolved.endpoint;
      clientConfig.forcePathStyle = resolved.forcePathStyle;
    }
    cachedClient = new S3Client(clientConfig);
    cachedSignature = sig;
  }
  return cachedClient;
}

export function getActiveStorageDriver() {
  return resolveObjectStorageConfig().provider;
}

export function getStorageStatus() {
  const resolved = resolveObjectStorageConfig();
  return {
    driver: resolved.provider,
    provider: resolved.provider,
    label: resolved.label,
    configuredDriver: config.storageDriver,
    s3Configured: resolved.s3Configured,
    r2Configured: resolved.r2Configured,
    bucket: resolved.bucket,
    region: resolved.region,
    endpoint: resolved.endpoint || null,
  };
}

export async function ensureStorageDirs() {
  await fsp.mkdir(config.localStorageDir, { recursive: true });
  await fsp.mkdir(config.tempDir, { recursive: true });
}

export function resolveLocalPath(key) {
  const safeKey = key.replace(/^[/\\]+/, '');
  const fullPath = path.resolve(config.localStorageDir, safeKey);
  if (!fullPath.startsWith(config.localStorageDir)) {
    throw new Error('Invalid storage key path');
  }
  return fullPath;
}

export async function saveFile({ key, filePath, buffer, contentType }) {
  await ensureStorageDirs();
  const resolved = resolveObjectStorageConfig();

  if (resolved.provider === 'r2' || resolved.provider === 's3') {
    const client = getObjectClient(resolved);
    const body = buffer ?? (await fsp.readFile(filePath));
    await client.send(
      new PutObjectCommand({
        Bucket: resolved.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
    return { storageDriver: resolved.provider, storageKey: key, sizeBytes: body.length };
  }

  const destPath = resolveLocalPath(key);
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  if (buffer) {
    await fsp.writeFile(destPath, buffer);
  } else if (filePath && path.resolve(filePath) !== destPath) {
    await fsp.copyFile(filePath, destPath);
  }
  const stat = await fsp.stat(destPath);
  return { storageDriver: 'local', storageKey: key, sizeBytes: stat.size };
}

export async function getStreamOrSignedUrl({ key, storageDriver }) {
  if (storageDriver === 'r2' || storageDriver === 's3') {
    const resolved = resolveObjectStorageConfig();
    if (storageDriver === 'r2' && resolved.publicUrl) {
      return { mode: 'redirect', url: `${resolved.publicUrl}/${key}` };
    }
    const client = getObjectClient(resolved);
    if (!client) {
      throw new Error(`Object stored on ${storageDriver.toUpperCase()} but credentials are not configured`);
    }
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: resolved.bucket,
        Key: key,
      }),
      { expiresIn: 3600 }
    );
    return { mode: 'redirect', url };
  }

  const filePath = resolveLocalPath(key);
  const stat = await fsp.stat(filePath);
  return { mode: 'local', filePath, size: stat.size };
}

export async function streamLocalFileWithRange(req, res, filePath, contentType, downloadName = null) {
  const stat = await fsp.stat(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  if (downloadName) {
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
  }

  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
    if (start >= fileSize || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
  });
  fs.createReadStream(filePath).pipe(res);
}

export async function deleteFile({ key, storageDriver }) {
  if (!key) return;
  if (storageDriver === 'r2' || storageDriver === 's3') {
    const resolved = resolveObjectStorageConfig();
    const client = getObjectClient(resolved);
    if (!client) return;
    await client.send(
      new DeleteObjectCommand({
        Bucket: resolved.bucket,
        Key: key,
      })
    );
    return;
  }
  const filePath = resolveLocalPath(key);
  await fsp.rm(filePath, { force: true });
}
