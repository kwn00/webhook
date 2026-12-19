-- Security review hardening.

-- webhook_days walks distinct days with `max(day) where version = $1 and
-- day < $2`. On the (day, version, ...) leaderboard index each step is a
-- backward scan that filters on version, so a direct RPC call for a version
-- with no runs (anyone holding the publishable key can make one) reads the
-- whole index. With (version, day) every step is a single index probe.
create index runs_version_day_idx on public.runs (version, day);

-- Supabase grants anon/authenticated full access to every new table and
-- sequence in public by default, which would expose them through the Data
-- API. Nothing here is meant to be reachable except via the webhook_* RPCs,
-- so future tables must be granted explicitly. (Functions remain executable
-- by PUBLIC per Postgres defaults: every new function must still revoke
-- explicitly, as 0001 does.)
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
