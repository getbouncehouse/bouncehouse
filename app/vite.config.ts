/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    target: ['es2022', 'safari17'],
    rollupOptions: {
      input: { toolbar: page('index.html'), screens: page('screens.html'), padtest: page('padtest.html'), storagetest: page('storagetest.html'), blocked: page('blocked.html'), cover: page('cover.html'), warning: page('warning.html') },
    },
  },
  test: { environment: 'node' },
});
