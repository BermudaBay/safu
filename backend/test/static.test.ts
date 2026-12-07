import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { serveStatic } from '../src/static.ts';

const root = mkdtempSync(join(tmpdir(), 'safu-web-'));
mkdirSync(join(root, 'assets'));
writeFileSync(join(root, 'index.html'), '<!doctype html>');
writeFileSync(join(root, 'assets', 'app-1.js'), 'x');
writeFileSync(join(root, '.env'), 'SECRET=1');
writeFileSync(join(root, 'notes.md'), 'x');
const server = createServer(async (req, res) => {
  if (!(await serveStatic(root, req, res, new URL(req.url ?? '/', 'http://x').pathname))) {
    res.writeHead(405);
    res.end();
  }
});
let port = 0;
before(() => new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => { port = (server.address() as { port: number }).port; ok(); })));
after(() => server.close());

const get = (path: string, method = 'GET') =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((ok, ko) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c)).on('end', () => ok({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', ko).end();
  });

test('serves index and hashed assets with the security headers', async () => {
  const index = await get('/');
  assert.equal(index.status, 200);
  assert.equal(index.body, '<!doctype html>');
  assert.match(String(index.headers['content-type']), /^text\/html/);
  assert.match(String(index.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal(index.headers['x-content-type-options'], 'nosniff');
  assert.equal(index.headers['referrer-policy'], 'no-referrer');
  assert.equal(index.headers['cache-control'], 'no-cache');
  const asset = await get('/assets/app-1.js');
  assert.equal(asset.status, 200);
  assert.match(String(asset.headers['cache-control']), /immutable/);
  const head = await get('/index.html', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('app paths get the app (index.html, no-cache); HEAD too', async () => {
  for (const path of ['/safe/0x52908400098527886E0F7030069857D2E4169EE7/assets', '/address-book', '/settings/key', '/settings/app', '/safe/0x52908400098527886E0F7030069857D2E4169EE7/address-book', '/safe/0x52908400098527886E0F7030069857D2E4169EE7/settings/app']) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.body, '<!doctype html>', path);
    assert.match(String(r.headers['content-type']), /^text\/html/, path);
    assert.equal(r.headers['cache-control'], 'no-cache', path);
    assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/, path);
  }
  const head = await get('/keys', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('refuses traversal, dotfiles, unknown types and missing files', async () => {
  for (const path of ['/../etc/passwd', '/%2e%2e/etc/passwd', '/assets/..%2f..%2fetc%2fpasswd', '/.env', '/%2eenv', '/notes.md', '/missing.js', '/%E0%A4%A', '/etc/passwd', '/safe/0x123/assets', '/wp-admin']) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.body, 'not found', path);
  }
  assert.equal((await get('/', 'POST')).status, 405);
});
