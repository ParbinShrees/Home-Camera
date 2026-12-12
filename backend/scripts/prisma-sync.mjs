import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(backendRoot, '.env') });

const usePostgres =
  Boolean(process.env.DATABASE_URL?.startsWith('postgres')) ||
  process.env.PRISMA_PROVIDER === 'postgresql' ||
  process.env.RENDER === 'true';

const schemaPath = usePostgres ? 'prisma/schema.postgres.prisma' : 'prisma/schema.prisma';
const mode = process.argv.includes('--push') ? 'push' : 'generate';

function runPrisma(args) {
  console.log(`[prisma-sync] Running: npx prisma ${args.join(' ')}`);
  const result = spawnSync('npx', ['prisma', ...args], {
    cwd: backendRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (mode === 'generate') {
  runPrisma(['generate', `--schema=${schemaPath}`]);
} else {
  runPrisma(['db', 'push', `--schema=${schemaPath}`, '--skip-generate']);
}
