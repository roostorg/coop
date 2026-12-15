#!/bin/bash
set -euo pipefail

# Build the client's production image (the nginx `serve` stage of
# client/Dockerfile) and check that it serves the app. The compose `client`
# service stops at `client_base`, so this is what exercises the nginx base
# image and client/nginx.conf.
#
# Usage: scripts/smoke-test-client-image.sh

cd "$(dirname "$0")/.."

fail() {
  echo "::error::$1" >&2
  exit 1
}

# Retry the build, as .github/actions/prepare-docker-images does for the
# compose images: registry requests fail now and then.
suffix=$$-$RANDOM
network=coop-client-smoke-test-$suffix
container=coop-client-smoke-test-$suffix
upstream=coop-client-smoke-test-upstream-$suffix
iidfile=$(mktemp)
image=
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    for c in "$container" "$upstream"; do
      if docker container inspect "$c" >/dev/null 2>&1; then
        echo "--- logs of $c"
        docker logs "$c" 2>&1 || true
      fi
    done
  fi
  docker rm -f "$container" "$upstream" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  if [ -n "$image" ]; then docker image rm "$image" >/dev/null 2>&1 || true; fi
  rm -f "$iidfile"
  exit "$status"
}
trap cleanup EXIT

for attempt in 1 2 3; do
  if docker build --target serve --iidfile "$iidfile" --file client/Dockerfile .; then break; fi
  [ "$attempt" -lt 3 ] || fail "building the client image failed after 3 attempts"
  echo "::warning::client image build attempt $attempt failed; retrying in $((attempt * 15))s"
  sleep $((attempt * 15))
done
image=$(cat "$iidfile")

# The checks below run curl inside the image.
docker run --rm --entrypoint curl "$image" --version >/dev/null ||
  fail "the image has no curl, which this script needs"

# The SBOM must be in the image for image scanners, but outside the web root.
docker run --rm --entrypoint test "$image" -s /usr/share/sbom/coop-client.cdx.json ||
  fail "the image has no SBOM at /usr/share/sbom/coop-client.cdx.json"

# On an internal network, Docker's DNS knows only the containers on it, so
# `server` resolves to the stand-in upstream below and nothing else. Requests
# are made from inside the container, so no host port is needed.
docker network create --internal "$network" >/dev/null

# Stand-in for the API server: the same image, answering on port 8080 with
# the request URI and X-Forwarded-Proto so the proxy's behaviour is visible.
# shellcheck disable=SC2016 # nginx variables, not shell ones
upstream_conf='server { listen 8080; location / { return 200 "upstream $request_uri $http_x_forwarded_proto\n"; } }'
docker run --detach --name "$upstream" --network "$network" --network-alias server \
  --entrypoint sh "$image" -c \
  'rm -f /etc/nginx/conf.d/*; printf "%s\n" "$1" > /etc/nginx/conf.d/upstream.conf; exec nginx -g "daemon off;"' \
  sh "$upstream_conf" >/dev/null
docker run --detach --name "$container" --network "$network" "$image" >/dev/null

# Prints the HTTP status of a request from inside the container, or 000.
# Usage: status_of <path> [timeout in seconds, default 10]
status_of() {
  docker exec "$container" curl --silent --max-time "${2:-10}" --output /dev/null \
    --write-out '%{http_code}' "http://127.0.0.1$1" || true
}

ready=false
for _ in $(seq 1 30); do
  [ "$(docker inspect --format '{{.State.Running}}' "$container")" = true ] ||
    fail "nginx exited at startup (logs below)"
  [ "$(docker inspect --format '{{.State.Running}}' "$upstream")" = true ] ||
    fail "the stand-in upstream exited at startup (logs below)"
  if [[ $(status_of / 2) =~ ^[1-5][0-9][0-9]$ ]] &&
    docker exec "$container" curl --silent --fail --max-time 2 --output /dev/null http://server:8080/; then
    ready=true
    break
  fi
  sleep 1
done
[ "$ready" = true ] || fail "nginx or the stand-in upstream did not accept connections after 30 attempts"

# Prints the body of a successful response; fails on anything else.
get() {
  docker exec "$container" curl --silent --show-error --fail --max-time 10 "http://127.0.0.1$1"
}

app_marker='<div id="root">'

index=$(get /) || fail "GET / failed"
[[ $index == *"$app_marker"* ]] || fail "GET / did not return the app's index.html"

deep=$(get /some/client/route) || fail "GET of a client-side route failed"
[[ $deep == *"$app_marker"* ]] || fail "client-side routes do not fall back to index.html"

asset=$(grep -m 1 -oE '/assets/[^"]+\.js' <<<"$index" || true)
[ -n "$asset" ] || fail "index.html references no /assets/*.js bundle"
headers=$(docker exec "$container" curl --silent --show-error --fail --max-time 10 \
  --output /dev/null --dump-header - "http://127.0.0.1$asset") || fail "GET $asset failed"
grep -qi '^cache-control:.*immutable' <<<"$headers" || fail "$asset is not served with immutable caching"

sbom=$(get /coop-client.cdx.json) || fail "GET /coop-client.cdx.json failed"
[[ $sbom == *"$app_marker"* ]] || fail "the SBOM is served from the web root"

# Resolving `server` at request time goes through nginx's `resolver`, which
# the image's entrypoint fills in from /etc/resolv.conf.
api=$(get '/api/v1/graphql?q=1') || fail "GET /api/ through the proxy failed"
[ "$api" = "upstream /api/v1/graphql?q=1 http" ] ||
  fail "GET /api/ did not reach the upstream as expected; got: $api"

echo "Client image serves the app."
