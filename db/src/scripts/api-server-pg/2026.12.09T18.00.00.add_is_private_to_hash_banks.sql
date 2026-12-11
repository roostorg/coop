-- Marks a hash bank as private: Coop hashes images for it only after HMA has
-- blacked out their faces, tattoos and text (docs/integrations/hma-privacy.md).
-- It is chosen when a bank is created and never changes, so existing banks
-- stay plain.

ALTER TABLE hash_banks
    ADD COLUMN is_private boolean NOT NULL DEFAULT false;
