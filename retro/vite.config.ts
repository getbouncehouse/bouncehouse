/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';

/**
 * The built page may reach only its own origin, so a game file cannot leave
 * the device: docs/specs/retro.md -> "Games and saves". Not in dev, where
 * Vite's own client needs a websocket.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const contentSecurityPolicy = (): Plugin => ({
  name: 'retro-csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
});

export default defineConfig({
  plugins: [contentSecurityPolicy()],
  clearScreen: false,
  // Fetched by `pnpm cores`, served at /<core>/<version>/.
  publicDir: 'cores',
  server: { port: 5174, strictPort: true },
  preview: { port: 5174, strictPort: true },
  build: { target: ['es2022', 'safari17'] },
  test: { environment: 'node' },
});
