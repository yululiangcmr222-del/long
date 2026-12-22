import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: '/',
  plugins: [tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules[\/](react|react-dom|scheduler)[\/]/.test(id)) return 'react';
          if (id.includes('@assistant-ui') || id.includes('assistant-stream') || id.includes('assistant-cloud')) return 'assistant-ui';
          if (id.includes('@lobehub')) return 'icons';
          if (/remark|micromark|mdast|hast|unified|vfile|markdown/.test(id)) return 'markdown';
          if (id.includes('@base-ui') || id.includes('cmdk') || id.includes('@radix-ui')) return 'ui';
          return 'vendor';
        },
      },
    },
  },
});
