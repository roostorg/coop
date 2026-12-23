-- Run on a disposable local Coop database before applying the proposed migration:
-- psql -X -f db/tests/mrt_queue_review_settings.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

INSERT INTO public.orgs (id, email, name, website_url, created_at, updated_at)
VALUES ('review-org', 'review@example.org', 'Review', 'https://review.example.org', now(), now());
INSERT INTO public.policies (id, name, org_id, updated_at)
VALUES ('policy', 'Policy', 'review-org', now());
INSERT INTO manual_review_tool.manual_review_queues (id, name, org_id)
VALUES ('queue', 'Queue', 'review-org');

\ir ../proposals/2026.12.21T19.11.13.add_mrt_queue_ncmec_and_default_policy.sql
DO $$
BEGIN
    ASSERT (SELECT hide_enqueue_to_ncmec_action IS FALSE AND default_policy_id IS NULL
            FROM manual_review_tool.manual_review_queues WHERE id = 'queue');
END $$;

UPDATE manual_review_tool.manual_review_queues
SET hide_enqueue_to_ncmec_action = true, default_policy_id = 'policy'
WHERE id = 'queue';

-- A deployment that already has the settings must retain its choices on replay.
\ir ../proposals/2026.12.21T19.11.13.add_mrt_queue_ncmec_and_default_policy.sql
DO $$
BEGIN
    ASSERT (SELECT hide_enqueue_to_ncmec_action AND default_policy_id = 'policy'
            FROM manual_review_tool.manual_review_queues WHERE id = 'queue');
    ASSERT (SELECT count(*) = 1 FROM pg_catalog.pg_constraint
            WHERE conrelid = 'manual_review_tool.manual_review_queues'::regclass
              AND confrelid = 'public.policies'::regclass AND contype = 'f');
    DELETE FROM public.policies WHERE id = 'policy';
    ASSERT (SELECT hide_enqueue_to_ncmec_action AND default_policy_id IS NULL
            FROM manual_review_tool.manual_review_queues WHERE id = 'queue');
END $$;
ROLLBACK;
