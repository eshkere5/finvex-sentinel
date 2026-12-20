import { build } from 'esbuild';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cacheRoot = path.join('node_modules', '.cache');
await mkdir(cacheRoot, { recursive: true });
const dir = await mkdtemp(path.join(cacheRoot, 'finvex-ui-test-'));
const outfile = path.join(dir, 'ui-smoke.mjs');

try {
  await build({
    entryPoints: ['scripts/ui-smoke.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    logLevel: 'silent',
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(dir, { recursive: true, force: true });
}
