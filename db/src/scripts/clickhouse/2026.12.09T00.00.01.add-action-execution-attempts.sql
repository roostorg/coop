-- One row per HTTP attempt of an action's webhook call, so the Action Log can
-- show every retry: when it started, how long it took, and what the receiver
-- answered. ACTION_EXECUTIONS gains `webhook_id` (the `webhook-id` header
-- sent with every attempt of one dispatch), which links a row to its attempts.
--
--   attempt                  1 for the first call, 2 for the first retry, ...
--   ts                       When the attempt started (UTC).
--   duration_ms              Until the response headers arrived or the call
--                            failed.
--   outcome                  success | http_error | network_error | timeout
--   response_status          HTTP status, NULL when there was no response.
--   response_content_type    The response's Content-Type header.
--   retry_after              The response's Retry-After header, as sent.
--   error                    Network or timeout error, e.g.
--                            "fetch failed (ECONNREFUSED)".
--   response_body            Failed attempts only: the first 64 KiB of the
--                            response body as UTF-8 text. Successful bodies
--                            aren't kept. Other response headers, the callback
--                            URL and the request body are never stored.
--   response_body_truncated  1 when the body was longer than what was kept.
--
-- Retention: rows are kept until deleted, like ACTION_EXECUTIONS. Response
-- bodies are written by the receiving system and may contain personal data,
-- so operators should set a retention period that fits their policy, e.g.:
--   ALTER TABLE analytics.ACTION_EXECUTION_ATTEMPTS
--     MODIFY TTL ds + INTERVAL 90 DAY;
--
-- Rollback: code from before this migration neither reads nor writes either
-- change, so it runs unchanged with them in place. To remove them:
--   DROP TABLE IF EXISTS analytics.ACTION_EXECUTION_ATTEMPTS;
--   ALTER TABLE analytics.ACTION_EXECUTIONS DROP INDEX IF EXISTS webhook_id_idx;
--   ALTER TABLE analytics.ACTION_EXECUTIONS DROP COLUMN IF EXISTS webhook_id;

CREATE TABLE IF NOT EXISTS analytics.ACTION_EXECUTION_ATTEMPTS
(
  org_id String NOT NULL,
  webhook_id String NOT NULL,
  action_id String NOT NULL,
  attempt UInt16 NOT NULL,
  ts DateTime64(3) NOT NULL,
  ds Date NOT NULL,
  duration_ms UInt32 NOT NULL,
  outcome LowCardinality(String) NOT NULL,
  response_status Nullable(UInt16),
  response_content_type Nullable(String),
  retry_after Nullable(String),
  error Nullable(String),
  response_body Nullable(String),
  response_body_truncated UInt8 NOT NULL DEFAULT 0
)
ENGINE = MergeTree
PARTITION BY ds
ORDER BY (org_id, webhook_id, attempt);

ALTER TABLE analytics.ACTION_EXECUTIONS
  ADD COLUMN IF NOT EXISTS webhook_id Nullable(String);

-- Opening one delivery looks its row up by webhook_id, which isn't in the
-- table's sort key.
ALTER TABLE analytics.ACTION_EXECUTIONS
  ADD INDEX IF NOT EXISTS webhook_id_idx webhook_id TYPE bloom_filter GRANULARITY 4;
