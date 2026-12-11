import { copyFile, mkdir } from 'node:fs/promises';

// Serve the dependency's standalone ES module locally, including in Electron.
const source = new URL('../node_modules/i18next/', import.meta.url);
const target = new URL('../examples/web/vendor/', import.meta.url);
await mkdir(target, { recursive: true });
await copyFile(new URL('dist/esm/i18next.js', source), new URL('i18next.js', target));
await copyFile(new URL('LICENSE', source), new URL('i18next.LICENSE', target));
