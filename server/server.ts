import { STATUS_CODES, type Server } from 'http';
import { SpanStatusCode } from '@opentelemetry/api';
import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from 'express';
import helmet, { type HelmetOptions } from 'helmet';

import createApi from './api.js';
import {
  getClientBuildPath,
  makeClientAssetsHandlers,
} from './clientAssets.js';
import { type Dependencies } from './iocContainer/index.js';
import { getOwn } from './utils/misc.js';
import { createViteDevServer, getClientSourcePath } from './viteDevServer.js';

export default async function createServer(
  deps: Dependencies,
  opts: {
    clientBuildPath?: string;
    clientSourcePath?: string;
    /**
     * The HTTP server the app will be attached to. In development, passing it
     * serves the client through vite (with HMR on this server) instead of a
     * client build.
     */
    httpServer?: Server;
  } = {},
) {
  const { app: apiApp, shutdown: shutdownApi } = await createApi(deps);
  const app = express();

  // Traffic is routed to our app via: NLB -> ALB -> Express. The
  // NLB terminates TLS, so the NLB -> ALB request is over HTTP. As a
  // result, when the ALB hits express, it sets the `x-forwarded-proto` header
  // to `http`. This causes express to think the request is insecure, which
  // cause express-session to refuse to send a session cookie (since we mark our
  // session cookies with the `Secure` flag, which is designed to prevent both
  // server and client from sending the cookie in plaintext over HTTP).
  // express-session intentionally does not have a way to force it to skip the
  // secure check and unconditionally send the session cookie (see
  // https://github.com/expressjs/session/issues/785), so we have two options:
  //
  // 1. Override `req.secure` to always return true, so express-session thinks
  //    the request is secure.
  //
  // 2. Actually have the request hit the ALB over HTTPS, which involves either
  //    having the NLB re-encrypt the traffic on the way to the ALB, or having
  //    the NLB re-encrypt it and pass that through.
  //
  // Option 2 is more complex, so we go with option 1 for now. However, the risk
  // with option 1 is that different code/middleware will check different things
  // to determine whether the request is secure, and those checks disagreeing
  // could lead to subtle bugs. So, we limit that risk by patching as many
  // things as possible (i.e, also `req.protocol` and `x-forwarded-proto`); we
  // don't deal with the `Forwarded` header since that's more complicated and
  // less widely supported, so less likely to be checked by middleware.
  //
  // Note: forcing the ALB to set `x-forwarded-proto` to `https` is not an
  // option, as AWS doesn't support that.
  app.set('trust proxy', true);
  app.use((req, _res, next) => {
    // Define our overrides as getter properties to be consistent with their
    // definition in express, just in case.
    Object.defineProperty(req, 'secure', { get: () => true });
    Object.defineProperty(req, 'protocol', { get: () => 'https' });
    // NB: we overwrite the x-forwarded-proto, rather than append to it with a
    // comma, because x-forwarded-proto is a non-standardized header with no spec,
    // and it's not clear if appending is actually kosher/universally supported.
    req.headers['x-forwarded-proto'] = 'https';
    next();
  });

  const clientSourcePath = opts.clientSourcePath ?? getClientSourcePath();
  const vite =
    process.env.NODE_ENV === 'development' && opts.httpServer
      ? await createViteDevServer(clientSourcePath, opts.httpServer)
      : undefined;

  app.use(helmet(helmetOptions({ viteDevServer: vite !== undefined })));

  app.use('/api/v1', apiApp);
  // Keep other /api paths out of the SPA fallback (and out of vite's dev proxy
  // for /api, which would loop back to this server).
  app.use('/api', notFound);

  let client: { mode: 'vite' | 'build'; path: string } | undefined;
  if (vite) {
    app.use(vite.middlewares);
    client = { mode: 'vite', path: clientSourcePath };
  } else {
    const clientBuildPath = opts.clientBuildPath ?? getClientBuildPath();
    const clientAssets = makeClientAssetsHandlers(clientBuildPath);
    if (clientAssets) {
      app.use(clientAssets);
      client = { mode: 'build', path: clientBuildPath };
    }
  }

  // Requests outside /api/v1 that nothing served. Kept as plain text so error
  // details and stack traces never reach the browser.
  app.use(notFound);
  app.use((async (err, _req, res, next) => {
    await deps.Tracer.addActiveSpan(
      { resource: 'app', operation: 'handleError' },
      async (span) => {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err?.message });
      },
    );
    if (res.headersSent) {
      return next(err);
    }
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 500
        ? err.status
        : 500;
    res
      .status(status)
      .type('text')
      .send(getOwn(STATUS_CODES, String(status)));
  }) as ErrorRequestHandler);

  return {
    app,
    /** How the client is served, or `undefined` for an API-only server. */
    client,
    async shutdown() {
      await Promise.all([vite?.close(), shutdownApi()]);
    },
  };
}

const notFound: RequestHandler = (_req, res) => {
  res.status(404).type('text').send('Not Found');
};

function helmetOptions(opts: { viteDevServer: boolean }): HelmetOptions {
  // A compatibility baseline: no directive may block something the client
  // relies on. Reviewers look at user-submitted media and pages from arbitrary
  // origins, the browser tracer posts to an operator-configured OTLP endpoint,
  // and the Google Maps loader (location banks) pulls scripts, eval and blob
  // workers from Google hosts. Inline scripts and plugins stay blocked.
  const directives = {
    defaultSrc: ["'self'"],
    baseUri: ["'self'"],
    objectSrc: ["'none'"],
    scriptSrc: ["'self'", 'https:', 'blob:', "'unsafe-eval'"],
    scriptSrcAttr: ["'none'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
    fontSrc: ["'self'", 'data:', 'https:'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
    mediaSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
    frameSrc: ["'self'", 'https:', 'http:'],
    workerSrc: ["'self'", 'blob:'],
    connectSrc: ["'self'", 'https:', 'http:'],
    formAction: ["'self'"],
    // Framing isn't blocked (nor by X-Frame-Options below).
    frameAncestors: null,
    // Deployments behind plain-HTTP URLs (local or demo) would otherwise have
    // their same-origin assets rewritten to https.
    upgradeInsecureRequests: null,
  };
  // helmet defaults that would newly restrict the client page: framing, a
  // window.opener handle, and the Referer that referrer-restricted Google Maps
  // keys need (this is the browser's own default policy).
  const compatibility = {
    xFrameOptions: false,
    crossOriginOpenerPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  } satisfies HelmetOptions;
  // Vite's dev client needs inline scripts and a websocket for HMR.
  // Everything else, including a production build run with
  // NODE_ENV=development, gets the production policy.
  if (opts.viteDevServer) {
    return {
      contentSecurityPolicy: {
        directives: {
          ...directives,
          scriptSrc: [...directives.scriptSrc, "'unsafe-inline'"],
          connectSrc: [...directives.connectSrc, 'ws:', 'wss:'],
        },
      },
      ...compatibility,
    };
  }
  return { contentSecurityPolicy: { directives }, ...compatibility };
}
