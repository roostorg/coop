-- Marks a hash bank as private: the CLIP embeddings it holds are computed after
-- HMA has blacked out the faces, tattoos and text in each image
-- (docs/integrations/hma-privacy.md).
-- It is chosen when a bank is created and never changes, so existing banks
-- stay plain.

ALTER TABLE hash_banks
    ADD COLUMN IF NOT EXISTS is_private boolean NOT NULL DEFAULT false;
