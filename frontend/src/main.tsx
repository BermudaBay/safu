import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './index.css';
import { webPlatform } from './platform.ts';

function rpcUrls(): Record<string, string> {
  try {
    return JSON.parse(import.meta.env.VITE_RPC_URLS || '{}');
  } catch {
    return {};
  }
}

/** The extension's store page for this desktop browser, else the fallback (releases page); none when unset. */
function extensionUrl(): string | undefined {
  const env = import.meta.env;
  const ua = navigator.userAgent;
  const url = /Mobi|Android/.test(ua) ? undefined
    : /Firefox\//.test(ua) ? env.VITE_EXTENSION_URL_FIREFOX || env.VITE_EXTENSION_URL_FALLBACK
    : /Edg\//.test(ua) ? env.VITE_EXTENSION_URL_EDGE || env.VITE_EXTENSION_URL_CHROME || env.VITE_EXTENSION_URL_FALLBACK
    : /Chrome\//.test(ua) ? env.VITE_EXTENSION_URL_CHROME || env.VITE_EXTENSION_URL_FALLBACK
    : undefined;
  try {
    return url && new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

const routing = import.meta.env.MODE === 'hash' ? 'hash' : 'path';
// Links from the hash-routed app (/#/safe/0x…) open at their clean path.
if (routing === 'path' && location.hash.startsWith('#/')) {
  try {
    // Same-origin paths only: '#//host' or '#/\\host' would name another origin (replaceState throws, the app never renders).
    const to = new URL(location.hash.slice(1), location.origin);
    if (to.origin === location.origin) history.replaceState(null, '', to.pathname + to.search + to.hash);
  } catch {
    // not a path of this app: stay put
  }
}

createRoot(document.getElementById('root')!).render(<App platform={webPlatform({ backendUrl: '', rpcUrls: rpcUrls() }, extensionUrl())} routing={routing} />);
