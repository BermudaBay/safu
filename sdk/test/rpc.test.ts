import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { pool, publicClient, rpcUnavailable, RpcUnavailableError } from '../src/index.ts';

type Fake = { url: string; hits: number; fail: boolean; close(): void };

async function fake({ chainId = 31337, head = 100, delay = 0, fail = false } = {}): Promise<Fake> {
  const f = { url: '', hits: 0, fail, close: () => server.close() };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    f.hits++;
    await new Promise((r) => setTimeout(r, delay));
    if (f.fail) return res.writeHead(500).end('down');
    const { id, method } = JSON.parse(body);
    const result = method === 'eth_chainId' ? `0x${chainId.toString(16)}` : `0x${head.toString(16)}`;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  f.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return f;
}

const good = await fake();
const slow = await fake({ delay: 300 });
const failing = await fake({ fail: true });
const wrong = await fake({ chainId: 1 });
const lagging = await fake({ head: 90 });
const bad = [failing, wrong, lagging];
const urls = [failing.url, wrong.url, lagging.url, slow.url, good.url];
after(() => [good, slow, ...bad].forEach((f) => f.close()));

test('probe drops failing, wrong-chain and lagging URLs', async () => {
  assert.deepEqual(await pool(31337, urls), [slow.url, good.url]);
});

test('a URL reporting a far-ahead head cannot evict the others', async () => {
  const ahead = await fake({ head: 2 ** 40 });
  const near = await fake({ head: 101 });
  try {
    assert.deepEqual(await pool(31337, [ahead.url, good.url, near.url]), [good.url, near.url]);
  } finally {
    ahead.close();
    near.close();
  }
});

test('requests fail over and never reach dropped URLs', async () => {
  const client = publicClient({ chainId: 31337, urls });
  assert.equal(await client.request({ method: 'eth_blockNumber' }), '0x64');
  const hits = bad.map((f) => f.hits);
  good.fail = true;
  assert.equal(await client.request({ method: 'eth_blockNumber' }), '0x64');
  assert.deepEqual(bad.map((f) => f.hits), hits);
  slow.fail = true;
  await assert.rejects(client.getBalance({ address: '0x0000000000000000000000000000000000000001' }), (e) => rpcUnavailable(e)?.chainId === 31337);
});

test('no surviving URL throws RpcUnavailableError', async () => {
  const client = publicClient({ chainId: 31337, urls: [failing.url, wrong.url] });
  await assert.rejects(client.request({ method: 'eth_blockNumber' }), RpcUnavailableError);
  await assert.rejects(publicClient({ chainId: 999999999 }).getChainId(), RpcUnavailableError);
});
