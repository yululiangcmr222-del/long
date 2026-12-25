import { copyFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = dirname(fileURLToPath(import.meta.url));
const run = async (entry, outfile, external = []) => build({
  absWorkingDir: root,
  entryPoints: [entry], outfile: join(root, outfile), bundle: true, platform: 'node', format: 'esm', external,
  banner: { js: 'import { createRequire as __longCreateRequire } from "node:module"; const require = __longCreateRequire(import.meta.url);' },
});
await mkdir(join(root, 'dist'), { recursive: true });
await run('main.mjs', 'dist/main.mjs', ['electron']);
await run(fileURLToPath(new URL('../server/src/main.ts', import.meta.url)), 'dist/daemon.mjs');
await run(fileURLToPath(import.meta.resolve('@long/host/history-index-worker')), 'dist/history-index-worker.mjs');
await copyFile(join(root, 'locale-preload.cjs'), join(root, 'dist/locale-preload.cjs'));
await run(fileURLToPath(import.meta.resolve('@long/host')), 'dist/host-check.mjs');
await import('./dist/host-check.mjs');
await (await import('node:fs/promises')).rm(join(root, 'dist/host-check.mjs'), { force: true });
