import crypto from 'node:crypto';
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

export function signCloudinaryParams(params, apiSecret) {
  const serialized = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
}

export function parseCloudinaryKey(storageKey) {
  const parts = String(storageKey || '').split('|');
  if (parts.length >= 3) {
    return {
      resourceType: parts[0],
      publicId: parts[1],
      secureUrl: parts.slice(2).join('|'),
    };
  }
  return { resourceType: 'auto', publicId: '', secureUrl: storageKey };
}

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
  const supabaseConfigured = Boolean(
    cfg.supabase?.url && cfg.supabase?.serviceRoleKey && cfg.supabase?.bucket
  );
  const cloudinaryConfigured = Boolean(
    cfg.cloudinary?.cloudName && cfg.cloudinary?.apiKey && cfg.cloudinary?.apiSecret
  );

  const flags = {
    r2Configured,
    s3Configured,
    supabaseConfigured,
    cloudinaryConfigured,
  };

  if (cfg.storageDriver === 'cloudinary' && cloudinaryConfigured) {
    return {
      provider: 'cloudinary',
      label: 'Cloudinary',
      bucket: cfg.cloudinary.folder || 'esp32-cam',
      region: 'global-cdn',
      endpoint: `https://api.cloudinary.com/v1_1/${cfg.cloudinary.cloudName}`,
      cloudName: cfg.cloudinary.cloudName,
      apiKey: cfg.cloudinary.apiKey,
      apiSecret: cfg.cloudinary.apiSecret,
      folder: cfg.cloudinary.folder || 'esp32-cam',
      ...flags,
    };
  }

  if (cfg.storageDriver === 'supabase' && supabaseConfigured) {
    return {
      provider: 'supabase',
      label: 'Supabase Storage',
      bucket: cfg.supabase.bucket,
      region: 'supabase',
      endpoint: `${cfg.supabase.url}/storage/v1`,
      url: cfg.supabase.url,
      serviceRoleKey: cfg.supabase.serviceRoleKey,
      isPublic: Boolean(cfg.supabase.isPublic),
      ...flags,
    };
  }

  if (cfg.storageDriver === 'r2' && r2Configured) {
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
      ...flags,
    };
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
      ...flags,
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
    ...flags,
  };
}

let cachedClient = null;
let cachedSignature = '';

function getObjectClient(resolved = resolveObjectStorageConfig()) {
  if (resolved.provider !== 'r2' && resolved.provider !== 's3') return null;
  const sig = `${resolved.provider}|${resolved.endpoint}|${resolved.region}|${resolved.bucket}|${resolved.accessKeyId}`;
  if (!cachedClient || cachedSignature !== sig) {
    const clientConfig = {
      region: resolved.region,
      credentials: {
        accessKeyId: resolved.accessKeyId,
        secretAccessKey: resolved.secretAccessKey,
      },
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
    supabaseConfigured: resolved.supabaseConfigured,
    cloudinaryConfigured: resolved.cloudinaryConfigured,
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

function encodeStoragePath(key) {
  return String(key)
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function uploadToSupabase(resolved, key, body, contentType) {
  const encodedPath = encodeStoragePath(key);
  const res = await fetch(`${resolved.url}/storage/v1/object/${resolved.bucket}/${encodedPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resolved.serviceRoleKey}`,
      apikey: resolved.serviceRoleKey,
      'Content-Type': contentType,
      'x-upsert': 'true',
    },
    body,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  return { storageDriver: 'supabase', storageKey: key, sizeBytes: body.length };
}

async function getSupabaseUrl(resolved, key) {
  const encodedPath = encodeStoragePath(key);
  if (resolved.isPublic) {
    return `${resolved.url}/storage/v1/object/public/${resolved.bucket}/${encodedPath}`;
  }
  const res = await fetch(
    `${resolved.url}/storage/v1/object/sign/${resolved.bucket}/${encodedPath}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resolved.serviceRoleKey}`,
        apikey: resolved.serviceRoleKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn: 3600 }),
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase Storage sign failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  const signedPath = data.signedURL || data.signedUrl;
  if (!signedPath) throw new Error('Supabase Storage did not return signedURL');
  return signedPath.startsWith('http')
    ? signedPath
    : `${resolved.url}/storage/v1${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;
}

async function deleteFromSupabase(resolved, key) {
  const encodedPath = encodeStoragePath(key);
  await fetch(`${resolved.url}/storage/v1/object/${resolved.bucket}/${encodedPath}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${resolved.serviceRoleKey}`,
      apikey: resolved.serviceRoleKey,
    },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}

async function uploadToCloudinary(resolved, key, body, contentType) {
  const resourceType = contentType.startsWith('video/') ? 'video' : 'image';
  const timestamp = Math.floor(Date.now() / 1000);
  const cleanPublicId = key.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9/_-]/g, '_');
  const paramsToSign = {
    folder: resolved.folder,
    public_id: cleanPublicId,
    timestamp,
  };
  const signature = signCloudinaryParams(paramsToSign, resolved.apiSecret);

  const form = new FormData();
  const filename = path.basename(key);
  form.append('file', new Blob([body], { type: contentType }), filename);
  form.append('api_key', resolved.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', resolved.folder);
  form.append('public_id', cleanPublicId);
  form.append('signature', signature);

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${resolved.cloudName}/${resourceType}/upload`,
    {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(90_000),
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Cloudinary upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  const storageKey = `${resourceType}|${data.public_id}|${data.secure_url}`;
  return {
    storageDriver: 'cloudinary',
    storageKey,
    sizeBytes: Number(data.bytes || body.length),
  };
}

async function deleteFromCloudinary(resolved, storageKey) {
  const { resourceType, publicId } = parseCloudinaryKey(storageKey);
  if (!publicId || resourceType === 'auto') return;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams({ public_id: publicId, timestamp }, resolved.apiSecret);
  const form = new FormData();
  form.append('public_id', publicId);
  form.append('api_key', resolved.apiKey);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);
  await fetch(`https://api.cloudinary.com/v1_1/${resolved.cloudName}/${resourceType}/destroy`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
}

export async function saveFile({ key, filePath, buffer, contentType }) {
  await ensureStorageDirs();
  const resolved = resolveObjectStorageConfig();

  if (resolved.provider === 'cloudinary') {
    const body = buffer ?? (await fsp.readFile(filePath));
    return uploadToCloudinary(resolved, key, body, contentType);
  }

  if (resolved.provider === 'supabase') {
    const body = buffer ?? (await fsp.readFile(filePath));
    return uploadToSupabase(resolved, key, body, contentType);
  }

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
  if (storageDriver === 'cloudinary') {
    const { secureUrl } = parseCloudinaryKey(key);
    return { mode: 'redirect', url: secureUrl };
  }

  if (storageDriver === 'supabase') {
    const resolved = resolveObjectStorageConfig({ ...config, storageDriver: 'supabase' });
    if (resolved.provider !== 'supabase') {
      throw new Error('Object stored on Supabase Storage but Supabase credentials are not configured');
    }
    const url = await getSupabaseUrl(resolved, key);
    return { mode: 'redirect', url };
  }

  if (storageDriver === 'r2' || storageDriver === 's3') {
    const resolved = resolveObjectStorageConfig({ ...config, storageDriver });
    if (storageDriver === 'r2' && resolved.publicUrl) {
      return { mode: 'redirect', url: `${resolved.publicUrl}/${key}` };
    }
    const client = getObjectClient(resolved);
    if (!client) {
      throw new Error(
        `Object stored on ${storageDriver.toUpperCase()} but credentials are not configured`
      );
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
  if (storageDriver === 'cloudinary') {
    const resolved = resolveObjectStorageConfig({ ...config, storageDriver: 'cloudinary' });
    if (resolved.provider === 'cloudinary') {
      await deleteFromCloudinary(resolved, key);
    }
    return;
  }
  if (storageDriver === 'supabase') {
    const resolved = resolveObjectStorageConfig({ ...config, storageDriver: 'supabase' });
    if (resolved.provider === 'supabase') {
      await deleteFromSupabase(resolved, key);
    }
    return;
  }
  if (storageDriver === 'r2' || storageDriver === 's3') {
    const resolved = resolveObjectStorageConfig({ ...config, storageDriver });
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
