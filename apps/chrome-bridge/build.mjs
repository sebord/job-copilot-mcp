import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, 'dist');

await mkdir(outDir, { recursive: true });

await esbuild.build({
  entryPoints: {
    background: resolve(here, 'src/background/service-worker.ts'),
    content: resolve(here, 'src/content/content-script.ts'),
    'net-tap': resolve(here, 'src/content/net-tap.ts'),
    popup: resolve(here, 'src/popup/popup.ts'),
    'adapters-registry': resolve(here, 'src/adapters/registry.ts'),
  },
  outdir: outDir,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome114'],
  sourcemap: true,
  logLevel: 'info',
});

await cp(resolve(here, 'public/manifest.json'), resolve(outDir, 'manifest.json'));
await cp(resolve(here, 'public/popup.html'), resolve(outDir, 'popup.html'));
