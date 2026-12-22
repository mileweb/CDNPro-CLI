import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { encodeQuery, withQuery } from '../client/ApiCore';

test('encodeQuery encodes scalars and comma-joins arrays', () => {
  assert.equal(encodeQuery({ a: '1', b: ['x', 'y'] }), '?a=1&b=x,y');
});

test('encodeQuery skips empty values', () => {
  assert.equal(encodeQuery({ a: '', b: undefined as unknown as string }), '');
});

test('withQuery appends to an existing query string', () => {
  assert.equal(withQuery('/cdn/x', { a: 1 }), '/cdn/x?a=1');
  assert.equal(withQuery('/cdn/x?z=0', { a: 1 }), '/cdn/x?z=0&a=1');
  assert.equal(withQuery('/cdn/x'), '/cdn/x');
});

// ── End-to-end behaviour against a local HTTP server ──────────────────────
import * as http from 'http';
import * as zlib from 'zlib';
import { AddressInfo } from 'net';
import { ApiCore, ApiError } from '../client/ApiCore';

async function withServer<T>(
  handler: http.RequestListener,
  run: (core: ApiCore, requests: () => number) => Promise<T>,
): Promise<T> {
  let count = 0;
  const server = http.createServer((req, res) => { count += 1; handler(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const core = new ApiCore({ host: '127.0.0.1', user: 'u', secretKey: 'k', scheme: 'http', port });
  try {
    return await run(core, () => count);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('multi-byte UTF-8 characters split across chunks decode intact', async () => {
  const bytes = Buffer.from('{"a":"你好"}', 'utf8');
  const split = bytes.indexOf(0xe4) + 1; // inside the first 3-byte character
  await withServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.write(bytes.subarray(0, split));
    setTimeout(() => res.end(bytes.subarray(split)), 30);
  }, async (core) => {
    assert.deepEqual(await core.request('GET', '/x'), { a: '你好' });
  });
});

test('gzip responses with multi-byte characters decode intact', async () => {
  const gz = zlib.gzipSync(Buffer.from('{"a":"你好世界"}', 'utf8'));
  await withServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('content-encoding', 'gzip');
    res.write(gz.subarray(0, 12));
    setTimeout(() => res.end(gz.subarray(12)), 30);
  }, async (core) => {
    assert.deepEqual(await core.request('GET', '/x'), { a: '你好世界' });
  });
});

test('a reset GET is retried on a fresh connection', async () => {
  let seen = 0;
  await withServer((_req, res) => {
    seen += 1;
    if (seen === 1) { res.socket!.destroy(); return; }
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  }, async (core, requests) => {
    assert.deepEqual(await core.request('GET', '/x'), { ok: true });
    assert.equal(requests(), 2);
  });
});

test('a reset POST is never replayed (it may already have been processed)', async () => {
  await withServer((_req, res) => { res.socket!.destroy(); }, async (core, requests) => {
    await assert.rejects(core.request('POST', '/cdn/purges', { body: { target: 'production' } }));
    assert.equal(requests(), 1);
  });
});

// The CDN Pro gateway answers 411 when a POST/PUT/PATCH body is missing or empty
// (Content-Length: 0 is rejected too), so body-less writes — e.g. report
// endpoints whose filter body is optional — must send a non-empty JSON body.
function echoOrReject411(req: http.IncomingMessage, res: http.ServerResponse): void {
  const cl = req.headers['content-length'];
  if (cl === undefined || cl === '0') {
    res.statusCode = 411;
    res.setHeader('content-type', 'application/json');
    res.end('{"code":"InvalidRequest","message":"Content-Length header is required for POST, PUT and PATCH requests. "}');
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      method: req.method,
      contentLength: cl,
      transferEncoding: req.headers['transfer-encoding'] ?? null,
      contentType: req.headers['content-type'] ?? null,
      body,
    }));
  });
}

type Echo = {
  method: string;
  contentLength: string;
  transferEncoding: string | null;
  contentType: string | null;
  body: string;
};

/**
 * The invariant the gateway needs, without pinning incidental formatting
 * (charset casing, exact length): the request is framed, non-empty, and is a
 * JSON object.
 */
function assertFramedEmptyObject(echo: Echo, label: string): void {
  assert.notEqual(echo.contentLength, '0', `${label}: Content-Length must not be 0`);
  assert.equal(echo.transferEncoding, null, `${label}: body must not be chunked`);
  assert.equal(echo.body, '{}', label);
  assert.equal(Number(echo.contentLength), Buffer.byteLength(echo.body), label);
  assert.match(echo.contentType ?? '', /^application\/json\b/i, label);
}

test('a body-less POST, PUT or PATCH sends an empty JSON object', async () => {
  await withServer(echoOrReject411, async (core) => {
    for (const method of ['POST', 'PUT', 'PATCH']) {
      for (const body of [null, undefined]) {
        const echo = await core.request(method, '/cdn/report/avgEdgeRtt', { query: { type: 'hourly' }, body }) as Echo;
        assert.equal(echo.method, method);
        assertFramedEmptyObject(echo, `${method} body=${String(body)}`);
      }
    }
  });
});

test('an empty string or zero-length Buffer body is treated as missing, not sent as Content-Length: 0', async () => {
  await withServer(echoOrReject411, async (core) => {
    for (const [label, body] of [['empty string', ''], ['empty Buffer', Buffer.alloc(0)]] as const) {
      const echo = await core.request('POST', '/cdn/report/avgEdgeRtt', { body }) as Echo;
      assertFramedEmptyObject(echo, label);
    }
  });
});

test('a caller-supplied body is sent unchanged', async () => {
  await withServer(echoOrReject411, async (core) => {
    const sent = { filters: { hostnames: ['a.example'] } };
    const echo = await core.request('POST', '/cdn/report/bandwidth', { body: sent }) as Echo;
    assert.deepEqual(JSON.parse(echo.body), sent);

    // A non-empty string or Buffer is the caller's raw payload and must not be replaced.
    const raw = await core.request('POST', '/x', { body: '{"a":1}' }) as Echo;
    assert.equal(raw.body, '{"a":1}');
    const buf = await core.request('POST', '/x', { body: Buffer.from('{"b":2}') }) as Echo;
    assert.equal(buf.body, '{"b":2}');
  });
});

// A peer that closes the connection after the headers but before the body is
// complete (proxy idle timeout, load-balancer reset) must reject, not hang: the
// socket timeout no longer applies once the socket is gone.
test('a response cut off mid-body settles instead of hanging', async () => {
  let timer: NodeJS.Timeout | undefined;

  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
    res.write('{"partial":');
    setTimeout(() => res.socket!.destroy(), 20);
  }, async (core) => {
    // Race a deadline so a regression fails this test instead of hanging the suite.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('request hung: no settlement after 5s')), 5000);
    });

    try {
      await assert.rejects(
        Promise.race([core.request('GET', '/x'), deadline]),
        (err: unknown) => !/request hung/.test((err as Error).message),
        'the request must settle on its own, not via the test deadline',
      );
    } finally {
      clearTimeout(timer);
    }
  });
});

test('body-less GET and DELETE are not framed with Content-Length', async () => {
  await withServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ contentLength: req.headers['content-length'] ?? null }));
  }, async (core) => {
    assert.deepEqual(await core.request('GET', '/x'), { contentLength: null });
    assert.deepEqual(await core.request('DELETE', '/x'), { contentLength: null });
  });
});

test('the timeout message reports the configured limit and the elapsed time', async () => {
  const previous = process.env['CDNPRO_REQUEST_TIMEOUT_MS'];
  process.env['CDNPRO_REQUEST_TIMEOUT_MS'] = '300';
  try {
    await withServer(() => {
      // Accept the request and never respond.
    }, async (core) => {
      await assert.rejects(core.request('GET', '/slow'), (err: unknown) => {
        const e = err as Error & { code?: string };
        assert.equal(e.code, 'ETIMEDOUT');
        // 300ms is rendered in milliseconds; the elapsed time is reported too.
        assert.match(e.message, /timed out after \d+(\.\d+)?(ms|s)/);
        assert.match(e.message, /configured request timeout: 300ms/);
        assert.match(e.message, /CDNPRO_REQUEST_TIMEOUT_MS/);
        return true;
      });
    });
  } finally {
    if (previous === undefined) delete process.env['CDNPRO_REQUEST_TIMEOUT_MS'];
    else process.env['CDNPRO_REQUEST_TIMEOUT_MS'] = previous;
  }
});

test('an HTTP error rejects with a structured ApiError', async () => {
  await withServer((_req, res) => {
    res.statusCode = 401;
    res.setHeader('content-type', 'application/json');
    res.end('{"code":"Unauthorized","message":"bad credentials"}');
  }, async (core) => {
    await assert.rejects(core.request('GET', '/x'), (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.name, 'ApiError');
      assert.equal(err.code, 'AUTH_ERROR');
      assert.equal(err.httpStatus, 401);
      assert.deepEqual(err.body, { code: 'Unauthorized', message: 'bad credentials' });
      assert.equal(err.message, 'Status code is 401, not 200/201/204');
      return true;
    });
  });
});

test('a sub-millisecond timeout still times out instead of disabling the timer', async () => {
  const previous = process.env['CDNPRO_REQUEST_TIMEOUT_MS'];
  process.env['CDNPRO_REQUEST_TIMEOUT_MS'] = '0.5';
  try {
    await withServer(() => {
      // Accept the request and never respond.
    }, async (core) => {
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('request hung: timeout was disabled')), 5000);
      });
      try {
        await assert.rejects(Promise.race([core.request('GET', '/slow'), deadline]), (err: unknown) => {
          assert.equal((err as { code?: string }).code, 'ETIMEDOUT');
          assert.match((err as Error).message, /configured request timeout: 1ms/);
          return true;
        });
      } finally {
        clearTimeout(timer);
      }
    });
  } finally {
    if (previous === undefined) delete process.env['CDNPRO_REQUEST_TIMEOUT_MS'];
    else process.env['CDNPRO_REQUEST_TIMEOUT_MS'] = previous;
  }
});
