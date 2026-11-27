import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'docs/try',
    emptyOutDir: true,
    rollupOptions: { input: resolve('replay.html') },
  },
});
