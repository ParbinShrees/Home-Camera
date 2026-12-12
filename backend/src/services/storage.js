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

function isS3Configured() {
  return Boolean(
    config.storageDriver === 's3' &&
      config.aws.bucket &&
      config.aws.accessKeyId &&
      config.aws.secretAccessKey
  );
}

let s3Client = null;
function getS3Client() {
  if (!isS3Configured()) return null;
  if (!s3Client) {
    const clientConfig = {
      region: config.aws.region,
      credentials: {
        accessKeyId: config.aws.accessKeyId,
        secretAccessKey: config.aws.secretAccessKey,
      },
    };
    if (config.aws.endpoint) {
      clientConfig.endpoint = config.aws.endpoint;
      clientConfig.forcePathStyle = true;
    }
    s3Client = new S3Client(clientConfig);
  }
  return s3Client;
}

export function getActiveStorageDriver() {
  return isS3Configured() ? 's3' : 'local';
}

export function getStorageStatus() {
  return {
    driver: getActiveStorageDriver(),
    configuredDriver: config.storageDriver,
    s3Configured: isS3Configured(),
    bucket: config.aws.bucket || null,
    region: config.aws.region,
    endpoint: config.aws.endpoint || null,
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
  const driver = getActiveStorageDriver();

  if (driver === 's3') {
    const client = getS3Client();
    const body = buffer ?? (await fsp.readFile(filePath));
    await client.send(
      new PutObjectCommand({
        Bucket: config.aws.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
    return { storageDriver: 's3', storageKey: key, sizeBytes: body.length };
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
  if (storageDriver === 's3') {
    const client = getS3Client();
    if (!client) {
      throw new Error('Object stored on S3 but S3 credentials are not configured');
    }
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: config.aws.bucket,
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
  if (storageDriver === 's3') {
    const client = getS3Client();
    if (!client) return;
    await client.send(
      new DeleteObjectCommand({
        Bucket: config.aws.bucket,
        Key: key,
      })
    );
    return;
  }
  const filePath = resolveLocalPath(key);
  await fsp.rm(filePath, { force: true });
}
