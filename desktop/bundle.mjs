import { copyFile } from 'node:fs/promises';
import { build } from 'esbuild';
const options = { bundle: true, platform: 'node', format: 'esm', banner: { js: 'import { createRequire as __longCreateRequire } from "node:module"; const require = __longCreateRequire(import.meta.url);' } };
await build({ ...options, entryPoints: ['main.mjs'], external: ['electron'], outfile: 'dist/main.mjs' });
await build({ ...options, entryPoints: ['../examples/history-index-worker.ts'], outfile: 'dist/history-index-worker.mjs' });
await copyFile('locale-preload.cjs', 'dist/locale-preload.cjs');
// Exercise host dependencies in the same bundle format; Electron itself requires its own runtime.
await build({ ...options, entryPoints: ['../examples/chat-server.ts'], outfile: 'dist/host-check.mjs' });
await import('./dist/host-check.mjs');
