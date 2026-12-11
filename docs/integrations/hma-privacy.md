# Private hash banks (redacted hashing)

A hash bank holds hashes of known images. Semantic hashes such as the [CLIP](hma-clip.md) embedding keep much of what an image shows, so a bank of them can carry identifying details, such as faces, tattoos and text, that the bank is not meant to match. A **private** bank holds only hashes of images in which those details were blacked out first, so it is safer to store and to share.

Private hashing runs in the optional HMA image with CLIP (`hma/clip/`), and an operator turns it on in Coop. An organization then chooses, bank by bank, which banks are private. It does not change anything else: plain banks, and the hashes HMA computes through `/h/hash`, stay exactly as they are.

## How it works

1. **Redaction.** [CLIPSeg](https://huggingface.co/CIDAS/clipseg-rd64-refined) (a model that finds the parts of an image that match a text prompt) scores every pixel for "face", "tattoo" and "text". Pixels that score above a threshold for any of them are filled with black. The mask is widened a little and its edges are softened. The method and its default settings follow the image anonymizer in [RescueBox](https://github.com/UMass-Rescue/RescueBox), which is based on Bissias, Bagdasarian and Levine, ["Contrastive Privacy: A Semantic Approach to Measuring Privacy of AI-based Sanitization"](https://arxiv.org/abs/2605.02977) (2026).
2. **Hashing.** The redacted image is hashed with every photo signal HMA has enabled (PDQ and CLIP), exactly as `/h/hash` hashes a photo.
3. **Banking.** The hashes are added to the bank as one item. The item's metadata records the redaction settings under `privacy_protocol`, so you can see how each item was made.

Images added to a private bank and images checked against it must both go through redaction, because a redacted image hashes differently from the original. So the two kinds of hash are kept apart: plain hashes are looked up only in plain banks and private hashes only in private banks, and an organization with both kinds of bank gets both hashes for each submitted image.

If redaction fails, HMA answers with an error and hashes nothing. It never falls back to hashing the original image.

## Build and run

Private hashing is part of the HMA image with CLIP. Build and run that image as described in [HMA with CLIP](hma-clip.md#build-and-run). The CLIPSeg model is downloaded at a pinned revision while the image is built, so the running container needs no network access for it.

| Resource | Guidance                                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disk     | CLIPSeg adds about 0.6 GB, so the image is about 4.5 GB.                                                                                                            |
| Memory   | With both models loaded, one CPU container used about 2.3 GiB (Docker Desktop on Apple silicon). Plan for 4 GiB or more, as for CLIP.                               |
| Time     | Redaction takes about 0.9 seconds per image on CPU (Apple M2 Max), on top of hashing. The model loads on the first private request, which takes a few seconds more. |

## Turn it on in Coop

Run HMA with the CLIP image and point Coop at it, with `HMA_CLIP_ENABLED=true`, as described in [HMA with CLIP](hma-clip.md#point-coop-at-it). Then add this to `server/.env` and restart the Coop server:

```bash
HMA_PRIVACY_ENABLED=true
```

The Coop server does not start with `HMA_PRIVACY_ENABLED` set and `HMA_CLIP_ENABLED` unset, because only the CLIP image can hash privately. Set it in `server/.env`, not only on the command that starts the server: the seed script (below) reads the same file.

## Create a private bank

Go to **Automated Enforcement, Matching Banks** and create a hash bank. With privacy on, the form has a **Private Bank** switch. Turn it on and save.

- **Private is chosen once.** It cannot be turned on or off after the bank is created, because the hashes already in the bank would no longer fit.
- **A private bank cannot be connected to an exchange.** An exchange sends hashes, not images, so there is nothing to redact. The form disables one choice while the other is on.

Private banks are tagged **Private** in the bank list, and marked "(private)" in the bank pickers of the rule builder and of routing rules.

## Add images to a private bank

Use the seed script described in [Add images to a bank](hma-clip.md#add-images-to-a-bank). Coop adds images to a private bank only through HMA's private route (`/p/bank`, see [The routes](#the-routes)), and only as uploaded photos, so the bank only ever holds hashes of redacted images. The first line it prints says the bank is private:

```
Bank "Private test" (COOP_..._PRIVATE_TEST), private: images are redacted before hashing
  rose-tattoo.jpg  added (HMA content id 37)
1 added, 0 failed
```

For a plain bank the script also stores each file's name and SHA-256 with it. For a private bank it stores neither, because both identify the original image. To trace a private match back to a file, keep the script's output, which pairs each file with its HMA content id, with the original images.

If `HMA_PRIVACY_ENABLED` is not set in `server/.env`, it adds the images anyway and prints a note, since Coop would not yet check submitted images against them.

## How submitted images are hashed

When an organization has at least one private bank, Coop hashes each submitted image twice: once as usual and once privately, through HMA's `/p/hash`. The private hashes are stored with the item next to the plain ones, under their own names:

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

Plain hashes are only looked up in plain banks, and private hashes only in private banks; `matchedBanks` lists the banks either kind matched. Things to know:

- **Private hashing costs time.** Redaction adds about 0.9 seconds per image on a CPU (see [Build and run](#build-and-run)), and the submission request waits for it. Organizations without a private bank are not affected.
- **Failures fail closed.** If private hashing fails after its retries, the image gets no private hashes. It is never hashed unredacted in their place.
- **The private hashes stay out of NCMEC reports.** They are kept apart from `hashes`, which NCMEC reports include. Like CLIP embeddings, they are stored with the item and sent to the review console with a review job.
- **A client cannot supply private hashes.** Any `privateHashes` or `privateEmbeddings` in a submission is removed; only HMA's answer is stored.

## Use it in rules

Pick a private bank in any image bank signal: **Image matches hash bank**, **Image does not match hash bank** or **Image similarity (CLIP)**. A condition can mix plain and private banks; each is checked with the matching kind of hash.

If an image has no private hashes but the condition selects a private bank, the signal reports an error ("This image has no private hashes"), and the condition counts as unknown rather than as a match or a non-match. That happens for images submitted before the organization had a private bank, images whose private hashing failed, and every image while `HMA_PRIVACY_ENABLED` is off. It matters most for **Image does not match hash bank**: an image that could not be checked is never reported as not matching.

## Turning it off

Unset `HMA_PRIVACY_ENABLED` and restart the Coop server. Coop stops hashing images privately, the **Private Bank** switch disappears from the form, and rules that select a private bank report "This image has no private hashes" for new images, so move them to Draft first. Nothing is deleted: private banks, their contents in HMA, and the private hashes stored with items stay.

## The routes

Both routes take the image as a `url` parameter or as a `photo` file upload, the same as HMA's `/h/hash`. URLs must pass HMA's URL checks, including the `HMA_ALLOWED_HOSTNAMES` allowlist, at every redirect. The size limit is HMA's `MAX_REMOTE_FILE_SIZE` (100 MB by default).

**Hash privately**: `GET` or `POST /p/hash` answers like `/h/hash`, with the hashes of the redacted image.

```bash
curl -F "photo=@hma/clip/fixtures/privacy/rose-tattoo.jpg" http://localhost:9876/p/hash
# {"clip_float": "...", "pdq": "..."}
```

**Add to a bank privately**: `POST /p/bank/<bank>` answers like `POST /c/bank/<bank>/content`. It accepts the same optional `metadata` field and adds `privacy_protocol` to its `json`.

```bash
curl -X POST -F "photo=@hma/clip/fixtures/privacy/rose-tattoo.jpg" \
  -F 'metadata={"content_id": "rose-tattoo-1"}' \
  http://localhost:9876/p/bank/MY_PRIVATE_BANK
# {"id": 42, "signals": {"clip_float": "...", "pdq": "..."}}
```

Errors are JSON, `{"message": "..."}`. A 500 carries only a generic message, never the error's details:

| Status   | Meaning                                                                                |
| -------- | -------------------------------------------------------------------------------------- |
| 400      | No image, more than one, an unreadable file, an unsafe URL, or a URL that answered 4xx |
| 404      | The bank does not exist (`/p/bank` only)                                               |
| 413      | The image is over the size limit, or has too many pixels                               |
| 500      | Redaction or hashing failed; nothing was hashed or banked                              |
| 502, 504 | The URL's server failed, the connection broke, or it timed out; retrying may help      |

## Settings

The defaults are RescueBox's, which were chosen by testing on a wide variety of images. Change them only with a reason: hashes made with different settings do not match each other well, so keep one setting for the life of a bank.

| Variable                     | Default | Meaning                                                                                                      |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `HMA_PRIVACY_THRESHOLD`      | `0.3`   | A pixel is blacked out when its score for any prompt is above this (between 0 and 1). Lower blacks out more. |
| `HMA_PRIVACY_DILATE_PIXELS`  | `5`     | Widens the blacked-out area by this many pixels.                                                             |
| `HMA_PRIVACY_FEATHER_RADIUS` | `5`     | Blur radius that softens the edge of the blacked-out area.                                                   |

An empty variable keeps the default; an invalid one stops HMA from starting, with an error naming it. The compose override (`hma/clip/docker-compose.clip.yaml`) passes all three through. With the defaults, items record `privacy_protocol` as `clipseg-blackout-v1:face,tattoo,text`, as RescueBox does. With any other setting the values are added, for example `clipseg-blackout-v1:face,tattoo,text;threshold=0.2,dilate=5,feather=5`.

## What to expect

- **Redaction is best-effort.** On the test photo, the defaults black out the sailor's face and his rose tattoo and leave the rest untouched. On other photos they missed things: a face seen in profile, and some tattoos on a heavily tattooed body. They can also black out things that are none of the three, such as a cap, or the sun in the test drawing.
- **Private matches are looser.** Redaction does not land in exactly the same place on two copies of an image. Resized copies of the test photo, 400 to 512 pixels wide, are a CLIP distance of about 0.02 to 0.06 from the original when both are redacted, against under 0.01 without redaction; copies 320 pixels wide or smaller are over 0.10 and do not match. CLIP's match threshold is 0.10, so changed copies match a private bank less often than a plain one, especially when much of the image is blacked out.
- **PDQ still tells copies apart.** The redacted resized copy is 6 bits from the redacted original (PDQ matches up to 31), against 122 bits for the unrelated test drawing, and the plain and private hashes of one image are 60 or more bits apart, so they never match each other. An image that is almost entirely blacked out gets no PDQ hash, because PDQ does not hash flat images, so only CLIP can compare it.
- **Hashes from exchanges cannot be private.** Banks filled from an exchange receive hashes, not images, so their content cannot be redacted.
- **HMA does not know which banks are private.** Coop only adds to a private bank through `/p/bank`, but HMA's own `/c/bank/<bank>/content` route would still accept an unredacted image for any bank. Keep HMA reachable only by Coop, as for any HMA deployment.

## Check that it works

### HMA

The CLIP smoke test also checks private hashing. With HMA running on `localhost:9876`:

```bash
hma/clip/smoke-test.sh
```

After the CLIP checks, it adds `hma/clip/fixtures/privacy/rose-tattoo.jpg` to a temporary bank through `/p/bank`. It then looks up a resized copy hashed through `/p/hash`, which must match with a score of 0.93 or more (about 0.99), and the same copy hashed through `/h/hash`, which must not match. It prints each command and a table, exits nonzero on failure, and deletes its temporary banks.

The unit tests run in the image, from the repository root:

```bash
docker run --rm -v "$PWD/hma/clip:/src:ro" -w /src -e PYTHONPATH=/app/omm_base:/app \
  --entrypoint sh <your HMA CLIP image> -c 'pip install -q pytest && python -m pytest -q privacy/tests'
```

The test images are generated by `hma/clip/fixtures/generate.py`, which explains where each comes from. The tattoo photo is a public domain U.S. Navy photograph.

### Through the Coop UI

This follows [Test it through the Coop UI](hma-clip.md#test-it-through-the-coop-ui) in the CLIP guide, with a private bank and the privacy fixtures in `hma/clip/fixtures/privacy/`. Follow that guide for any step not spelled out here.

1. **Before you start.** Set up as in the CLIP guide, with `HMA_PRIVACY_ENABLED=true` also in `server/.env` ([Turn it on in Coop](#turn-it-on-in-coop)).
2. **Create a bank** named `Private test` with the **Private Bank** switch on. It appears in the bank list tagged **Private**.
3. **Add the photo to it.** Put `rose-tattoo.jpg` alone in a directory (the fixture directory has other images), then from `server/`:

   ```bash
   mkdir -p /tmp/private-bank && cp ../hma/clip/fixtures/privacy/rose-tattoo.jpg /tmp/private-bank/
   pnpm run seed-clip-bank --org <orgId> --bank "Private test" --dir /tmp/private-bank
   ```

   The output says the bank is private (see [Add images to a private bank](#add-images-to-a-private-bank)). Wait until HMA has indexed the bank, using the loop in the CLIP guide with two changes: hash the probe privately, with `/p/hash` in place of `/h/hash`, and use `hma/clip/fixtures/privacy/rose-tattoo-resized.jpg` as the probe.

4. **Create an item type** `privacy_ui_test` with one **Image** field named `image`.
5. **Create a rule** on the `image` field with **Image similarity (CLIP)**, **is greater than or equal to 0.95**, and the bank `Private test`, which the picker shows as "Private test (private)". Set the action to **Enqueue Item to Manual Review** and the rule to **Live**, and make sure a review queue exists.
6. **Submit two images**, served from `hma/clip/fixtures/privacy/` as in the CLIP guide (for example `python3 -m http.server 8765 --bind 0.0.0.0 --directory hma/clip/fixtures/privacy`): `rose-tattoo-resized.jpg`, a smaller copy of the bank photo, and `sign.jpg`, an unrelated drawing. Use the CLIP guide's loop with `for NAME in rose-tattoo-resized sign` and item ids such as `privacy-ui-$NAME-$RUN`. The file server logs two requests per image, one for each kind of hashing.
7. **Check the result.** Only `privacy-ui-rose-tattoo-resized-1` arrives in the queue. Its private copy scores about 0.99 against the bank (it was 0.991 when this guide was checked); the sign does not match.

To clean up, delete the rule, the item type and the bank in the UI.

## See also

- [HMA with CLIP](hma-clip.md)
- [Hasher-Matcher-Actioner (HMA)](hma.md)
