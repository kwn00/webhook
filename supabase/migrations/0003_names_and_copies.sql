-- Renaming without a new run, ghosts pinned to one exact run, and the logs
-- the API compares a new run with before it is stored. Only adds things: the
-- release before this one keeps working on the migrated database.

-- Renames have their own rate limit, so changing the nickname right after a
-- finish is not refused because of the run that was just submitted.
alter table public.players add column last_rename_at timestamptz;

-- ---------------------------------------------------------------- write

-- Changes the name of a player who has already submitted a run. Returns
-- whether that player exists; a new player is registered by the first run.
create function public.webhook_rename(
  p_key text,
  p_player uuid,
  p_token text,
  p_name text
) returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_stored_hash text;
  v_last_rename timestamptz;
begin
  if not exists (
    select 1 from private.server_keys k
    where k.key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex')
  ) then
    raise exception 'forbidden';
  end if;

  if p_token is null or char_length(p_token) < 32 then
    raise exception 'bad_token';
  end if;

  select pl.token_hash, pl.last_rename_at
    into v_stored_hash, v_last_rename
  from public.players pl
  where pl.id = p_player
  for update;

  if not found then
    return false;
  end if;
  if v_stored_hash <> encode(extensions.digest(p_token, 'sha256'), 'hex') then
    raise exception 'bad_token';
  end if;
  if v_last_rename is not null and v_last_rename > now() - interval '2 seconds' then
    raise exception 'rate_limited';
  end if;

  update public.players pl
  set name = p_name, last_rename_at = now(), updated_at = now()
  where pl.id = p_player;
  return true;
end;
$$;

-- ---------------------------------------------------------------- reads

-- The input logs a new run has to differ from:
--  * the runs of other players in the top p_limit, if a run of p_time_ms
--    would get into it (a tie ranks below the earlier run);
--  * at any rank, the runs of other players with exactly that time, because an
--    unchanged copy always has the time of its original.
-- Nothing when the player already has a time at least as good: such a run
-- only counts as a finish and its log is not stored.
create function public.webhook_rivals(
  p_key text,
  p_day date,
  p_version int,
  p_player uuid,
  p_time_ms int,
  p_limit int
) returns table (player_id uuid, inputs text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit int := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if not exists (
    select 1 from private.server_keys k
    where k.key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex')
  ) then
    raise exception 'forbidden';
  end if;

  if exists (
    select 1 from public.runs r
    where r.day = p_day and r.version = p_version and r.player_id = p_player
      and r.time_ms <= p_time_ms
  ) then
    return;
  end if;

  return query
  (
    select r.player_id, r.inputs
    from public.runs r
    where r.day = p_day and r.version = p_version and r.time_ms = p_time_ms
      and r.player_id <> p_player
    order by r.updated_at, r.player_id
    limit v_limit
  )
  union
  (
    select top.player_id, top.inputs
    from (
      select r.player_id, r.inputs
      from public.runs r
      where r.day = p_day and r.version = p_version and r.player_id <> p_player
      order by r.time_ms, r.updated_at, r.player_id
      limit v_limit
    ) top
    where (
      select count(*) from (
        select 1
        from public.runs r
        where r.day = p_day and r.version = p_version and r.player_id <> p_player
          and r.time_ms <= p_time_ms
        limit v_limit
      ) ahead
    ) < v_limit
  );
end;
$$;

-- webhook_ghost for one exact run: no row (and no log sent) unless the
-- player's best still has that time.
create function public.webhook_ghost_run(p_day date, p_version int, p_player uuid, p_time_ms int)
returns table (name text, time_ms int, inputs text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.name, r.time_ms, r.inputs
  from public.runs r
  join public.players p on p.id = r.player_id
  where r.day = p_day and r.version = p_version and r.player_id = p_player
    and r.time_ms = p_time_ms;
$$;

-- ---------------------------------------------------------------- grants

revoke all on function public.webhook_rename(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.webhook_rivals(text, date, int, uuid, int, int) from public, anon, authenticated;
revoke all on function public.webhook_ghost_run(date, int, uuid, int) from public, anon, authenticated;

grant execute on function public.webhook_rename(text, uuid, text, text) to anon;
grant execute on function public.webhook_rivals(text, date, int, uuid, int, int) to anon;
grant execute on function public.webhook_ghost_run(date, int, uuid, int) to anon;
