import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // The page's policy allows no data: images.
  build: { outDir: 'dist/client', assetsInlineLimit: 0 },
});
