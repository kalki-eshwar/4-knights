import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// `tauri ios dev` and `tauri android dev` on a real phone set this to the
// computer's network address, which the phone loads the interface from.
const devHost = process.env.TAURI_DEV_HOST;

/** The installed apps have no use for the website's core and engine: about 2 MB. */
const NOTHING = '\0no-website';
const withoutWebsite: Plugin = {
  name: 'without-website',
  apply: 'build',
  enforce: 'pre',
  resolveId: (source) => (source.endsWith('/web/start') ? NOTHING : null),
  load: (id) => (id === NOTHING ? 'export const startWebsite = () => {};' : null),
};

// In the desktop app the interface talks to Rust through Tauri. In a plain
// browser (development only) it talks to `sq serve` through this proxy. With
// `--mode web` it is built as the website, which has the core inside it
// (src/web/) and asks people to sign in.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'web' ? [] : [withoutWebsite])],
  clearScreen: false,
  define: { __WEB_APP__: JSON.stringify(mode === 'web') },
  worker: { format: 'es' },
  server: {
    port: 5173,
    strictPort: true,
    host: devHost || false,
    hmr: devHost ? { protocol: 'ws', host: devHost, port: 5174 } : undefined,
    proxy: { '/api': 'http://127.0.0.1:8164' },
  },
  build: { target: 'safari15', outDir: 'dist' },
}));
