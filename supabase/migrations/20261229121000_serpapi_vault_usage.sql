-- No PostgREST endpoint, no copied secrets. Only the server DB connection reads this schema.
CREATE SCHEMA IF NOT EXISTS tutor_private;
REVOKE ALL ON SCHEMA tutor_private FROM PUBLIC,anon,authenticated;
CREATE TABLE IF NOT EXISTS tutor_private.image_usage (
  slot text PRIMARY KEY CHECK (slot ~ '^SERPAPI_API_KEY(_[1-9][0-9]*)?$' OR slot IN ('cache','provider')),
  enabled boolean NOT NULL DEFAULT true,
  requests bigint NOT NULL DEFAULT 0,
  last_success timestamptz,
  last_failure text,
  cooldown_until timestamptz,
  cache_hits bigint NOT NULL DEFAULT 0,
  avoided bigint NOT NULL DEFAULT 0
);
ALTER TABLE tutor_private.image_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tutor_private.image_usage FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE VIEW tutor_private.serpapi_status AS
  SELECT coalesce(v.name,u.slot) AS slot, v.id IS NOT NULL AS in_vault,coalesce(u.enabled,true) AS enabled,
    coalesce(u.requests,0) AS requests,u.last_success,u.last_failure,u.cooldown_until,
    coalesce(u.cache_hits,0) AS cache_hits,coalesce(u.avoided,0) AS avoided
  FROM (SELECT id,name FROM vault.secrets WHERE name ~ '^SERPAPI_API_KEY(_[1-9][0-9]*)?$') v
  FULL JOIN tutor_private.image_usage u ON v.name=u.slot;
REVOKE ALL ON tutor_private.serpapi_status FROM PUBLIC,anon,authenticated;
