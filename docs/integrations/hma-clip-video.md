# HMA with CLIP: video matching

With [HMA with CLIP](hma-clip.md) running, Coop can also match videos by what they show. A submitted video is compared with the videos (and images) in a bank, and any part of it can match any part of a banked video, so a known video still matches after it is re-encoded, resized, trimmed or cut into a longer one. Reviewers see where in both videos the match was found.

It needs nothing beyond the CLIP image and `HMA_CLIP_ENABLED`: the video support is part of the same image, and a video is only processed when a rule uses the **Video similarity (CLIP)** signal.

## How it works

1. **Key frames.** HMA downloads the video and picks a few distinct frames: one per scene cut and at most one per second within a scene. Junk frames (black, blank, colour bars, blurry) and near-duplicates are dropped. Each kept frame gets the same CLIP embedding (`clip_float`) an image would.
2. **Lookups.** Coop looks each frame up in the rule's banks. A frame matches a banked frame (or image) within cosine distance 0.10, the same cutoff as for images.
3. **Score.** Matches are grouped by the banked video they belong to; a banked image counts as a video of one frame. Each submitted frame counts once per banked video, at its closest match, and adds `1 - distance / 0.10`: 1 for an identical frame, 0 at the cutoff. The signal's score is the best banked video's total, capped at 1 like the image signal's: one identical frame, or several close ones, reach 1. The cap keeps a banked image, or a long stretch of loosely similar footage, from scoring far above a clear match.
4. **Details.** The condition result records the best match: the bank, the banked video or image by the file name it was banked under (or its HMA bank item id if it has none), and up to 10 of its closest frames with their times in both videos. File names therefore appear in the rule-execution logs, so do not bank under names that describe the content; the video's SHA-256 is not recorded. Rule Insights and Item Investigation show it under the selected banks: the best match's name, its bank and number of matching frames, and a table of matched times (submitted and banked), three at first with the rest on request. Only the best match is shown, as the image signals also score only the closest match. The review console does not show it yet.

Banking works the same way in reverse: each key frame of a banked video is its own bank item, with metadata naming the video (its SHA-256) and the frame's time.

## Requirements and costs

- HMA built from `hma/clip/Dockerfile` and `HMA_CLIP_ENABLED=true` in `server/.env`, as in [HMA with CLIP](hma-clip.md). The image is about 4.0 GB.
- **Processing is slow.** HMA decodes the whole video on its CPU to find scene cuts, then runs CLIP (on the GPU if HMA has one) on the frames left after the junk and duplicate filters, so time grows with the video's length; expect seconds for a short clip and minutes for a long video. It runs while the rule is evaluated, after Coop has answered the submission, and again whenever rules are evaluated again for the item.
- **Production:** the [production notes](hma-clip.md#before-using-it-in-production) for HMA with CLIP apply, and matter more for videos, which are larger and take longer: keep HMA on a private network, and set `HMA_ALLOWED_HOSTNAMES` to the hosts your videos come from. HMA decodes untrusted video files with OpenCV's bundled FFmpeg, so keep the image rebuilt with current pins.
- **Bank size:** a banked video adds about one item per second of distinct content (a 3 second clip gave about 3 frames, a 15 second one about 15), each with a 4 KB embedding.

## Settings

On HMA (the `hma` service), all optional:

| Variable                          | Default    | What it does                                                                                                                                                                                                                                                                                               |
| --------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HMA_VIDEO_MAX_BYTES`             | 104857600  | Largest video HMA downloads or accepts, in bytes (100 MiB). Larger ones are refused.                                                                                                                                                                                                                       |
| `HMA_VIDEO_MAX_FRAMES`            | none       | Keep at most this many frames per video, spread evenly over its distinct content. Without it, every distinct frame is kept.                                                                                                                                                                                |
| `HMA_VIDEO_SCENE_DETECTOR`        | `adaptive` | How scene cuts are found: `adaptive`, `content`, or `none` (sample evenly).                                                                                                                                                                                                                                |
| `HMA_VIDEO_MAX_FRAME_GAP_SECONDS` | 1          | Longest gap between candidate frames within a scene.                                                                                                                                                                                                                                                       |
| `HMA_VIDEO_DEADLINE_SECONDS`      | 300        | Longest HMA works on one video (download and frame selection), checked between steps. Past it, HMA answers 422 once it has the video (Coop does not retry) and 504 while still downloading (Coop retries). Keep it below Coop's `HMA_VIDEO_TIMEOUT_MS` / 1000 with some margin, so Coop gets HMA's answer. |
| Other `HMA_VIDEO_*`               | measured   | Scene, junk and duplicate thresholds, listed in `hma/clip/video/`. The defaults come from the [evaluation](https://github.com/UMass-Rescue/2025-project-roost-evaluation/blob/main/hma/video/docs/FRAME_SELECTION.md); change them only with a reason.                                                     |

`hma/clip/docker-compose.clip.yaml` passes `HMA_VIDEO_MAX_BYTES` and `HMA_VIDEO_MAX_FRAMES` through from your shell. `HMA_ALLOWED_HOSTNAMES` applies to video URLs too, and for videos it is checked again on every redirect. When it is empty, HMA fetches videos only from public addresses: it refuses private, loopback and link-local ones (including cloud metadata at 169.254.169.254), checked on every connection it actually makes, redirects included. Hosts in the list are trusted, so a video host on your own network must be listed. Image URLs do not have this check yet.

On Coop, in `server/.env`:

| Variable                | Default | What it does                                                                                                                                                                                                                                |
| ----------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HMA_VIDEO_TIMEOUT_MS`  | 330000  | How long Coop waits for HMA to select a video's frames (or bank a video) before giving up, in ms, counted from when HMA gets the video. 30 s more than HMA's deadline, so a video that is too slow fails for good instead of being retried. |
| `HMA_VIDEO_CONCURRENCY` | 2       | Videos this Coop server sends to HMA at once, across all rules and items; the rest wait their turn. See below.                                                                                                                              |

### How many videos at once

Each video keeps HMA's CPU busy, so running more at once mostly makes them compete. Eight one-minute 640x360 videos, sent to an HMA with 12 CPUs (Apple M2 Max, CPU only):

| At once | Whole batch | Each video (median) | HMA memory |
| ------- | ----------- | ------------------- | ---------- |
| 1       | 51 s        | 6 s                 | 2.8 GiB    |
| 2       | 31 s        | 8 s                 | 3.1 GiB    |
| 4       | 23 s        | 11 s                | 3.3 GiB    |
| 8       | 26 s        | 26 s                | 3.9 GiB    |

A good value is about one per three CPU cores of HMA; the default of 2 suits a small CPU-only HMA. The limit is per Coop server, so with several servers, divide HMA's capacity between them. Videos that wait are not slowed by HMA in the meantime, but a busy deployment acts on video rules later.

## Use it in rules

1. Add videos to a bank with the seed script (below). Images in the same bank are matched too.
2. In a rule on an item type with a **Video** field, add a condition with the signal **Video similarity (CLIP)**, pick one or more banks, and compare the score with a threshold between 0 and 1, such as 0.5. A lower threshold catches more heavily edited copies and more footage that is only similar.

Things to know:

- **No match scores 0,** and so does a video whose frames are all junk. A video HMA cannot use (not a video, missing at its URL, an unsafe URL, over the size limit, or too slow to process within HMA's deadline) is an error for that condition, with HMA's reason, and is not retried. Failures that may pass, such as the video's server being down or slow, are retried by the rule engine.
- **A field with several videos passes if any of them passes,** and the details show the first video that did. Each video is checked, so it costs one check per video.
- **Only Video fields can use it.** Media fields that hold videos cannot yet be used by any image or video signal.
- **Flat graphics may lose frames.** The junk filter was tuned on camera footage, so cartoons, slides and screen recordings can have frames dropped as "colour bars".

## Add videos to a bank

Create the bank under Automated Enforcement, Matching Banks. Then, from `server/`:

```bash
pnpm run seed-video-bank --org <orgId> --bank "<bank name>" --dir <directory of videos> [--dry-run]
```

It adds every `.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`, `.avi` and `.flv` file directly inside the directory, one at a time, and prints the number of frames banked for each. A video is banked whole or not at all; one with no usable frames is reported and skipped. Like `seed-clip-bank`, it reads `server/.env` (`HMA_SERVICE_URL`, `HMA_CLIP_ENABLED`), and running it twice adds the videos twice.

## Check that it works

From the repository root, with HMA running:

```bash
hma/clip/smoke-test.sh
```

Besides the image checks, it sends `hma/clip/fixtures/video/scenes.avi` to `/v/frames` and expects 3 frames, with the black second dropped and the first frame matching the bank's image. It then banks the video with `/v/bank` and checks the metadata HMA stores with each frame.

The frame selection's unit tests run inside the image:

```bash
docker run --rm -v "$PWD/hma/clip:/src:ro" -w /src -e PYTHONPATH=/app \
  --entrypoint sh coop-hma-clip -c 'pip install -q pytest && python -m pytest -q video/tests'
```

## Test it through the Coop UI

This follows the [image walkthrough](hma-clip.md#test-it-through-the-coop-ui); see it for the API key, finding your organization id, and serving fixtures. It uses `hma/clip/fixtures/video/`: `scenes.avi` (7 seconds: a house, a black second, a tower, coloured dots) goes into the bank, and `scenes-trimmed.avi` (the same video with its first 1.4 seconds cut, shrunk and re-encoded) is submitted.

Before you start, make sure the database is migrated (`docker compose run --rm migrations`; a "column ... does not exist" error in the UI means it is not), and that submitted items are processed: in a local setup without a worker, start the server with `ITEM_QUEUE_TRAFFIC_PERCENTAGE=0`, or items sent to the queue are never processed.

1. **Bank.** Create a hash bank named `Video UI test`. From `server/`, add the video:

   ```bash
   mkdir -p /tmp/video-bank && cp ../hma/clip/fixtures/video/scenes.avi /tmp/video-bank/
   pnpm run seed-video-bank --org <orgId> --bank "Video UI test" --dir /tmp/video-bank
   ```

   Expected: `scenes.avi  added (3 frames, content id 69f50972fce5...)`. Wait about 3 minutes for HMA to index the bank.

2. **Item type.** Create a Content item type `video_ui_test` with one field `video` of type **Video**, and note its id.
3. **Rule.** Create a Live rule on `video_ui_test`: on the `video` field, signal **Video similarity (CLIP)**, bank `Video UI test`, **is greater than or equal to** `0.3`, action **Enqueue Item to Manual Review**. Wait about 30 seconds after saving.
4. **Submit** the trimmed copy, serving `hma/clip/fixtures/video` on port 8765 as in the image walkthrough. The host must be reachable from the HMA container, such as `host.docker.internal`. HMA only fetches videos from internal hosts that are listed, so start it with that host allowed (Compose passes the variable from your shell):

   ```bash
   HMA_ALLOWED_HOSTNAMES=host.docker.internal docker compose -f docker-compose.yaml -f hma/clip/docker-compose.clip.yaml up -d hma
   ```

   Then submit:

   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8080/api/v1/items/async/ \
     -H "X-API-KEY: <your key>" -H 'Content-Type: application/json' \
     -d '{"items":[{"id":"video-ui-1","typeId":"<item type id>","data":{"video":"http://<video host>:8765/scenes-trimmed.avi"}}]}'
   ```

5. **Check.** After up to a minute, `video-ui-1` is in the review queue. In **Item Investigation**, search for `video-ui-1`, then click the `Video UI test rule` row in the **Results** table to open its rule result. The condition shows **Score: 0.657** (about 0.66) next to the signal and, under the bank, **Best match** `scenes.avi`, `Video UI test · 3 matching frames`, and a table of times: submitted `0:00`, `0:01`, `0:03` against banked `0:00`, `0:03`, `0:05`, since the copy starts 1.4 seconds later. Scores differ by a few hundredths between machines.

   The video itself shows "unable to play": browsers do not play the fixtures' MJPG `.avi` format, and often cannot resolve `host.docker.internal` either. This does not affect matching.

To clean up, set the rule to Draft or delete it, and delete the bank and the item type.

## How it's built

The video code is in `hma/clip/video/`, copied into the CLIP image and registered through HMA's `APP_HOOK` as `/v/frames` (key frames with embeddings) and `/v/bank/<bank>` (bank a video). It uses OpenCV (`opencv-python-headless`, Apache-2.0) to decode and [PySceneDetect](https://github.com/Breakthrough/PySceneDetect) (BSD-3) for scene cuts, both pinned in the Dockerfile, and the CLIP model HMA already loads. Banking uses HMA's internal bank storage functions, since HMA's own routes cannot store metadata with a precomputed hash; a unit test checks their signatures against the pinned HMA. Video downloads go through `safe_fetch.py`, which checks the address of each connection before sending anything. On the Coop side, `server/services/hmaService/videoMatching.ts` does the lookups and scoring (and caches each banked frame's metadata for an hour, as it never changes), and `VideoClipMatch.ts` is the signal.

## See also

- [HMA with CLIP](hma-clip.md)
- [Hasher-Matcher-Actioner (HMA)](hma.md)
