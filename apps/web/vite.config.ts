import { defineConfig } from 'vite';

export default defineConfig({
  base: '/v2/',
  build: { outDir: '../../examples/web/v2', emptyOutDir: true },
});
