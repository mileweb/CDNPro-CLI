import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as http from 'http';
import { ApiCore } from '../client/ApiCore';

/**
 * QA found that `--all` pagination printed
 *   MaxListenersExceededWarning: Possible EventEmitter memory leak detected.
 *   11 close listeners added to [TLSSocket].
 * because the agent's 'free' handler registered a new close listener every time
 * a keep-alive socket was returned to the pool. This test reuses one socket for
 * more responses than the default listener limit and fails on any such warning.
 */
test('keep-alive socket reuse does not accumulate close listeners', async () => {
  const warnings: Error[] = [];
  const onWarning = (warning: Error) => warnings.push(warning);
  process.on('warning', onWarning);

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  const core = new ApiCore({
    host: '127.0.0.1',
    port,
    scheme: 'http',
    user: 'u',
    secretKey: 'k',
  });

  try {
    // 15 sequential requests reuse one keep-alive socket; 11 would trip the
    // default limit if a listener were added per 'free'.
    for (let i = 0; i < 15; i += 1) {
      const body = await core.request('GET', `/p/${i}`);
      assert.deepEqual(body, { ok: true });
    }
    // Warnings are emitted asynchronously.
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    const agents = (core as unknown as { _agents: { http: http.Agent } | null })._agents;
    agents?.http.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.off('warning', onWarning);
  }

  const leaks = warnings.filter((w) => w.name === 'MaxListenersExceededWarning');
  assert.equal(leaks.length, 0, leaks.map((w) => w.message).join('\n'));
});
