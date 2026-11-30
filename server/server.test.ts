import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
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
    await server.request
      .get('/assets/index-old999.js')
      .set('Accept', 'text/html')
      .expect(404);
  });

  it('returns 404 for requests that do not accept HTML', async () => {
    await server.request
      .get('/dashboard')
      .set('Accept', 'application/json')
      .expect(404);
    await server.request
      .post('/dashboard')
      .set('Accept', 'text/html')
      .expect(404);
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

describe('production content security policy', () => {
  it('only allows scripts from our own origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const server = await makeMockedServer();
    vi.unstubAllEnvs();
    try {
      const res = await server.request.get('/api/v1/ready').expect(200);
      const scriptSrc = res.headers['content-security-policy']
        .split(';')
        .find((it: string) => it.trim().startsWith('script-src '));
      expect(scriptSrc?.trim()).toBe("script-src 'self'");
    } finally {
      await server.shutdown();
    }
  });
});
