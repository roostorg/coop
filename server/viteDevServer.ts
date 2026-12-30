import { existsSync } from 'fs';
import { type Server } from 'http';
import { createRequire } from 'module';
import path from 'path';
import { pathToFileURL } from 'url';
import type * as Vite from 'vite';

import { sleep } from './utils/misc.js';

/**
 * The client sources: `CLIENT_SOURCE_PATH`, or `client/` next to the server
 * package (the server's scripts run from `server/`).
 */
export function getClientSourcePath() {
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- treat an empty value as unset
  return process.env.CLIENT_SOURCE_PATH || path.resolve('..', 'client');
}

/**
 * Runs vite in middleware mode so one process serves the API and the client
 * with HMR over `httpServer`. Returns `undefined` when `clientRoot` has no vite
 * config, e.g. a production image run with `NODE_ENV=development`.
 *
 * vite is loaded from the client package, not the server's: pnpm can install
 * the same vite version more than once with different optional peers, and the
 * client's vite config plugins must run against the vite they were installed
 * with. It's a dynamic import so production never loads vite.
 */
export async function createViteDevServer(
  clientRoot: string,
  httpServer: Server,
) {
  const configFile = path.join(clientRoot, 'vite.config.ts');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- developer-configured path, not request input
  if (!existsSync(configFile)) {
    return undefined;
  }
  let vitePath: string;
  try {
    vitePath = createRequire(path.join(clientRoot, 'package.json')).resolve(
      'vite',
    );
  } catch (cause) {
    throw new Error(
      `Can't load vite from ${clientRoot}. Run \`pnpm install\` from the repo root.`,
      { cause },
    );
  }
  const vite = (await import(pathToFileURL(vitePath).href)) as typeof Vite;
  const server = await vite.createServer({
    root: clientRoot,
    configFile,
    appType: 'spa',
    server: { middlewareMode: true, hmr: { server: httpServer } },
  });
  return {
    middlewares: server.middlewares,
    // vite's close() never settles if it's called while the first dependency
    // pre-bundling run (no cache yet) is still in progress, so bound the wait.
    async close() {
      await Promise.race([server.close(), sleep(5_000)]);
    },
  };
}
