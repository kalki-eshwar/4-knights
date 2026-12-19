import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `tauri ios dev` and `tauri android dev` on a real phone set this to the
// computer's network address, which the phone loads the interface from.
const devHost = process.env.TAURI_DEV_HOST;

// In the desktop app the interface talks to Rust through Tauri. In a plain
// browser (development only) it talks to `sq serve` through this proxy.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: devHost || false,
    hmr: devHost ? { protocol: 'ws', host: devHost, port: 5174 } : undefined,
    proxy: { '/api': 'http://127.0.0.1:8164' },
  },
  build: { target: 'safari15', outDir: 'dist' },
});
