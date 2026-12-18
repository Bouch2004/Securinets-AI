import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the API runs separately (`npm run api`, port 8787) and Vite forwards /api to it,
// so the browser sees one origin, exactly like production behind Caddy.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
  preview: {
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
  build: { chunkSizeWarningLimit: 1400 }, // three.js (the ember swarm) is most of the bundle
});
