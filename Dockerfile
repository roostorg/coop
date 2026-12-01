# This is a fairly-standard multi-stage Dockerfile. We build
# backend in a Node image, and then we copy the built files
# (but not the devDependencies [like typescript, etc.] or the raw source
# files) to final images that we'll actually run. This makes the final image a
# bit lighter and more secure. When building the backend, we always
# copy in package.json and pnpm-lock.yaml first, as a distinct layer, so that
# Docker's cache will let us skip installs when the dependencies haven't changed.
# We build on debian because it has fewer dependency issues than Alpine for our
# native modules, and we don't really care about the larger image size.
FROM node:24.22.3-trixie-slim AS server_base
WORKDIR /app

RUN npm install -g pnpm@11.28.2

# The lockfile and workspace config live at the repo root, so install from
# there and filter to the server package.
# --ignore-scripts skips the root `prepare` script (husky, a devDependency);
# `pnpm rebuild` then runs the dependency builds pnpm-workspace.yaml allows.
COPY ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", "./"]
COPY ["server/package.json", "./server/"]
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --filter server --frozen-lockfile --ignore-scripts && \
    pnpm rebuild --filter server
COPY ["server", "./server/"]
WORKDIR /app/server

FROM server_base AS build_backend
RUN pnpm run build

# The client is a static vite build that the server serves (see
# server/clientAssets.ts), so only its output goes into the server image.
# The build output is static, so build it once on the build machine rather than
# per target platform under emulation.
FROM --platform=$BUILDPLATFORM node:24.22.3-trixie-slim AS build_client
WORKDIR /app
RUN npm install -g pnpm@11.28.2
COPY ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", "./"]
COPY ["client/package.json", "./client/"]
# client/eslint is a local file: dependency, so it must exist before install.
COPY ["client/eslint/", "./client/eslint/"]
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --filter client --frozen-lockfile --ignore-scripts
COPY ["client", "./client/"]
WORKDIR /app/client
ARG VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
RUN NODE_OPTIONS="--max-old-space-size=5250" VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=$VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT pnpm run build
# Vite bundles the npm packages into the JS, so image scanners can't see them.
# List the client's production dependencies in an SBOM that Trivy picks up.
RUN pnpm --filter client sbom --sbom-format cyclonedx --prod --lockfile-only > /app/client/coop-client.cdx.json

FROM node:24.22.3-trixie-slim AS backend_prod_deps
WORKDIR /app
RUN npm install -g pnpm@11.28.2
COPY ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", "./"]
COPY ["server/package.json", "./server/"]
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --filter server --prod --frozen-lockfile --ignore-scripts && \
    pnpm rebuild --filter server

# make a shared layer that can be the base for worker and api images.
FROM node:24.22.3-trixie-slim AS backend_base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends dumb-init && rm -rf /var/lib/apt/lists/*
# The server and worker run with plain `node`, so drop the package managers
# the node image bundles (npm, npx, corepack, Yarn) along with their dependencies.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# pnpm links server/node_modules into the root node_modules/.pnpm store, so both
# are copied to keep the relative symlinks valid.
COPY --from=backend_prod_deps /app/package.json ./
COPY --from=backend_prod_deps /app/node_modules ./node_modules
COPY --from=backend_prod_deps /app/server/package.json ./server/
COPY --from=backend_prod_deps /app/server/node_modules ./server/node_modules
COPY --from=build_backend /app/server/build ./server/
WORKDIR /app/server

# See https://github.com/Yelp/dumb-init
ENTRYPOINT ["/usr/bin/dumb-init", "--"]

# ARG is used to get the release id into the ENV from the command line, and then
# the ENV command exposes the release id to the API app at runtime for logging.
# We put this after pnpm installs so it doesn't invalidate cache of prior steps,
# as it always changes.
ARG BUILD_ID
ENV BUILD_ID=$BUILD_ID

# Expose 8080 because the backend will run on this port absent a
# process.env.PORT to the contrary.
FROM backend_base AS build_server
COPY --from=build_client /app/client/build ./client-build
# Outside client-build so it isn't served.
COPY --from=build_client /app/client/coop-client.cdx.json /usr/share/sbom/
EXPOSE 8080
CMD ["node", "bin/www.js"]

FROM backend_base AS build_worker_runner
CMD ["node", "bin/run-worker-or-job.js"]
