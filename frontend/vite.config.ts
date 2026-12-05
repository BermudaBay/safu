import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Clean paths (/safe/0x…) need absolute asset URLs and a server that answers app paths with index.html.
// `vite build --mode hash` keeps the relative, hash-routed build for static hosts without that fallback.
export default defineConfig(({ mode }) => ({
  base: mode === 'hash' ? './' : '/',
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': 'http://localhost:8787' } },
}));
