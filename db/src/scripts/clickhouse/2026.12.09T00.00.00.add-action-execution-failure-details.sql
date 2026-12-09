-- Records why an action failed, so the Action Log and Investigation can say
-- more than "Failed":
--
--   failure_reason   Short description of the last failed attempt, e.g.
--                    "HTTP 500" or "fetch failed (ECONNREFUSED)". NULL when
--                    the action succeeded. Never holds the receiver's response
--                    body or the callback URL, which can carry secrets.
--   response_status  HTTP status of the last webhook attempt. NULL when there
--                    was no response (network error) or no webhook.
--   attempts         Webhook attempts made, retries included. NULL for actions
--                    that aren't webhooks.
--
-- All three are nullable, so existing rows and writers that don't send them
-- keep working without a backfill.
--
-- Rollback: application code from before this migration never reads or writes
-- these columns, so it runs unchanged with them in place. To remove them:
--   ALTER TABLE analytics.ACTION_EXECUTIONS DROP COLUMN IF EXISTS failure_reason;
--   ALTER TABLE analytics.ACTION_EXECUTIONS DROP COLUMN IF EXISTS response_status;
--   ALTER TABLE analytics.ACTION_EXECUTIONS DROP COLUMN IF EXISTS attempts;

ALTER TABLE analytics.ACTION_EXECUTIONS
  ADD COLUMN IF NOT EXISTS failure_reason Nullable(String);

ALTER TABLE analytics.ACTION_EXECUTIONS
  ADD COLUMN IF NOT EXISTS response_status Nullable(UInt16);

ALTER TABLE analytics.ACTION_EXECUTIONS
  ADD COLUMN IF NOT EXISTS attempts Nullable(UInt16);
