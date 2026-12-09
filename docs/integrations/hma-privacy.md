# Private hash banks (redacted hashing)

A hash bank holds hashes of known images. Semantic hashes such as the [CLIP](hma-clip.md) embedding keep much of what an image shows, so a bank of them can carry identifying details, such as faces, tattoos and text, that the bank is not meant to match. A **private** bank holds only hashes of images in which those details were blacked out first, so it is safer to store and to share.

Private hashing runs in the optional HMA image with CLIP (`hma/clip/`). It does not change how HMA hashes anything else: plain banks, and the hashes HMA computes through `/h/hash`, stay exactly as they are.

> [!NOTE]
> This page covers the HMA side: how images are redacted, the two HMA routes that hash and bank them privately, their settings, and how to check them.

## How it works

1. **Redaction.** [CLIPSeg](https://huggingface.co/CIDAS/clipseg-rd64-refined) (a model that finds the parts of an image that match a text prompt) scores every pixel for "face", "tattoo" and "text". Pixels that score above a threshold for any of them are filled with black. The mask is widened a little and its edges are softened. The method and its default settings follow the image anonymizer in [RescueBox](https://github.com/UMass-Rescue/RescueBox), which is based on Bissias, Bagdasarian and Levine, "Contrastive Privacy: A Semantic Approach to Measuring Privacy of AI-based Sanitization" (2026).
2. **Hashing.** The redacted image is hashed with every photo signal HMA has enabled (PDQ and CLIP), exactly as `/h/hash` hashes a photo.
3. **Banking.** The hashes are added to the bank as one item. The item's metadata records the redaction settings under `privacy_protocol`, so you can see how each item was made.

Images added to a private bank and images checked against it must both go through redaction, because a redacted image hashes differently from the original. A normally hashed image therefore does not match a private bank, and a privately hashed image does not match a plain bank.

If redaction fails, HMA answers with an error and hashes nothing. It never falls back to hashing the original image.

## Build and run

Private hashing is part of the HMA image with CLIP. Build and run that image as described in [HMA with CLIP](hma-clip.md#build-and-run). The CLIPSeg model is downloaded at a pinned revision while the image is built, so the running container needs no network access for it.

| Resource | Guidance                                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disk     | CLIPSeg adds about 0.6 GB, so the image is about 4.5 GB.                                                                                                            |
| Memory   | With both models loaded, one CPU container used about 2.3 GiB (Docker Desktop on Apple silicon). Plan for 4 GiB or more, as for CLIP.                               |
| Time     | Redaction takes about 0.9 seconds per image on CPU (Apple M2 Max), on top of hashing. The model loads on the first private request, which takes a few seconds more. |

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

Errors are JSON, `{"message": "..."}`, except 500, which is HMA's plain error page:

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
- **Hashes from exchanges cannot be private.** Banks filled from an exchange receive hashes, not images, so their content cannot be redacted.

## Check that it works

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

## See also

- [HMA with CLIP](hma-clip.md)
- [Hasher-Matcher-Actioner (HMA)](hma.md)
