# Private hash banks (redacted hashing)

A hash bank stores hashes of known images. Semantic hashes, such as the [CLIP](hma-clip.md) embedding, may latently retain personally identifying details, such as faces, which can potentially be recovered using [un-CLIPing techniques](https://github.com/Stability-AI/stablediffusion/blob/main/doc/UNCLIP.MD). A **private** bank holds only hashes of images in which faces, tattoos and text are blacked out first, so it retains less identifying information and is safer to store and to share.

Private hashing requires Coop's HMA image with CLIP (`hma/clip/`), which a deployment builds only when it uses CLIP matching. It remains disabled until an operator sets `HMA_PRIVACY_ENABLED` in Coop. Once it is enabled, each organization designates individual banks as private. Plain banks, and the hashes HMA computes through `/h/hash`, are unchanged.

## How it works

1. **Redaction.** [CLIPSeg](https://huggingface.co/CIDAS/clipseg-rd64-refined), a model that locates the regions of an image that match a text prompt, scores every pixel against the prompts "face", "tattoo" and "text". Every pixel whose score exceeds a threshold for any prompt is set to black. The resulting mask is dilated by a few pixels and its edges are feathered (see [Settings](#settings)).
2. **Hashing.** HMA hashes the redacted image with every photo signal type it has enabled (PDQ and CLIP), in the same way that `/h/hash` hashes a photo.
3. **Banking.** HMA adds the hashes to the bank as a single item and records the redaction settings in the item's metadata under `privacy_protocol`, which identifies how each item was produced.

A redacted image hashes differently from its original, so images added to a private bank and images checked against it must both be redacted. Coop therefore keeps the two kinds of hash separate: plain hashes are compared only with plain banks, and private hashes only with private banks. An organization with both kinds of bank receives both kinds of hash for each submitted image.

If redaction fails, HMA returns an error and hashes nothing. It never falls back to hashing the original image.

## Build and run

Private hashing is part of the HMA image with CLIP. Build and run that image as described in [HMA with CLIP](hma-clip.md#build-and-run). The CLIPSeg model is downloaded at a pinned revision during the image build, so the running container does not need network access to obtain it.

| Resource | Guidance                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disk     | CLIPSeg adds approximately 0.6 GB, for an image of approximately 4.5 GB.                                                                                          |
| Memory   | With both models loaded, one CPU container used approximately 2.3 GiB (Docker Desktop on Apple silicon). Allocate at least 4 GiB, as for CLIP.                    |
| Time     | Redaction adds approximately 0.9 seconds per image on CPU (Apple M2 Max). The model loads on the first private request, which adds a few seconds to that request. |

## Turn it on in Coop

Run HMA with the CLIP image and configure Coop to use it, with `HMA_CLIP_ENABLED=true`, as described in [HMA with CLIP](hma-clip.md#point-coop-at-it). Then add the following line to `server/.env` and restart the Coop server:

```bash
HMA_PRIVACY_ENABLED=true
```

The Coop server refuses to start when `HMA_PRIVACY_ENABLED` is set and `HMA_CLIP_ENABLED` is not, because only the CLIP image supports private hashing. Set the variable in `server/.env`, not only in the environment of the command that starts the server, because the seed script (below) reads the same file.

## Create a private bank

Open **Automated Enforcement, Matching Banks** and create a hash bank. When private hashing is enabled, the form shows a **Private Bank** switch. Turn it on and save.

- **The private setting is fixed at creation.** It cannot be changed after the bank is created, because the hashes already in the bank would no longer correspond to it.
- **A private bank cannot be connected to an exchange.** An exchange supplies hashes rather than images, so there is no image to redact. The form disables each option while the other is selected.

The bank list tags private banks **Private**, and the bank pickers in the rule builder and in routing rules mark them "(private)".

## Add images to a private bank

Use the seed script described in [Add images to a bank](hma-clip.md#add-images-to-a-bank). Coop adds images to a private bank only through HMA's private route (`/p/bank`, see [The routes](#the-routes)) and only as uploaded photos, so a private bank contains only hashes of redacted images. The first line of the script's output states that the bank is private:

```
Bank "Private test" (COOP_..._PRIVATE_TEST), private: images are redacted before hashing
  rose-tattoo.jpg  added (HMA content id 37)
1 added, 0 failed
```

In every bank, the script stores each image's SHA-256 digest as the item's `content_id`. In a plain bank it also stores the file's name. In a private bank it leaves the file name out, because a file name can identify the people in the image, and it uploads the image to HMA under a generic name (`image.jpg`); pass `--include-file-names` to store the names. To trace a private match to its source file, read the matched item's metadata with HMA's `GET /c/bank/<bank>/content/<id>` and compare its `content_id` with the SHA-256 digests of the original images (for example, `shasum -a 256 <file>`).

If `HMA_PRIVACY_ENABLED` is not set in `server/.env`, the script still adds the images and prints a note, because Coop does not check submitted images against private banks until the setting is enabled.

## How submitted images are hashed

When an organization has at least one private bank, Coop sends each submitted image to HMA twice, in parallel: once to `/h/hash` for the plain hashes and once to `/p/hash` for the private hashes. Coop stores the private hashes with the item, alongside the plain hashes, under separate keys:

```json
{
  "url": "https://example.com/a.jpg",
  "hashes": { "pdq": "…" },
  "embeddings": { "clip_float": "…" },
  "privateHashes": { "pdq": "…" },
  "privateEmbeddings": { "clip_float": "…" },
  "matchedBanks": ["Private test"]
}
```

Plain hashes are compared only with plain banks, and private hashes only with private banks. `matchedBanks` lists the banks that either kind matched exactly. This has four consequences:

- **Private hashing adds latency.** Redaction adds approximately 0.9 seconds per image on CPU (see [Build and run](#build-and-run)), and the submission request waits for it to complete. Organizations without a private bank are unaffected.
- **Failures fail closed.** If private hashing still fails after its retries, the image receives no private hashes. Coop never substitutes hashes of the unredacted image.
- **Private hashes are excluded from NCMEC reports.** They are stored separately from `hashes`, which NCMEC reports include. Like CLIP embeddings, they are stored with the item and sent to the review console with each review job.
- **Clients cannot supply private hashes.** Coop removes any `privateHashes` or `privateEmbeddings` field from a submission and stores only the values HMA returns.

## Use it in rules

Private banks can be selected in every image bank signal: **Image matches hash bank**, **Image does not match hash bank** and **Image similarity (CLIP)**. A single condition can include both plain and private banks; Coop checks each bank with the corresponding kind of hash.

If a condition selects a private bank and the image has no private hashes, the signal returns the error "This image has no private hashes", and the condition evaluates to unknown rather than to a match or a non-match. This applies to images submitted before the organization created its first private bank, to images whose private hashing failed, and to all images while `HMA_PRIVACY_ENABLED` is unset. It is most significant for **Image does not match hash bank**: an image that could not be checked is never reported as a non-match.

## Turn it off

Unset `HMA_PRIVACY_ENABLED` and restart the Coop server. Coop then stops hashing images privately, the form no longer shows the **Private Bank** switch, and rules that select a private bank return "This image has no private hashes" for every new image. Move such rules to Draft before turning private hashing off. Nothing is deleted: private banks, their contents in HMA, and the private hashes already stored with items are retained.

## The routes

Both routes accept the image as a `url` parameter or as a `photo` file upload, as HMA's `/h/hash` does. URLs must pass HMA's URL checks, including the `HMA_ALLOWED_HOSTNAMES` allowlist, at every redirect. The size limit is HMA's `MAX_REMOTE_FILE_SIZE` (100 MB by default).

**Hash privately:** `GET` or `POST /p/hash` returns the hashes of the redacted image, in the same format as `/h/hash`.

```bash
curl -F "photo=@hma/clip/fixtures/privacy/rose-tattoo.jpg" http://localhost:9876/p/hash
# {"clip_float": "...", "pdq": "..."}
```

**Add to a bank privately:** `POST /p/bank/<bank>` responds in the same format as `POST /c/bank/<bank>/content`. It accepts the same optional `metadata` field and adds `privacy_protocol` to its `json`.

```bash
curl -X POST -F "photo=@hma/clip/fixtures/privacy/rose-tattoo.jpg" \
  -F 'metadata={"content_id": "rose-tattoo-1"}' \
  http://localhost:9876/p/bank/MY_PRIVATE_BANK
# {"id": 42, "signals": {"clip_float": "...", "pdq": "..."}}
```

Errors are returned as JSON, `{"message": "..."}`. A 500 response carries only a generic message, never the error's details:

| Status   | Meaning                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------- |
| 400      | No image, more than one image, an unreadable file, an unsafe URL, or a URL that returned a 4xx status    |
| 404      | The bank does not exist (`/p/bank` only)                                                                 |
| 413      | The image exceeds the size limit or the pixel limit                                                      |
| 500      | Redaction or hashing failed; nothing was hashed or banked                                                |
| 502, 504 | The URL's server returned an error, the connection failed, or the request timed out; a retry may succeed |

## Settings

The defaults were chosen through internal testing on a variety of images. They can be tuned to suit an organization's own images. Tune them before a bank is filled, because hashes produced with different settings do not match each other reliably, and use a single configuration for the lifetime of a bank.

| Variable                     | Default | Meaning                                                                                                                       |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `HMA_PRIVACY_THRESHOLD`      | `0.3`   | A pixel is blacked out when its score for any prompt exceeds this value (0 to 1). A lower value blacks out more of the image. |
| `HMA_PRIVACY_DILATE_PIXELS`  | `5`     | Extends the blacked-out area by this many pixels.                                                                             |
| `HMA_PRIVACY_FEATHER_RADIUS` | `5`     | Blur radius applied to the edge of the blacked-out area.                                                                      |

An empty variable selects the default; an invalid value prevents HMA from starting and produces an error that names the variable. The compose override (`hma/clip/docker-compose.clip.yaml`) passes all three variables to the container. With the default settings, items record `privacy_protocol` as `clipseg-blackout-v1:face,tattoo,text`. With any other setting, the values are appended, for example `clipseg-blackout-v1:face,tattoo,text;threshold=0.2,dilate=5,feather=5`.

## Limitations

- **Redaction is best-effort.** On the test photo, the default settings black out the sailor's face and his rose tattoo and leave the rest of the image unchanged. On other photos they missed a face seen in profile and some tattoos on a heavily tattooed body. They can also black out regions that are none of the three, such as a cap, or the sun in the test drawing.
- **Private matches are less precise.** Redaction does not fall in exactly the same place on two copies of an image. Resized copies of the test photo, 400 to 512 pixels wide, are at a CLIP distance of approximately 0.02 to 0.06 from the original when both are redacted, compared with under 0.01 without redaction. Copies 320 pixels wide or smaller are at more than 0.10 and do not match. CLIP's match threshold is 0.10, so modified copies match a private bank less often than a plain bank, particularly when much of the image is blacked out.
- **PDQ still distinguishes copies.** The redacted resized copy is 6 bits from the redacted original (PDQ matches at up to 31 bits), compared with 122 bits for the unrelated test drawing. The plain and private hashes of the same image differ by 60 bits or more, so they never match each other. An image that is almost entirely blacked out receives no PDQ hash, because PDQ does not hash images with too little detail; only CLIP can compare it.
- **Exchange hashes cannot be private.** Banks populated from an exchange receive hashes rather than images, so their content cannot be redacted.
- **HMA does not know which banks are private.** Coop adds to a private bank only through `/p/bank`, but HMA's own `/c/bank/<bank>/content` route accepts an unredacted image for any bank. Restrict network access to HMA to Coop, as for any HMA deployment.

## Check that it works

### HMA

The CLIP smoke test also tests private hashing. With HMA running on `localhost:9876`:

```bash
hma/clip/smoke-test.sh
```

After the CLIP checks, the script adds `hma/clip/fixtures/privacy/rose-tattoo.jpg` to a temporary bank through `/p/bank`. It then looks up a resized copy hashed through `/p/hash`, which must match with a score of at least 0.93 (the observed score is approximately 0.99), and the same copy hashed through `/h/hash`, which must not match. The script prints each command and a results table, exits with a nonzero status on failure, and deletes its temporary banks.

The unit tests run inside the image. From the repository root:

```bash
docker run --rm -v "$PWD/hma/clip:/src:ro" -w /src -e PYTHONPATH=/app/omm_base:/app \
  --entrypoint sh <your HMA CLIP image> -c 'pip install -q pytest && python -m pytest -q privacy/tests'
```

The test images are generated by `hma/clip/fixtures/generate.py`, which documents the source of each. The tattoo photo is a public domain U.S. Navy photograph.

### Through the Coop UI

This procedure follows [Test it through the Coop UI](hma-clip.md#test-it-through-the-coop-ui) in the CLIP guide, using a private bank and the privacy fixtures in `hma/clip/fixtures/privacy/`. For any step not described here, follow the CLIP guide.

1. **Prerequisites.** Complete the setup in the CLIP guide, and also set `HMA_PRIVACY_ENABLED=true` in `server/.env` ([Turn it on in Coop](#turn-it-on-in-coop)).
2. **Create a bank** named `Private test` with the **Private Bank** switch on. The bank list shows it with the **Private** tag.
3. **Add the photo to the bank.** The fixture directory contains other images, so copy `rose-tattoo.jpg` into a directory of its own, then run the seed script from `server/`:

   ```bash
   mkdir -p /tmp/private-bank && cp ../hma/clip/fixtures/privacy/rose-tattoo.jpg /tmp/private-bank/
   pnpm run seed-clip-bank --org <orgId> --bank "Private test" --dir /tmp/private-bank
   ```

   The output states that the bank is private (see [Add images to a private bank](#add-images-to-a-private-bank)). Wait until HMA has indexed the bank, using the loop in the CLIP guide with two changes: hash the probe with `/p/hash` instead of `/h/hash`, and use `hma/clip/fixtures/privacy/rose-tattoo-resized.jpg` as the probe.

4. **Create an item type** `privacy_ui_test` with one **Image** field named `image`.
5. **Create a rule** on the `image` field with **Image similarity (CLIP)**, **is greater than or equal to 0.95**, and the bank `Private test`, which the picker shows as "Private test (private)". Set the action to **Enqueue Item to Manual Review**, set the rule to **Live**, and confirm that a review queue exists.
6. **Submit two images**, served from `hma/clip/fixtures/privacy/` as in the CLIP guide (for example `python3 -m http.server 8765 --bind 0.0.0.0 --directory hma/clip/fixtures/privacy`): `rose-tattoo-resized.jpg`, a smaller copy of the bank photo, and `sign.jpg`, an unrelated drawing. Use the CLIP guide's loop with `for NAME in rose-tattoo-resized sign` and item ids such as `privacy-ui-$NAME-$RUN`. The file server logs two requests per image, one for each kind of hashing.
7. **Check the result.** Only `privacy-ui-rose-tattoo-resized-1` appears in the queue. Its private embedding scores approximately 0.99 against the bank (0.991 when this guide was last verified); the sign does not match.

To clean up, delete the rule, the item type and the bank in the UI.

## See also

- [HMA with CLIP](hma-clip.md)
- [Hasher-Matcher-Actioner (HMA)](hma.md)
