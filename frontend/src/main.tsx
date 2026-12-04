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

createRoot(document.getElementById('root')!).render(<App platform={webPlatform({ backendUrl: '', rpcUrls: rpcUrls() }, extensionUrl())} />);
