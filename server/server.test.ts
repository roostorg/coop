/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { createServer as createHttpServer, request as httpRequest } from 'http';
import { type AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';

import {
  makeMockedServer,
  type MockedServer,
} from './test/setupMockedServer.js';

const SHELL = '<!doctype html><div id="root"></div>';

describe('client assets', () => {
  let buildDir: string;
  let server: MockedServer;

  beforeAll(async () => {
    buildDir = mkdtempSync(path.join(tmpdir(), 'client-build-'));
    mkdirSync(path.join(buildDir, 'assets'));
    writeFileSync(path.join(buildDir, 'index.html'), SHELL);
    writeFileSync(path.join(buildDir, 'assets', 'index-abc123.js'), 'run();');
    writeFileSync(path.join(buildDir, 'favicon.svg'), '<svg/>');
    // Reading a symlink loop fails with ELOOP, which serve-static passes on as
    // a 500 rather than a 404.
    symlinkSync('loop.js', path.join(buildDir, 'loop.js'));
    server = await makeMockedServer({ clientBuildPath: buildDir });
  });

  afterAll(async () => {
    await server.shutdown();
    rmSync(buildDir, { recursive: true, force: true });
  });

  it('serves hashed assets as immutable with security headers', async () => {
    const res = await server.request.get('/assets/index-abc123.js').expect(200);
    expect(res.text).toBe('run();');
    expect(res.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(res.headers['content-security-policy']).toContain(
      "default-src 'self'",
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('makes browsers revalidate unhashed public files', async () => {
    const res = await server.request.get('/favicon.svg').expect(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it.each(['/', '/dashboard/rules/123', '/index.html'])(
    'serves the shell for a navigation to %s',
    async (url) => {
      const res = await server.request
        .get(url)
        .set('Accept', 'text/html')
        .expect(200);
      expect(res.text).toBe(SHELL);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'self'",
      );
    },
  );

  it('returns 404 for a missing asset instead of the shell', async () => {
    const res = await server.request
      .get('/assets/index-old999.js')
      .set('Accept', 'text/html')
      .expect(404);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-security-policy']).toContain(
      "default-src 'self'",
    );
  });

  it('returns 404 for requests that do not accept HTML', async () => {
    await server.request
      .get('/dashboard')
      .set('Accept', 'application/json')
      .expect(404);
    await server.request.get('/dashboard').set('Accept', '*/*').expect(404);
    await server.request
      .post('/dashboard')
      .set('Accept', 'text/html')
      .expect(404);
  });

  it.each(['/api', '/api/v2/items', '/API/v2/items', '/assets/missing'])(
    'returns 404 for %s instead of the shell',
    async (url) => {
      const res = await server.request
        .get(url)
        .set('Accept', 'text/html')
        .expect(404);
      expect(res.text).not.toBe(SHELL);
    },
  );

  it('records errors outside the API before responding', async () => {
    const addActiveSpan = vi.spyOn(server.deps.Tracer, 'addActiveSpan');
    try {
      const res = await server.request.get('/loop.js').expect(500);
      expect(res.headers['content-type']).toMatch(/^text\/plain/);
      expect(addActiveSpan).toHaveBeenCalledWith(
        { resource: 'app', operation: 'handleError' },
        expect.any(Function),
      );
    } finally {
      addActiveSpan.mockRestore();
    }
  });

  it('keeps unknown API routes as JSON 404s', async () => {
    const res = await server.request
      .get('/api/v1/does-not-exist')
      .set('Accept', 'text/html')
      .expect(404);
    expect(res.body.errors[0].status).toBe(404);
  });
});

describe('without a client build', () => {
  it('serves only the API', async () => {
    const emptyDir = mkdtempSync(path.join(tmpdir(), 'client-build-'));
    const server = await makeMockedServer({ clientBuildPath: emptyDir });
    try {
      await server.request.get('/').set('Accept', 'text/html').expect(404);
      await server.request.get('/api/v1/ready').expect(200);
    } finally {
      await server.shutdown();
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

describe('content security policy without the vite dev server', () => {
  let buildDir: string;

  beforeAll(() => {
    buildDir = mkdtempSync(path.join(tmpdir(), 'client-build-'));
    writeFileSync(path.join(buildDir, 'index.html'), SHELL);
  });

  afterAll(() => {
    rmSync(buildDir, { recursive: true, force: true });
  });

  function directives(header: string) {
    return Object.fromEntries(
      header.split(';').map((it) => {
        const [name, ...values] = it.trim().split(/\s+/);
        return [name, values];
      }),
    );
  }

  it.each(['production', 'development', undefined])(
    'blocks inline scripts but allows embedding for a client build when NODE_ENV is %s',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      let server: MockedServer | undefined;
      try {
        server = await makeMockedServer({ clientBuildPath: buildDir });
        const res = await server.request
          .get('/')
          .set('Accept', 'text/html')
          .expect(200);
        const csp = directives(res.headers['content-security-policy']);
        expect(csp['script-src']).toEqual([
          "'self'",
          'https:',
          'blob:',
          "'unsafe-eval'",
        ]);
        expect(csp['script-src-attr']).toEqual(["'none'"]);
        expect(csp['object-src']).toEqual(["'none'"]);
        expect(csp).not.toHaveProperty('frame-ancestors');
        expect(csp['worker-src']).toContain('blob:');
        expect(res.headers).not.toHaveProperty('x-frame-options');
        expect(res.headers).not.toHaveProperty('cross-origin-opener-policy');
        expect(res.headers['referrer-policy']).toBe(
          'strict-origin-when-cross-origin',
        );
        expect(csp['frame-src']).toContain('https:');
        expect(csp['img-src']).toContain('blob:');
        expect(csp['media-src']).toContain('https:');
        expect(csp).not.toHaveProperty('upgrade-insecure-requests');
      } finally {
        vi.unstubAllEnvs();
        await server?.shutdown();
      }
    },
  );
});

const clientSourcePath = path.resolve(import.meta.dirname, '../client');

describe('in development', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // CI's server test image only contains the server package; the e2e suite
  // covers the dev server there.
  it.skipIf(!existsSync(path.join(clientSourcePath, 'vite.config.ts')))(
    'serves the client through vite on the same server',
    async () => {
      const httpServer = createHttpServer();
      let server: MockedServer | undefined;
      try {
        server = await makeMockedServer({ httpServer, clientSourcePath });
        httpServer.on('request', server.server);
        await new Promise<void>((resolve) => {
          httpServer.listen(0, '127.0.0.1', resolve);
        });

        const shell = await server.request
          .get('/dashboard/rules')
          .set('Accept', 'text/html')
          .expect(200);
        expect(shell.text).toContain('/@vite/client');
        expect(shell.text).toContain('<div id="root"></div>');
        const csp = shell.headers['content-security-policy'];
        expect(csp).toMatch(/script-src [^;]*'unsafe-inline'/);
        expect(csp).toMatch(/connect-src [^;]*ws:/);

        const entry = await server.request.get('/src/index.tsx').expect(200);
        expect(entry.headers['content-type']).toMatch(/javascript/);
        // Runs the client's babel plugins (React Compiler), which must resolve
        // from the client package rather than the working directory.
        await server.request.get('/src/coop-ui/Label.tsx').expect(200);

        // Tailwind only emits utilities it finds in the client's sources.
        const css = await server.request
          .get('/src/styles/globals.css')
          .set('Accept', 'text/css')
          .expect(200);
        expect(css.text).toMatch(/\.flex\s*{/);

        // HMR runs over the same server.
        const { port } = httpServer.address() as AddressInfo;
        const upgradeStatus = await new Promise<number | undefined>(
          (resolve, reject) => {
            httpRequest({
              host: '127.0.0.1',
              port,
              headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                'Sec-WebSocket-Protocol': 'vite-hmr',
              },
            })
              .on('upgrade', (res, socket) => {
                socket.destroy();
                resolve(res.statusCode);
              })
              .on('response', (res) => resolve(res.statusCode))
              .on('error', reject)
              .end();
          },
        );
        expect(upgradeStatus).toBe(101);

        const apiMiss = await server.request.get('/api/v2/items').expect(404);
        expect(apiMiss.text).toBe('Not Found');
        const apiV1Miss = await server.request
          .get('/api/v1/does-not-exist')
          .expect(404);
        expect(apiV1Miss.body.errors[0].status).toBe(404);
      } finally {
        await server?.shutdown();
        httpServer.close();
      }
    },
    60_000,
  );

  it('falls back to the client build when there are no client sources', async () => {
    const emptyDir = mkdtempSync(path.join(tmpdir(), 'client-src-'));
    const server = await makeMockedServer({
      httpServer: createHttpServer(),
      clientSourcePath: emptyDir,
      clientBuildPath: emptyDir,
    });
    try {
      await server.request.get('/').set('Accept', 'text/html').expect(404);
      await server.request.get('/api/v1/ready').expect(200);
    } finally {
      await server.shutdown();
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
