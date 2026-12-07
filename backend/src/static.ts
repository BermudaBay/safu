import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

export const WEB_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-src https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** The web app's own routes (frontend/src/shells/parts.tsx parseRoute), answered with index.html. */
const APP_ROUTE = /^\/(?:create|keys|settings(?:\/(?:key|app))?|address-book|safe\/0x[0-9a-fA-F]{40}(?:\/[\w-]+){0,3})\/?$/;

/** Serves the built web app from the absolute `root`: GET/HEAD of known file types, no dotfiles, nothing outside `root`. */
export async function serveStatic(root: string, req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let rel = '';
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    // malformed escape: 404
  }
  if (rel === '/') rel = '/index.html';
  const file = normalize(join(root, rel));
  const type = TYPES[extname(file)];
  let body: Buffer | undefined;
  if (type && file.startsWith(root + sep) && !rel.split('/').some((s) => s.startsWith('.'))) {
    try {
      if ((await stat(file)).isFile()) body = await readFile(file);
    } catch {
      // missing: 404
    }
  }
  // An app route (/safe/0x…/assets, /address-book): the app itself, which routes on the path. Only the app's routes.
  let fallback = false;
  if (!body && APP_ROUTE.test(rel)) {
    try {
      body = await readFile(join(root, 'index.html'));
      fallback = true;
    } catch {
      // no index: 404
    }
  }
  if (!body) {
    res.writeHead(404, { ...WEB_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return true;
  }
  const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { ...WEB_HEADERS, 'content-type': fallback ? TYPES['.html'] : type, 'content-length': body.length, 'cache-control': cache });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
