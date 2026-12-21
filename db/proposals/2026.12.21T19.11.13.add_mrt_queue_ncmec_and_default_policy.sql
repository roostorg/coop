-- A queue can hide the NCMEC action, but cannot enable it for the organization.
-- Older applications can ignore both settings on rollback.
DO $$
BEGIN
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE manual_review_tool.manual_review_queues
        ADD COLUMN IF NOT EXISTS hide_enqueue_to_ncmec_action boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS default_policy_id character varying(255);

    -- Some deployments already have this foreign key under a different migration timestamp.
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'manual_review_tool.manual_review_queues'::regclass
          AND conname = 'manual_review_queues_default_policy_id_fkey'
          AND confrelid = 'public.policies'::regclass
          AND conkey = ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute
                              WHERE attrelid = conrelid AND attname = 'default_policy_id')]
          AND confkey = ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute
                               WHERE attrelid = confrelid AND attname = 'id')]
          AND confupdtype = 'c' AND confdeltype = 'n' AND convalidated
    ) THEN
        ALTER TABLE manual_review_tool.manual_review_queues
            ADD CONSTRAINT manual_review_queues_default_policy_id_fkey
            FOREIGN KEY (default_policy_id) REFERENCES public.policies(id)
            ON UPDATE CASCADE ON DELETE SET NULL;
    END IF;
END $$;
