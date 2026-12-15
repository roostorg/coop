# Private hash banks (redacted CLIP embeddings)

Private hash banks are intended to be shared between trusted organizations. Each organization that receives a bank can match its images against the bank's hashes, which expands its image matching, while the redaction of the banked images protects the identities of the people depicted in them.

A hash bank stores hashes of known images. Semantic hashes, such as the [CLIP](hma-clip.md) embedding, may latently retain personally identifying details, such as faces, which can potentially be recovered using [un-CLIPing techniques](https://github.com/Stability-AI/stablediffusion/blob/main/doc/UNCLIP.MD). In a **private** bank, every CLIP embedding is computed from a copy of the image in which faces, tattoos and text are blacked out, so the bank retains less identifying information and is safer to store and to share. Its PDQ hashes are computed from the original images: PDQ retains no recoverable identifying detail, and the original's PDQ hash lets a private bank match exact copies as a plain bank does.

Private hashing requires Coop's HMA image with CLIP (`hma/clip/`), which a deployment builds only when it uses CLIP matching. It remains disabled until an operator sets `HMA_PRIVACY_ENABLED` in Coop. Once it is enabled, each organization designates individual banks as private. Plain banks, and the hashes HMA computes through `/h/hash`, are unchanged.

## How it works

1. **Redaction.** [CLIPSeg](https://huggingface.co/CIDAS/clipseg-rd64-refined), a model that locates the regions of an image that match a text prompt, scores every pixel against the prompts "face", "tattoo" and "text". Every pixel whose score exceeds a threshold for any prompt is set to black. The resulting mask is dilated by a few pixels and its edges are feathered (see [Settings](#settings)).
2. **Hashing.** HMA computes the CLIP embedding from the redacted image. It computes every other photo signal type it has enabled, such as PDQ, from the original image, in the same way that `/h/hash` computes them.
3. **Banking.** HMA adds the hashes to the bank as a single item. The item's metadata records the redaction settings under `privacy_protocol` and the redacted signal types under `privacy_redacted_signals`.

A redacted image has a different CLIP embedding from its original, so images added to a private bank and images compared with it must both be redacted before their embeddings are computed. When an organization has a private bank, Coop therefore stores two CLIP embeddings for each submitted image: the plain embedding is compared only with plain banks, and the private embedding only with private banks. PDQ hashes are computed from original images in both kinds of bank, so the image's plain PDQ hash is compared with every bank.

If redaction fails, HMA returns an error and computes no embedding. It never falls back to the embedding of the original image.

## Build and run

Private hashing is part of the HMA image with CLIP. Build and run that image as described in [HMA with CLIP](hma-clip.md#build-and-run). The CLIPSeg model is downloaded at a pinned revision during the image build, so the running container does not need network access to obtain it.

| Resource | Guidance                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disk     | CLIPSeg adds approximately 0.6 GB, for an image of approximately 4.5 GB.                                                                                                                                |
| Memory   | After the smoke test, with both models loaded, one CPU container used approximately 2.3 GiB (Docker Desktop on Apple silicon). Use varies with the images hashed. Allocate at least 4 GiB, as for CLIP. |
| Time     | Redaction adds approximately 0.9 seconds per image on CPU (Apple M2 Max). The model loads on the first private request, which adds its load time to that request.                                       |

## Turn it on in Coop

Run HMA with the CLIP image and configure Coop to use it, with `HMA_CLIP_ENABLED=true`, as described in [HMA with CLIP](hma-clip.md#point-coop-at-it). Then add the following line to `server/.env` and restart the Coop server:

```bash
HMA_PRIVACY_ENABLED=true
```

The Coop server refuses to start when `HMA_PRIVACY_ENABLED` is set and `HMA_CLIP_ENABLED` is not, because only the CLIP image supports private hashing. Set the variable in `server/.env`, not only in the environment of the command that starts the server, because the seed script (below) reads the same file.

## Create a private bank

Open **Automated Enforcement, Matching Banks** and create a hash bank. When private hashing is enabled, the form shows a **Private Bank** switch. Turn it on and save.

- **The private setting is fixed at creation.** It cannot be changed after the bank is created, because the embeddings already in the bank would no longer correspond to it.
- **A private bank cannot be connected to an exchange.** An exchange supplies hashes rather than images, so there is no image to redact. The form disables each option while the other is selected.

The bank list tags private banks **Private**, and the bank pickers in the rule builder and in routing rules mark them "(private)".

## Add images to a private bank

Use the seed script described in [Add images to a bank](hma-clip.md#add-images-to-a-bank). Coop adds images to a private bank only through HMA's private route (`/p/bank`, see [The routes](#the-routes)) and only as uploaded photos, so every CLIP embedding in a private bank is computed from a redacted image. The first line of the script's output states that the bank is private:

```
Bank "Private test" (COOP_..._PRIVATE_TEST), private: CLIP embeddings are computed from redacted images
  rose-tattoo.jpg  added (HMA content id 37)
1 added, 0 failed
```

In every bank, the script stores each image's SHA-256 digest as the item's `content_id`. In a plain bank it also stores the file's name. In a private bank it leaves the file name out, because a file name can identify the people in the image, and it uploads the image to HMA under a generic name: `image` followed by the original file extension, for example `image.jpg`. Pass `--include-file-names` to store the file names in a private bank. To trace a private match to its source file, read the matched item's metadata with HMA's `GET /c/bank/<bank>/content/<id>` and compare its `content_id` with the SHA-256 digests of the original images (for example, `shasum -a 256 <file>`).

If `HMA_PRIVACY_ENABLED` is not set in `server/.env`, the script still adds the images and prints a note, because Coop does not compare submitted images with private banks until the setting is enabled.

## How submitted images are hashed

When an organization has at least one private bank, Coop sends each submitted image to HMA twice, in parallel: once to `/h/hash` for the plain hashes and embedding, and once to `/p/hash` for the embedding of the redacted image. Coop stores the private embedding with the item, alongside the plain hashes, under its own key:

```json
{
  "url": "https://example.com/a.jpg",
  "hashes": { "pdq": "…" },
  "embeddings": { "clip_float": "…" },
  "privateEmbeddings": { "clip_float": "…" },
  "matchedBanks": ["Private test"]
}
```

The plain PDQ hash is compared with every bank, and `matchedBanks` lists the banks it matched exactly. The plain embedding is compared only with plain banks, and the private embedding only with private banks. This has four consequences:

- **Private hashing adds latency.** Redaction adds approximately 0.9 seconds per image on CPU (see [Build and run](#build-and-run)), and the submission request waits for it to complete. Organizations without a private bank are unaffected.
- **Failures fail closed.** If private hashing still fails after its retries, the image receives no private embedding. Coop never substitutes the embedding of the unredacted image.
- **The private embedding is excluded from NCMEC reports.** It is stored separately from `hashes`, which NCMEC reports include. Like the plain embedding, it is stored with the item and sent to the review console with each review job.
- **Clients cannot supply a private embedding.** Coop removes any `privateEmbeddings` field from a submission and stores only the value HMA returns.

## Use it in rules

Private banks can be selected in every image bank signal:

- **Image matches hash bank** and **Image does not match hash bank** compare the image's plain PDQ hash with private banks exactly as with plain banks, because both kinds of bank hold PDQ hashes of original images.
- **Image similarity (CLIP)** compares plain banks with the image's plain embedding and private banks with its private embedding. A single condition can include both kinds of bank.

If a CLIP condition selects a private bank and the image has no private embedding, the signal returns the error "This image has no private embedding", and the condition evaluates to unknown rather than to a match or a non-match. This applies to images submitted before the organization created its first private bank, to images whose private hashing failed, and to images submitted while `HMA_PRIVACY_ENABLED` is unset.

## Turn it off

Unset `HMA_PRIVACY_ENABLED` and restart the Coop server. Coop then stops computing private embeddings, the form no longer shows the **Private Bank** switch, and **Image similarity (CLIP)** rules that select a private bank return "This image has no private embedding" for every new image. Move such rules to Draft before turning private hashing off. Rules that use the exact-match signals continue to compare PDQ hashes with private banks. Nothing is deleted: private banks, their contents in HMA, and the private embeddings already stored with items are retained.

## The routes

Both routes accept the image as a `url` parameter or as a `photo` file upload, as HMA's `/h/hash` does. URLs must pass HMA's URL checks, including the `HMA_ALLOWED_HOSTNAMES` allowlist, at every redirect. The size limit is HMA's `MAX_REMOTE_FILE_SIZE` (100 MB by default).

**Compute a private embedding:** `GET` or `POST /p/hash` returns the CLIP embedding of the redacted image. It returns no PDQ hash; `/h/hash` returns the PDQ hash of the original.

```bash
curl -F "photo=@hma/clip/fixtures/privacy/rose-tattoo.jpg" http://localhost:9876/p/hash
# {"clip_float": "..."}
```

**Add to a bank privately:** `POST /p/bank/<bank>` adds the CLIP embedding of the redacted image and the other hashes of the original image, such as PDQ, as a single item. It responds in the same format as `POST /c/bank/<bank>/content`, accepts the same optional `metadata` field, and adds `privacy_protocol` and `privacy_redacted_signals` to its `json`.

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
| 500      | Redaction or hashing failed; nothing was returned or banked                                              |
| 502, 504 | The URL's server returned an error, the connection failed, or the request timed out; a retry may succeed |

## Settings

The defaults were chosen through internal testing on a variety of images. They can be tuned to suit an organization's own images. Tune them before a bank is filled, because embeddings produced with different settings do not match each other reliably, and use a single configuration for the lifetime of a bank.

| Variable                     | Default | Meaning                                                                                                                                               |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HMA_PRIVACY_THRESHOLD`      | `0.3`   | A pixel is blacked out when its score for any prompt exceeds this value (greater than 0 and less than 1). A lower value blacks out more of the image. |
| `HMA_PRIVACY_DILATE_PIXELS`  | `5`     | Extends the blacked-out area by this many pixels.                                                                                                     |
| `HMA_PRIVACY_FEATHER_RADIUS` | `5`     | Blur radius applied to the edge of the blacked-out area.                                                                                              |

An empty variable selects the default; an invalid value prevents HMA from starting and produces an error that names the variable. The compose override (`hma/clip/docker-compose.clip.yaml`) passes all three variables to the container. With the default settings, items record `privacy_protocol` as `clipseg-blackout-v1:face,tattoo,text`. With any other setting, the values are appended, for example `clipseg-blackout-v1:face,tattoo,text;threshold=0.2,dilate=5,feather=5`. Items record `privacy_redacted_signals` as `["clip_float"]`.

## Limitations

- **Redaction is best-effort.** On the test photo, the default settings black out the sailor's face and the rose tattoo and leave the rest of the image unchanged. On other photos they missed a face seen in profile and some tattoos on a heavily tattooed body. They can also black out regions that are none of the three, such as a cap, or the sun in the test drawing.
- **CLIP matches against a private bank are less precise.** Redaction does not fall in exactly the same place on two copies of an image. Resized copies of the test photo, 400 to 512 pixels wide, are at a CLIP distance of approximately 0.02 to 0.06 from the original when both are redacted, compared with under 0.01 without redaction. Copies 320 pixels wide or smaller are at more than 0.10 and do not match. CLIP's match threshold is 0.10, so modified copies match a private bank by CLIP less often than a plain bank, particularly when much of the image is blacked out.
- **Exact matching is unaffected.** A private bank's PDQ hashes are of the original images, so it matches exact and near-exact copies as a plain bank does. The resized test photo is 10 bits from the original (PDQ matches at up to 31 bits), compared with 118 bits for the unrelated test drawing.
- **Exchange hashes cannot be private.** Banks populated from an exchange receive hashes rather than images, so their content cannot be redacted.
- **HMA does not know which banks are private.** Coop adds to a private bank only through `/p/bank`, but HMA's own `/c/bank/<bank>/content` route accepts an image for any bank and computes its embedding without redaction. Restrict network access to HMA to Coop, as for any HMA deployment.

## Check that it works

### HMA

The CLIP smoke test also tests private hashing. With HMA running on `localhost:9876`:

```bash
hma/clip/smoke-test.sh
```

After the CLIP checks, the script adds `hma/clip/fixtures/privacy/rose-tattoo.jpg` to a temporary bank through `/p/bank`. It then looks up three hashes of a resized copy in that bank: the embedding from `/p/hash`, which must match with a score of at least 0.93 (the observed score is approximately 0.99); the embedding from `/h/hash`, which must not match; and the PDQ hash from `/h/hash`, which must match. The script prints each command and a results table, exits with a nonzero status on failure, and deletes its temporary banks.

The unit tests run inside the image. From the repository root:

```bash
docker run --rm -v "$PWD/hma/clip:/src:ro" -w /src -e PYTHONPATH=/app/omm_base:/app \
  --entrypoint sh <HMA CLIP image> -c 'pip install -q pytest && python -m pytest -q privacy/tests'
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

   The output states that the bank is private (see [Add images to a private bank](#add-images-to-a-private-bank)). Wait until HMA has indexed the bank, using the loop in the CLIP guide with two changes: compute the probe's embedding with `/p/hash` instead of `/h/hash`, and use `hma/clip/fixtures/privacy/rose-tattoo-resized.jpg` as the probe.

4. **Create an item type** `privacy_ui_test` with one **Image** field named `image`.
5. **Create a rule** on the `image` field with **Image similarity (CLIP)**, **is greater than or equal to 0.95**, and the bank `Private test`, which the picker shows as "Private test (private)". Set the action to **Enqueue Item to Manual Review**, set the rule to **Live**, and confirm that a review queue exists.
6. **Submit two images**, served from `hma/clip/fixtures/privacy/` as in the CLIP guide (for example `python3 -m http.server 8765 --bind 0.0.0.0 --directory hma/clip/fixtures/privacy`): `rose-tattoo-resized.jpg`, a smaller copy of the bank photo, and `sign.jpg`, an unrelated drawing. Use the CLIP guide's loop with `for NAME in rose-tattoo-resized sign` and item ids such as `privacy-ui-$NAME-$RUN`. The file server logs two requests per image, one for each kind of hashing.
7. **Check the result.** Only the `rose-tattoo-resized` item (for example `privacy-ui-rose-tattoo-resized-1`) appears in the queue. Its private embedding scores approximately 0.99 against the bank (0.991 when this guide was last verified); the sign does not match.

To clean up, delete the rule, the item type and the bank in the UI.

## See also

- [HMA with CLIP](hma-clip.md)
- [Hasher-Matcher-Actioner (HMA)](hma.md)
