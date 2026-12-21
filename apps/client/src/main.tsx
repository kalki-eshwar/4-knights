import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyNativeSafeArea } from './safeArea';
import '@fontsource-variable/host-grotesk';
import './styles.css';
import './data/builtinBooks';

applyNativeSafeArea();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
