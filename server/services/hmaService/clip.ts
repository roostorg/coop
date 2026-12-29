/**
 * Helpers shared by CLIP image and video matching. See
 * docs/integrations/hma-clip.md.
 */

// A clip_float embedding is always 4096 hex characters.
const CLIP_EMBEDDING_LENGTH = 4096;

/** Whether a value has the shape of a CLIP embedding: a hex string of the fixed length. */
export function isClipEmbedding(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === CLIP_EMBEDDING_LENGTH &&
    /^[0-9a-f]+$/i.test(value)
  );
}

// Cosine distance at which HMA stops reporting a CLIP match. It is also
// enforced locally so that scores below 0.90 never depend on how HMA is
// configured.
export const CLIP_MAX_DISTANCE = 0.1;

// HMA reports distances as strings. Blank or non-numeric ones are not
// distances at all, which a bare Number() would hide ('' and null both become 0).
export function parseDistance(distance: unknown): number | undefined {
  if (typeof distance !== 'string' || distance.trim() === '') {
    return undefined;
  }
  const value = Number(distance);
  return Number.isFinite(value) ? value : undefined;
}
