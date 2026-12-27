import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig(({ command, mode }) => ({
  // Keep `bun run dev` proxying /api and /ws to :3001 and `bun run build` outputting to dist/.
  // Enable @cloudflare/vite-plugin for `cf build` / `cf deploy` (mode = "production").
  plugins: command === 'build' && mode !== 'local-client' ? [cloudflare()] : [],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:3001',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:3001',
      },
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier2d-compat'],
  },
}));
