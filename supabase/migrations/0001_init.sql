-- Webhook: players, per-day best runs, and the RPC surface used by the API routes.
--
-- Tables are not reachable through the Data API at all (RLS on, no policies,
-- no grants). Reads go through security definer functions callable by `anon`;
-- the single write function additionally requires the server secret whose
-- sha256 lives in private.server_keys, so only the validating /api/runs route
-- can store runs.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.server_keys (
  id int primary key default 1 check (id = 1),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$')
);
alter table private.server_keys enable row level security;
revoke all on table private.server_keys from public, anon, authenticated;

create table public.players (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 16),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  last_submit_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per (day, version, player): the player's best run of that course.
-- updated_at is when that best was set; it breaks leaderboard ties
-- (earlier wins), so slower finishes only bump `finishes`.
create table public.runs (
  day date not null,
  version int not null check (version > 0),
  player_id uuid not null references public.players (id) on delete cascade,
  time_ms int not null check (time_ms > 0),
  inputs text not null check (char_length(inputs) between 1 and 200000),
  finishes int not null default 1 check (finishes >= 1),
  falls int not null default 0 check (falls >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (day, version, player_id)
);

create index runs_leaderboard_idx on public.runs (day, version, time_ms, updated_at, player_id);
create index runs_player_idx on public.runs (player_id);

alter table public.players enable row level security;
alter table public.runs enable row level security;
revoke all on table public.players, public.runs from public, anon, authenticated;

-- ---------------------------------------------------------------- write

create function public.webhook_submit_run(
  p_key text,
  p_day date,
  p_version int,
  p_player uuid,
  p_token text,
  p_name text,
  p_time_ms int,
  p_inputs text,
  p_falls int
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_token_hash text;
  v_stored_hash text;
  v_last_submit timestamptz;
  v_prev_ms int;
  v_best_ms int;
  v_best_at timestamptz;
  v_improved boolean;
  v_rank int;
  v_total int;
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
  v_token_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');

  -- First sight registers the player; the row lock below serializes
  -- concurrent submissions of the same player.
  insert into public.players (id, name, token_hash)
  values (p_player, p_name, v_token_hash)
  on conflict (id) do nothing;

  select pl.token_hash, pl.last_submit_at
    into v_stored_hash, v_last_submit
  from public.players pl
  where pl.id = p_player
  for update;

  if v_stored_hash <> v_token_hash then
    raise exception 'bad_token';
  end if;
  if v_last_submit is not null and v_last_submit > now() - interval '2 seconds' then
    raise exception 'rate_limited';
  end if;

  update public.players pl
  set name = p_name, last_submit_at = now(), updated_at = now()
  where pl.id = p_player;

  select r.time_ms into v_prev_ms
  from public.runs r
  where r.day = p_day and r.version = p_version and r.player_id = p_player;

  if v_prev_ms is null then
    insert into public.runs (day, version, player_id, time_ms, inputs, falls)
    values (p_day, p_version, p_player, p_time_ms, p_inputs, coalesce(p_falls, 0));
    v_improved := true;
  elsif p_time_ms < v_prev_ms then
    update public.runs r
    set time_ms = p_time_ms, inputs = p_inputs, falls = coalesce(p_falls, 0),
        finishes = r.finishes + 1, updated_at = now()
    where r.day = p_day and r.version = p_version and r.player_id = p_player;
    v_improved := true;
  else
    update public.runs r
    set finishes = r.finishes + 1
    where r.day = p_day and r.version = p_version and r.player_id = p_player;
    v_improved := false;
  end if;

  select r.time_ms, r.updated_at into v_best_ms, v_best_at
  from public.runs r
  where r.day = p_day and r.version = p_version and r.player_id = p_player;

  select count(*)::int + 1 into v_rank
  from public.runs r
  where r.day = p_day and r.version = p_version
    and (r.time_ms, r.updated_at, r.player_id) < (v_best_ms, v_best_at, p_player);

  select count(*)::int into v_total
  from public.runs r
  where r.day = p_day and r.version = p_version;

  return jsonb_build_object(
    'improved', v_improved,
    'best_ms', v_best_ms,
    'rank', v_rank,
    'total', v_total
  );
end;
$$;

-- ---------------------------------------------------------------- reads

create function public.webhook_leaderboard(p_day date, p_version int, p_limit int)
returns table (
  rank int,
  player_id uuid,
  name text,
  time_ms int,
  finishes int,
  updated_at timestamptz,
  total int
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (row_number() over (order by r.time_ms, r.updated_at, r.player_id))::int,
    r.player_id,
    p.name,
    r.time_ms,
    r.finishes,
    r.updated_at,
    (select count(*)::int from public.runs c where c.day = p_day and c.version = p_version)
  from public.runs r
  join public.players p on p.id = r.player_id
  where r.day = p_day and r.version = p_version
  order by r.time_ms, r.updated_at, r.player_id
  limit greatest(1, least(coalesce(p_limit, 50), 100));
$$;

-- Always exactly one row; rank/time_ms are null when the player has no run.
create function public.webhook_me(p_day date, p_version int, p_player uuid)
returns table (rank int, time_ms int, finishes int, total int)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case when m.time_ms is null then null else (
      select count(*)::int + 1
      from public.runs r
      where r.day = p_day and r.version = p_version
        and (r.time_ms, r.updated_at, r.player_id) < (m.time_ms, m.updated_at, p_player)
    ) end,
    m.time_ms,
    coalesce(m.finishes, 0),
    t.total
  from (
    select count(*)::int as total from public.runs c where c.day = p_day and c.version = p_version
  ) t
  left join public.runs m
    on m.day = p_day and m.version = p_version and m.player_id = p_player;
$$;

create function public.webhook_ghost(p_day date, p_version int, p_player uuid)
returns table (name text, time_ms int, inputs text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.name, r.time_ms, r.inputs
  from public.runs r
  join public.players p on p.id = r.player_id
  where r.day = p_day and r.version = p_version and r.player_id = p_player;
$$;

-- Most recent days that have runs, newest first. Distinct days are walked
-- with a loose index scan so the cost does not grow with total run count.
create function public.webhook_days(p_version int, p_limit int)
returns table (day date, players int, best_name text, best_time_ms int)
language sql
stable
security definer
set search_path = ''
as $$
  with recursive d (day) as (
    select max(r.day) from public.runs r where r.version = p_version
    union all
    select (
      select max(r.day) from public.runs r where r.version = p_version and r.day < d.day
    )
    from d
    where d.day is not null
  ),
  recent as (
    select d.day from d where d.day is not null
    limit greatest(1, least(coalesce(p_limit, 30), 60))
  )
  select
    recent.day,
    (select count(*)::int from public.runs c where c.day = recent.day and c.version = p_version),
    b.name,
    b.time_ms
  from recent
  left join lateral (
    select p.name, r.time_ms
    from public.runs r
    join public.players p on p.id = r.player_id
    where r.day = recent.day and r.version = p_version
    order by r.time_ms, r.updated_at, r.player_id
    limit 1
  ) b on true
  order by recent.day desc;
$$;

-- ---------------------------------------------------------------- grants

revoke all on function public.webhook_submit_run(text, date, int, uuid, text, text, int, text, int) from public, anon, authenticated;
revoke all on function public.webhook_leaderboard(date, int, int) from public, anon, authenticated;
revoke all on function public.webhook_me(date, int, uuid) from public, anon, authenticated;
revoke all on function public.webhook_ghost(date, int, uuid) from public, anon, authenticated;
revoke all on function public.webhook_days(int, int) from public, anon, authenticated;

grant execute on function public.webhook_submit_run(text, date, int, uuid, text, text, int, text, int) to anon;
grant execute on function public.webhook_leaderboard(date, int, int) to anon;
grant execute on function public.webhook_me(date, int, uuid) to anon;
grant execute on function public.webhook_ghost(date, int, uuid) to anon;
grant execute on function public.webhook_days(int, int) to anon;
