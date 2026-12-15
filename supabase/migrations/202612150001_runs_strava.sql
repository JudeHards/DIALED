-- Runs: imported from Strava (Apple Watch → Strava → Dialed) or entered by hand.
-- Runs are standalone and never affect lifting sets, muscle summaries or loads.
-- As with workouts, every write goes through an owner-checked RPC.
create table public.runs (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('manual','strava')),
  strava_activity_id bigint check (strava_activity_id > 0),
  name text not null check (length(trim(name)) between 1 and 120),
  started_at timestamptz not null,
  distance_m numeric not null check (distance_m between 0 and 1000000),
  moving_time_s integer not null check (moving_time_s between 1 and 604800),
  elapsed_time_s integer check (elapsed_time_s between 1 and 604800),
  elevation_gain_m numeric check (elevation_gain_m between 0 and 20000),
  avg_heart_rate integer check (avg_heart_rate between 20 and 260),
  max_heart_rate integer check (max_heart_rate between 20 and 260),
  indoor boolean not null default false,
  route_polyline text check (length(route_polyline) between 1 and 100000),
  run_type text check (run_type in ('easy','tempo','intervals','long','race','recovery')),
  rpe integer check (rpe between 1 and 10),
  notes text check (length(trim(notes)) between 1 and 1000),
  version integer not null check (version > 0),
  updated_at timestamptz not null default now(),
  check ((source = 'strava') = (strava_activity_id is not null)),
  unique (user_id, strava_activity_id)
);
create index runs_user_date on public.runs(user_id, started_at desc);

-- Strava OAuth tokens and import cursors. No client grants at all: only the RPCs
-- below, scoped to auth.uid(), can read or change a row. A refresh token is
-- useless without the client secret, which only the API server holds.
-- athlete_id is deliberately not unique: the database cannot verify that a
-- caller owns an athlete, so uniqueness would let anyone squat a public ID.
create table public.strava_connections (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  athlete_id bigint not null check (athlete_id > 0),
  athlete_name text check (length(athlete_name) <= 200),
  access_token text not null check (length(access_token) between 1 and 2000),
  refresh_token text not null check (length(refresh_token) between 1 and 2000),
  expires_at timestamptz not null,
  scope text not null check (length(scope) <= 500),
  -- Start of the newest imported run; the next sync lists forward from here.
  newest_start timestamptz,
  -- Older history still to import, newest first. Null once history is complete.
  backfill_before timestamptz,
  last_synced_at timestamptz,
  needs_reconnect boolean not null default false,
  connected_at timestamptz not null default now()
);

alter table public.runs enable row level security;
alter table public.strava_connections enable row level security;
create policy own_runs on public.runs for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.runs, public.strava_connections from anon, authenticated;
grant select on public.runs to authenticated;

create function public.run_document(p_id uuid) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id',r.id,'name',r.name,'version',r.version,'source',r.source,'stravaActivityId',r.strava_activity_id::text,
    'startedAt',to_char(r.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'distanceM',r.distance_m,'movingTimeS',r.moving_time_s,'elapsedTimeS',r.elapsed_time_s,'elevationGainM',r.elevation_gain_m,
    'avgHeartRate',r.avg_heart_rate,'maxHeartRate',r.max_heart_rate,'indoor',r.indoor,'routePolyline',r.route_polyline,
    'runType',r.run_type,'rpe',r.rpe,'notes',r.notes)
  from public.runs r where r.id=p_id;
$$;

-- Creates or edits a manual run, or edits Dialed's own fields (type, effort,
-- notes) on a Strava run. Strava owns everything it recorded, including the name.
create function public.save_run(p_document jsonb, p_expected_version integer, p_mutation_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid(); rid uuid := (p_document->>'id')::uuid;
  old public.runs; replay public.mutations; result jsonb;
  hash text := md5('run' || p_document::text || p_expected_version::text);
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_expected_version is null or p_expected_version < 0 or rid is null or p_mutation_id is null
    or (p_document->>'version')::integer is distinct from p_expected_version
    then raise exception 'Invalid save metadata' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  select * into replay from public.mutations where user_id=uid and id=p_mutation_id;
  if found then
    if replay.request_hash <> hash then raise exception 'Mutation was reused with a different request' using errcode='PT409'; end if;
    return replay.result;
  end if;
  if (p_document->>'rpe' is not null and (jsonb_typeof(p_document->'rpe') <> 'number' or (p_document->>'rpe')::numeric <> trunc((p_document->>'rpe')::numeric)))
    or (p_document->>'notes' is not null and jsonb_typeof(p_document->'notes') <> 'string')
    then raise exception 'Invalid run values' using errcode='22023'; end if;
  select * into old from public.runs where id=rid for update;
  if found then
    if old.user_id <> uid then raise exception 'Run not found' using errcode='42501'; end if;
    if old.version <> p_expected_version then raise exception 'Run changed on another device' using errcode='PT409'; end if;
  elsif p_expected_version <> 0 then raise exception 'Run not found or version changed' using errcode='PT409';
  end if;
  if old.id is not null and old.source = 'strava' then
    update public.runs set run_type=p_document->>'runType', rpe=(p_document->>'rpe')::integer, notes=p_document->>'notes',
      version=p_expected_version+1, updated_at=now() where id=rid;
  else
    if p_document->>'source' is distinct from 'manual' or p_document->>'stravaActivityId' is not null then
      raise exception 'Strava runs are imported, not created' using errcode='22023'; end if;
    if jsonb_typeof(p_document->'distanceM') is distinct from 'number' or jsonb_typeof(p_document->'movingTimeS') is distinct from 'number'
      or jsonb_typeof(p_document->'indoor') is distinct from 'boolean'
      or (p_document->>'movingTimeS')::numeric <> trunc((p_document->>'movingTimeS')::numeric)
      then raise exception 'Invalid run values' using errcode='22023'; end if;
    insert into public.runs(id,user_id,source,name,started_at,distance_m,moving_time_s,elapsed_time_s,elevation_gain_m,avg_heart_rate,max_heart_rate,indoor,route_polyline,run_type,rpe,notes,version)
      values(rid,uid,'manual',p_document->>'name',(p_document->>'startedAt')::timestamptz,(p_document->>'distanceM')::numeric,(p_document->>'movingTimeS')::integer,
        (p_document->>'elapsedTimeS')::integer,(p_document->>'elevationGainM')::numeric,(p_document->>'avgHeartRate')::integer,(p_document->>'maxHeartRate')::integer,
        (p_document->>'indoor')::boolean,null,p_document->>'runType',(p_document->>'rpe')::integer,p_document->>'notes',p_expected_version+1)
    on conflict(id) do update set name=excluded.name,started_at=excluded.started_at,distance_m=excluded.distance_m,moving_time_s=excluded.moving_time_s,
      elapsed_time_s=excluded.elapsed_time_s,elevation_gain_m=excluded.elevation_gain_m,avg_heart_rate=excluded.avg_heart_rate,max_heart_rate=excluded.max_heart_rate,
      indoor=excluded.indoor,run_type=excluded.run_type,rpe=excluded.rpe,notes=excluded.notes,version=excluded.version,updated_at=now();
  end if;
  result := public.run_document(rid);
  insert into public.mutations(user_id,id,request_hash,result) values(uid,p_mutation_id,hash,result);
  return result;
end $$;

-- Only manual runs can be deleted here: a Strava run would return on the next sync.
create function public.delete_run(p_id uuid, p_expected_version integer) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.runs;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  select * into old from public.runs where id=p_id and user_id=auth.uid() for update;
  -- Already deleted: a retry after a lost response succeeds without effect.
  if not found then return; end if;
  if old.source <> 'manual' then raise exception 'Delete Strava runs on Strava' using errcode='22023'; end if;
  if old.version <> p_expected_version then raise exception 'Run changed on another device' using errcode='PT409'; end if;
  delete from public.runs where id=p_id;
end $$;

-- The caller's own connection, or null. Tokens are returned only to their owner.
create function public.strava_connection() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('athleteId',c.athlete_id::text,'athleteName',c.athlete_name,'accessToken',c.access_token,'refreshToken',c.refresh_token,
    'expiresAt',to_char(c.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'scope',c.scope,
    'newestStart',case when c.newest_start is null then null else to_char(c.newest_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'backfillBefore',case when c.backfill_before is null then null else to_char(c.backfill_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'lastSyncedAt',case when c.last_synced_at is null then null else to_char(c.last_synced_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'connectedAt',to_char(c.connected_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'needsReconnect',c.needs_reconnect)
  from public.strava_connections c where c.user_id=auth.uid();
$$;

-- Links (or relinks) the caller's Strava athlete. Linking a different athlete
-- removes the previous athlete's imported runs and restarts history import.
create function public.link_strava(p_athlete_id bigint, p_athlete_name text, p_access_token text, p_refresh_token text, p_expires_at timestamptz, p_scope text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); old public.strava_connections;
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  select * into old from public.strava_connections where user_id=uid for update;
  if found and old.athlete_id <> p_athlete_id then
    delete from public.runs where user_id=uid and source='strava';
    delete from public.strava_connections where user_id=uid;
  end if;
  insert into public.strava_connections(user_id,athlete_id,athlete_name,access_token,refresh_token,expires_at,scope,backfill_before)
    values(uid,p_athlete_id,left(p_athlete_name,200),p_access_token,p_refresh_token,p_expires_at,p_scope,now())
  on conflict(user_id) do update set athlete_name=excluded.athlete_name,access_token=excluded.access_token,refresh_token=excluded.refresh_token,
    expires_at=excluded.expires_at,scope=excluded.scope,needs_reconnect=false;
end $$;

-- Strava rotates refresh tokens; the newest pair must always be stored.
create function public.update_strava_tokens(p_access_token text, p_refresh_token text, p_expires_at timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  update public.strava_connections set access_token=p_access_token,refresh_token=p_refresh_token,expires_at=p_expires_at,needs_reconnect=false where user_id=auth.uid();
  if not found then raise exception 'Strava is not connected' using errcode='42501'; end if;
end $$;

create function public.mark_strava_reconnect() returns void
language sql security definer set search_path = '' as $$
  update public.strava_connections set needs_reconnect=true where user_id=auth.uid();
$$;

-- Upserts one batch of Strava runs and advances the import cursors atomically.
-- p_batch: { runs: [...], forwardAfter, newestStart, backfillBefore }
--   forwardAfter   when set, every run listed after it was fetched, so a Strava
--                  run started after it but missing from the batch was deleted
--                  (or changed to another sport) on Strava, and is removed here.
--   backfillBefore the remaining-history cursor; null once history is complete.
-- Unchanged runs keep their version, so re-listing never conflicts with edits.
-- Run type, effort and notes are Dialed's: an initial type is set only on insert.
create function public.import_strava_runs(p_batch jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); r jsonb; changed integer := 0; removed integer;
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if jsonb_typeof(p_batch->'runs') is distinct from 'array' or jsonb_array_length(p_batch->'runs') > 2000
    or not (p_batch ? 'backfillBefore') then raise exception 'Invalid Strava batch' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  if not exists(select 1 from public.strava_connections where user_id=uid) then raise exception 'Strava is not connected' using errcode='42501'; end if;
  for r in select value from jsonb_array_elements(p_batch->'runs') loop
    if jsonb_typeof(r->'stravaActivityId') is distinct from 'string' or jsonb_typeof(r->'distanceM') is distinct from 'number'
      or jsonb_typeof(r->'movingTimeS') is distinct from 'number' or jsonb_typeof(r->'indoor') is distinct from 'boolean'
      then raise exception 'Invalid Strava run' using errcode='22023'; end if;
    insert into public.runs(id,user_id,source,strava_activity_id,name,started_at,distance_m,moving_time_s,elapsed_time_s,elevation_gain_m,avg_heart_rate,max_heart_rate,indoor,route_polyline,run_type,version)
      values(gen_random_uuid(),uid,'strava',(r->>'stravaActivityId')::bigint,r->>'name',(r->>'startedAt')::timestamptz,(r->>'distanceM')::numeric,(r->>'movingTimeS')::integer,
        (r->>'elapsedTimeS')::integer,(r->>'elevationGainM')::numeric,(r->>'avgHeartRate')::integer,(r->>'maxHeartRate')::integer,(r->>'indoor')::boolean,
        r->>'routePolyline',r->>'runType',1)
    on conflict(user_id,strava_activity_id) do update set name=excluded.name,started_at=excluded.started_at,distance_m=excluded.distance_m,
      moving_time_s=excluded.moving_time_s,elapsed_time_s=excluded.elapsed_time_s,elevation_gain_m=excluded.elevation_gain_m,
      avg_heart_rate=excluded.avg_heart_rate,max_heart_rate=excluded.max_heart_rate,indoor=excluded.indoor,route_polyline=excluded.route_polyline,
      version=public.runs.version+1,updated_at=now()
      where (public.runs.name,public.runs.started_at,public.runs.distance_m,public.runs.moving_time_s,public.runs.elapsed_time_s,public.runs.elevation_gain_m,
        public.runs.avg_heart_rate,public.runs.max_heart_rate,public.runs.indoor,public.runs.route_polyline)
        is distinct from (excluded.name,excluded.started_at,excluded.distance_m,excluded.moving_time_s,excluded.elapsed_time_s,excluded.elevation_gain_m,
        excluded.avg_heart_rate,excluded.max_heart_rate,excluded.indoor,excluded.route_polyline);
    if found then changed := changed + 1; end if;
  end loop;
  if p_batch->>'forwardAfter' is not null then
    delete from public.runs where user_id=uid and source='strava' and started_at > (p_batch->>'forwardAfter')::timestamptz
      and strava_activity_id not in (select (value->>'stravaActivityId')::bigint from jsonb_array_elements(p_batch->'runs'));
    get diagnostics removed = row_count;
    changed := changed + removed;
  end if;
  update public.strava_connections set
    newest_start=greatest(newest_start,(p_batch->>'newestStart')::timestamptz),
    backfill_before=(p_batch->>'backfillBefore')::timestamptz,
    last_synced_at=now()
  where user_id=uid;
  return changed;
end $$;

-- Strava's API agreement: disconnecting removes the imported Strava data.
-- Manual runs stay.
create function public.disconnect_strava() returns integer
language plpgsql security definer set search_path = '' as $$
declare removed integer;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  delete from public.runs where user_id=auth.uid() and source='strava';
  get diagnostics removed = row_count;
  delete from public.strava_connections where user_id=auth.uid();
  return removed;
end $$;

revoke all on function public.run_document(uuid), public.save_run(jsonb,integer,uuid), public.delete_run(uuid,integer), public.strava_connection(),
  public.link_strava(bigint,text,text,text,timestamptz,text), public.update_strava_tokens(text,text,timestamptz), public.mark_strava_reconnect(),
  public.import_strava_runs(jsonb), public.disconnect_strava() from public;
grant execute on function public.run_document(uuid), public.save_run(jsonb,integer,uuid), public.delete_run(uuid,integer), public.strava_connection(),
  public.link_strava(bigint,text,text,text,timestamptz,text), public.update_strava_tokens(text,text,timestamptz), public.mark_strava_reconnect(),
  public.import_strava_runs(jsonb), public.disconnect_strava() to authenticated;
