#!/usr/bin/env bash
# Happy-path smoke test for an HMA with the optional CLIP signal.
#
# Adds one image to a temporary bank, then checks that edited copies of it match
# (with a score between 0.90 and 1.00) and that different images do not. Then
# sends a short video to /v/frames and checks that it keeps one frame per scene,
# drops the black second as junk, and that the frame of the banked scene matches
# the image while the other frames do not, and banks the video, checking the
# metadata HMA stores with each frame. The images and the video are the
# fixtures in hma/clip/fixtures, uploaded as files, so the test needs no
# internet access and gives the same scores every run. Prints each
# command it runs and a results table, exits nonzero on failure, and deletes the
# temporary bank on exit.
#
# A score is 1 minus the cosine distance between the two CLIP embeddings.
# HMA only reports a match within distance 0.10, so a match always scores 0.90
# or more, and anything farther away has no score.
#
# Usage: hma/clip/smoke-test.sh
#   HMA_URL   default http://localhost:9876
# The CLIP model is built into the image at a pinned revision, so scores are
# stable across builds, to within a few thousandths between CPU types.
set -euo pipefail

BASE="${HMA_URL:-http://localhost:9876}"
FIXTURES="$(cd "$(dirname "$0")" && pwd)/fixtures"
BANK="CLIP_SMOKE_TEST_$$"
JSON='Content-Type: application/json'
# name:expectation, where a match must score at least the number given.
PROBES="scene-resized.jpg:match:0.95 scene-desaturated.jpg:match:0.93 scene-blurred.jpg:match:0.92 other-building.jpg:none other.jpg:none"

run() { echo "+ $*" >&2; "$@"; }
hash_of() { curl -fsS --max-time 900 -F "photo=@$1" "$BASE/h/hash" | python3 -c "import json,sys; print(json.load(sys.stdin)['clip_float'])"; }
# Restricted to the temporary bank so other banks holding the same image cannot satisfy the check.
# The 4 KB hash goes in the query string, which HMA accepts.
# lookup_raw prints the response body, then the HTTP status on its own last line.
lookup_raw() { curl -sS --max-time 30 -G "$BASE/m/lookup" --data-urlencode "signal_type=clip_float" --data-urlencode "signal=$1" --data-urlencode "banks=$BANK" -w '\n%{http_code}'; }
fail() { echo "FAIL: $*" >&2; exit 1; }

# lookup prints the body of a successful lookup; any other status fails the test.
lookup() {
  local out code
  out=$(lookup_raw "$1") || fail "the lookup request to $BASE failed"
  code=${out##*$'\n'}
  [ "$code" = 200 ] || fail "the lookup returned HTTP $code: ${out%$'\n'*}"
  printf '%s' "${out%$'\n'*}"
}

# check_lookup HASH EXPECT [MIN] prints "score|distance|verdict" for the closest match in the
# bank: EXPECT is "match" (scoring at least MIN, default 0.90) or "none".
check_lookup() {
  local result
  result=$(lookup "$1") || exit 1  # lookup has already said why
  echo "$result" | python3 -c "
import json,sys
m=json.load(sys.stdin).get('$BANK')
# HMA reports the cosine distance of the closest match; the score is 1 minus it.
distance=min(float(x['distance']) for x in m) if m else None
ok=(distance is not None and 1-distance >= float('${3:-0.90}')) if '$2' == 'match' else distance is None
print('%s|%s|%s' % (('%.3f' % (1-distance)) if m else '-', ('%.3f' % distance) if m else '-', 'ok' if ok else 'FAIL'))
"
}

cleanup() { curl -fsS -X DELETE "$BASE/c/bank/$BANK" >/dev/null 2>&1 || true; }
trap cleanup EXIT

run curl -fsS "$BASE/c/signal_type" | grep -q clip_float || fail "HMA is not reachable at $BASE, or it has no clip_float signal (is it built from hma/clip/Dockerfile?)"

echo "+ hash bank/scene.jpg (the first request loads the model; this can take a while)" >&2
HASH=$(hash_of "$FIXTURES/bank/scene.jpg")
[ "${#HASH}" -eq 4096 ] || fail "expected a 4096-character clip_float hash, got ${#HASH}"
echo "  clip_float hash: ${#HASH} characters, starting ${HASH:0:16}..." >&2

run curl -fsS -X POST "$BASE/c/banks" -H "$JSON" -d "{\"name\":\"$BANK\",\"enabled_ratio\":\"1.0\"}" >/dev/null
run curl -fsS -X POST -F "photo=@$FIXTURES/bank/scene.jpg" "$BASE/c/bank/$BANK/content" >/dev/null

echo "+ GET $BASE/m/lookup (retrying until HMA has indexed the bank, up to 5 minutes)" >&2
ATTEMPTS=0
RESULT="{}"
for _ in $(seq 1 30); do
  ATTEMPTS=$((ATTEMPTS + 1))
  OUT=$(lookup_raw "$HASH") || fail "the lookup request to $BASE failed"
  CODE=${OUT##*$'\n'}
  RESULT=$(printf '%s' "${OUT%$'\n'*}" | tr -d ' \n')
  # HMA answers 503 until its first index is built, and {} until the bank is in
  # it. Both mean "not yet"; any other status is a real failure.
  case "$CODE" in
    200) [ "$RESULT" != "{}" ] && break ;;
    503) RESULT="{}" ;;
    *) fail "the lookup returned HTTP $CODE: $RESULT" ;;
  esac
  # One dot per retry, on a single line.
  [ "$ATTEMPTS" -eq 1 ] && printf '  waiting for HMA to index the bank (a dot per 10 seconds)' >&2
  printf '.' >&2
  sleep 10
done
[ "$ATTEMPTS" -gt 1 ] && echo >&2
[ "$RESULT" != "{}" ] || fail "the bank was not indexed within 5 minutes"
echo "  indexed after $ATTEMPTS attempt(s)" >&2

echo "+ hash each image in fixtures/probe and look it up in the bank" >&2
printf '\n  %-24s %-9s %-7s %-9s %s\n' image expected score distance result >&2
FAILED=0
for probe in $PROBES; do
  IFS=: read -r name expect min <<<"$probe"
  PROBE_HASH=$(hash_of "$FIXTURES/probe/$name") || fail "could not hash $name"
  OUTCOME=$(check_lookup "$PROBE_HASH" "$expect" "$min") || exit 1
  IFS='|' read -r score distance verdict <<<"$OUTCOME"
  [ "$expect" = "match" ] && expected="match" || expected="no match"
  printf '  %-24s %-9s %-7s %-9s %s\n' "$name" "$expected" "$score" "$distance" "$verdict" >&2
  [ "$verdict" = "ok" ] || FAILED=1
done
echo >&2
[ "$FAILED" -eq 0 ] || fail "at least one image did not behave as expected (see the table)"

echo "+ curl -F video=@fixtures/video/scenes.avi $BASE/v/frames" >&2
FRAMES=$(curl -fsS --max-time 900 -F "video=@$FIXTURES/video/scenes.avi" "$BASE/v/frames") \
  || fail "/v/frames failed (is HMA built from hma/clip/Dockerfile with the video routes?)"
# One line per kept frame: seconds and clip_float. Fails unless the report is as expected.
KEPT=$(echo "$FRAMES" | python3 -c "
import json,sys
body=json.load(sys.stdin); frames=body['frames']; report=body['report']
assert len(frames) == 3, 'expected 3 frames, got %d: %s' % (len(frames), report)
assert report['junk_frames'].get('flat', 0) > 0 and not report['no_usable_frames'], report
assert all(len(f['clip_float']) == 4096 for f in frames), 'a clip_float is not 4096 characters'
for f in frames: print(f['seconds'], f['clip_float'])
") || fail "/v/frames returned something unexpected (see above)"
echo "  3 frames kept, the black second dropped as junk" >&2

echo "+ look up each kept frame in the bank holding bank/scene.jpg" >&2
printf '\n  %-9s %-9s %-7s %s\n' second expected score result >&2
FAILED=0
FIRST=1
while read -r seconds clip_float; do
  # Only the first frame shows the banked scene.
  [ "$FIRST" -eq 1 ] && expect=match || expect=none
  FIRST=0
  OUTCOME=$(check_lookup "$clip_float" "$expect") || exit 1
  IFS='|' read -r score _ verdict <<<"$OUTCOME"
  [ "$expect" = "match" ] && expected="match" || expected="no match"
  printf '  %-9s %-9s %-7s %s\n' "$seconds" "$expected" "$score" "$verdict" >&2
  [ "$verdict" = "ok" ] || FAILED=1
done <<<"$KEPT"
echo >&2
[ "$FAILED" -eq 0 ] || fail "at least one video frame did not behave as expected (see the table)"

echo "+ curl -F video=@fixtures/video/scenes.avi $BASE/v/bank/$BANK?file_name=scenes.avi" >&2
BANKED=$(curl -fsS --max-time 900 -F "video=@$FIXTURES/video/scenes.avi" "$BASE/v/bank/$BANK?file_name=scenes.avi") \
  || fail "/v/bank failed"
# The id of the first banked frame, after checking the answer names the video by its SHA-256.
FIRST_ITEM=$(echo "$BANKED" | python3 -c "
import hashlib,json,sys
body=json.load(sys.stdin)
sha=hashlib.sha256(open('$FIXTURES/video/scenes.avi','rb').read()).hexdigest()
assert body['content_id'] == sha, 'content_id is not the video SHA-256: %s' % body
assert len(body['items']) == 3, 'expected 3 banked frames: %s' % body
print(body['items'][0]['id'])
") || fail "/v/bank returned something unexpected (see above)"
echo "+ curl $BASE/c/bank/$BANK/content/$FIRST_ITEM" >&2
curl -fsS "$BASE/c/bank/$BANK/content/$FIRST_ITEM" | python3 -c "
import json,sys
meta=json.load(sys.stdin).get('metadata') or {}
assert len(meta.get('content_id', '')) == 64, 'no video content_id in the metadata: %s' % meta
assert meta.get('json', {}).get('frame_index') == 1 and meta['json'].get('file_name') == 'scenes.avi', meta
" || fail "HMA did not store the frame metadata that Coop groups matches by"
echo "  3 frames banked, each naming the video and its frame" >&2

echo "PASS: HMA hashes, indexes and matches images and video frames with CLIP as expected"
