import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import './styles.css';
import { App } from './App';
import { installTapFix } from './lib/tapfix';

// iOS Safari only shows :active (pressed) styles when the page listens for touches.
document.addEventListener('touchstart', () => {}, { passive: true });
// gloved taps that the browser would not turn into a click (see tapfix.ts)
installTapFix();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// An iPad can keep the app open for days. When a new version is published, reload into it:
// compare this page's script with the live one whenever the app comes back to the screen and every 10 minutes.
const myScript = (document.querySelector('script[type="module"][src]') as HTMLScriptElement | null)?.getAttribute('src');
async function checkForUpdate() {
  if (!myScript || document.visibilityState !== 'visible') return;
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const live = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1] ?? /<script[^>]+src="([^"]+)"[^>]+type="module"/.exec(html)?.[1];
    if (live && live !== myScript) location.reload();
  } catch {
    /* offline: try again later */
  }
}
document.addEventListener('visibilitychange', () => void checkForUpdate());
window.addEventListener('focus', () => void checkForUpdate());
setInterval(() => void checkForUpdate(), 10 * 60 * 1000);
(window as unknown as { hmCheckForUpdate: () => Promise<void> }).hmCheckForUpdate = checkForUpdate;
