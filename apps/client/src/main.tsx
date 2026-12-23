import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { onWebsite } from './api';
import { applyNativeSafeArea } from './safeArea';
import { applyBeforeStart } from './shell/cloud/account';
import '@fontsource-variable/host-grotesk';
import './styles.css';

applyNativeSafeArea();

async function start() {
  // The screens read what is stored when they are loaded, so what came from
  // other devices is put in place first. A problem with it, or a storage that
  // does not answer, must not keep the app from starting.
  const patience = new Promise<void>((resolve) => setTimeout(resolve, 3000));
  await Promise.race([applyBeforeStart().catch((e: unknown) => console.warn('Changes from the cloud were not put in place:', e)), patience]);
  const [{ default: App }] = await Promise.all([import('./App'), import('./data/builtinBooks')]);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// The website asks who it is first (src/web/); it is not part of the app.
if (onWebsite) void import('./web/start').then((w) => w.startWebsite());
else void start();
