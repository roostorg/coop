import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express, { type RequestHandler } from 'express';

/**
 * Where the client build lives: `CLIENT_BUILD_PATH`, or a `client-build`
 * directory next to the server bundle (where the production image puts it).
 */
export function getClientBuildPath() {
  return (
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- treat an empty value as unset
    process.env.CLIENT_BUILD_PATH ||
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'client-build')
  );
}

// Vite content-hashes everything it emits under `assets/`, so those files
// never change at a given URL. Files copied from `client/public` and the
// `index.html` shell keep stable names and must be revalidated after a deploy.
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const REVALIDATE_CACHE_CONTROL = 'no-cache';

/**
 * Serves the client build and falls back to the SPA shell for navigation
 * requests. Returns `undefined` when there is no `index.html` in
 * `buildPath`, so API-only deployments boot without client assets.
 */
export function makeClientAssetsHandlers(
  buildPath: string,
): RequestHandler[] | undefined {
  const clientBuildPath = path.resolve(buildPath);
  const indexPath = path.join(clientBuildPath, 'index.html');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-configured path, not request input
  if (!existsSync(indexPath)) {
    return undefined;
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-configured path, not request input
  const indexHtml = readFileSync(indexPath);
  const hashedAssetsPath = path.join(clientBuildPath, 'assets') + path.sep;

  const serveStatic = express.static(clientBuildPath, {
    index: false,
    redirect: false,
    setHeaders(res, filePath) {
      res.setHeader(
        'Cache-Control',
        filePath.startsWith(hashedAssetsPath)
          ? IMMUTABLE_CACHE_CONTROL
          : REVALIDATE_CACHE_CONTROL,
      );
    },
  });

  const serveShell: RequestHandler = (req, res, next) => {
    // Only browser navigations get the shell; browsers always list text/html
    // when navigating, so `Accept: */*` alone isn't one. A missing asset (under
    // /assets or with a file extension), an API path or a non-HTML request
    // falls through to a 404. Express routes paths case-insensitively.
    if (
      (req.method !== 'GET' && req.method !== 'HEAD') ||
      /^\/(api|assets)(\/|$)/i.test(req.path) ||
      path.posix.extname(req.path) !== '' ||
      !/\btext\/html\b/i.test(req.get('accept') ?? '') ||
      !req.accepts('html')
    ) {
      return next();
    }
    res
      .status(200)
      .type('html')
      .setHeader('Cache-Control', REVALIDATE_CACHE_CONTROL)
      .send(indexHtml);
  };

  return [serveStatic, serveShell];
}
