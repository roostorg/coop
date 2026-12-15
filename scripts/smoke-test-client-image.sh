#!/bin/bash
set -euo pipefail

# Build the client's production image (the nginx `serve` stage of
# client/Dockerfile) and check that it serves the app. The compose `client`
# service stops at `client_base`, so this is what exercises the nginx base
# image and client/nginx.conf.
#
# Usage: scripts/smoke-test-client-image.sh   (from the repo root)

image=coop-client:smoke-test
container=coop-client-smoke-test
port=${SMOKE_TEST_PORT:-8081}
base=http://127.0.0.1:$port

docker build --quiet --target serve --tag "$image" --file client/Dockerfile .

docker rm -f "$container" >/dev/null 2>&1 || true
docker run --detach --name "$container" --publish "127.0.0.1:$port:80" "$image" >/dev/null
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "$container" || true; fi
  docker rm -f "$container" >/dev/null || true
  exit "$status"
}
trap cleanup EXIT

for _ in $(seq 1 30); do
  if curl --silent --fail --output /dev/null "$base/"; then break; fi
  sleep 1
done

fail() {
  echo "::error::$1" >&2
  exit 1
}

# Prints the body of a successful response; fails on anything else.
get() {
  curl --silent --show-error --fail "$base$1"
}

app_marker='<div id="root">'

index=$(get /) || fail "GET / failed"
[[ $index == *"$app_marker"* ]] || fail "GET / did not return the app's index.html"

deep=$(get /some/client/route) || fail "GET of a client-side route failed"
[[ $deep == *"$app_marker"* ]] || fail "client-side routes do not fall back to index.html"

asset=$(grep -m 1 -oE '/assets/[^"]+\.js' <<<"$index" || true)
[ -n "$asset" ] || fail "index.html references no /assets/*.js bundle"
headers=$(curl --silent --show-error --fail --output /dev/null --dump-header - "$base$asset") ||
  fail "GET $asset failed"
grep -qi '^cache-control:.*immutable' <<<"$headers" || fail "$asset is not served with immutable caching"

# The SBOM sits outside the nginx root, so this path falls back to index.html.
sbom=$(get /coop-client.cdx.json) || fail "GET /coop-client.cdx.json failed"
[[ $sbom == *"$app_marker"* ]] || fail "the SBOM is served from the web root"

# /api/ is proxied to the server; with no server running, nginx answers 502.
api_status=$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/api/v1/graphql")
[ "$api_status" = 502 ] || fail "GET /api/ returned $api_status, expected 502 from the proxy"

echo "Client image serves the app."
