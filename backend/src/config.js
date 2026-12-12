import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(backendRoot, '.env') });

const localStorageDir = path.resolve(
  backendRoot,
  process.env.LOCAL_STORAGE_DIR || './storage'
);

export const config = {
  port: Number(process.env.PORT || 4000),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(
    /\/+$/,
    ''
  ),
  isProduction: process.env.NODE_ENV === 'production' || process.env.RENDER === 'true',
  databaseUrl: process.env.DATABASE_URL || 'file:./dev.db',
  storageDriver: (process.env.STORAGE_DRIVER || 'local').toLowerCase(),
  localStorageDir,
  tempDir: path.join(localStorageDir, '_tmp'),
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    bucket: process.env.AWS_S3_BUCKET || '',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
    endpoint: process.env.AWS_S3_ENDPOINT || '',
  },
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || '',
    bucket: process.env.R2_BUCKET || '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    endpoint:
      (process.env.R2_ENDPOINT || '').replace(/\/+$/, '') ||
      (process.env.R2_ACCOUNT_ID
        ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
        : ''),
    publicUrl: (process.env.R2_PUBLIC_URL || '').replace(/\/+$/, ''),
  },
  supabase: {
    url: (process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    bucket: process.env.SUPABASE_STORAGE_BUCKET || 'esp32-cam-media',
    isPublic: (process.env.SUPABASE_STORAGE_PUBLIC || 'false').toLowerCase() === 'true',
  },
  cloudinary: {
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY || '').trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
    folder: (process.env.CLOUDINARY_FOLDER || 'esp32-cam').replace(/^\/+|\/+$/g, ''),
  },
  dvrBufferSeconds: Math.max(10, Number(process.env.DVR_BUFFER_SECONDS || 60)),
  maxRecordingSeconds: Math.max(10, Number(process.env.MAX_RECORDING_SECONDS || 1800)),
  autoRecordOnMotion: (process.env.AUTO_RECORD_ON_MOTION || 'true').toLowerCase() === 'true',
  motionRecordDurationSec: Math.max(5, Number(process.env.MOTION_RECORD_DURATION_SEC || 15)),
  inboundWebhookSecret: process.env.INBOUND_WEBHOOK_SECRET || 'dev-inbound-secret',
  deviceApiKey: process.env.DEVICE_API_KEY || 'dev-esp32-secret-key',
};
