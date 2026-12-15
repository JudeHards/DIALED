-- Laps of Strava runs. An Apple Watch interval workout reaches Strava with each
-- work and recovery interval as a lap; Strava lists laps only in an activity's
-- detail, so the API fetches them a few runs per sync and stores them here.
-- Null means not fetched yet (always null for manual runs); [] means none.
alter table public.runs add column laps jsonb
  check (laps is null or (source = 'strava' and jsonb_typeof(laps) = 'array' and jsonb_array_length(laps) <= 300));
-- Finds the next Strava runs still waiting for their laps, newest first.
create index runs_missing_laps on public.runs(user_id, started_at desc) where source = 'strava' and laps is null;

create or replace function public.run_document(p_id uuid) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id',r.id,'name',r.name,'version',r.version,'source',r.source,'stravaActivityId',r.strava_activity_id::text,
    'startedAt',to_char(r.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'distanceM',r.distance_m,'movingTimeS',r.moving_time_s,'elapsedTimeS',r.elapsed_time_s,'elevationGainM',r.elevation_gain_m,
    'avgHeartRate',r.avg_heart_rate,'maxHeartRate',r.max_heart_rate,'indoor',r.indoor,'routePolyline',r.route_polyline,'laps',r.laps,
    'runType',r.run_type,'rpe',r.rpe,'notes',r.notes)
  from public.runs r where r.id=p_id;
$$;

-- Stores the laps of the caller's Strava runs.
-- p_runs: [{ stravaActivityId: "123", laps: [{ distanceM, movingTimeS, elapsedTimeS, avgHeartRate, maxHeartRate }] }]
-- Runs that are gone (deleted on Strava, or another athlete) are skipped.
-- Unchanged laps keep the run's version, so a refetch never conflicts with edits.
create function public.store_strava_laps(p_runs jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); r jsonb; l jsonb; changed integer := 0;
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if jsonb_typeof(p_runs) is distinct from 'array' or jsonb_array_length(p_runs) > 100 then raise exception 'Invalid laps batch' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  if not exists(select 1 from public.strava_connections where user_id=uid) then raise exception 'Strava is not connected' using errcode='42501'; end if;
  for r in select value from jsonb_array_elements(p_runs) loop
    if jsonb_typeof(r->'stravaActivityId') is distinct from 'string' or jsonb_typeof(r->'laps') is distinct from 'array'
      or jsonb_array_length(r->'laps') > 300 then raise exception 'Invalid laps' using errcode='22023'; end if;
    for l in select value from jsonb_array_elements(r->'laps') loop
      if jsonb_typeof(l) is distinct from 'object'
        or (select count(*) from jsonb_object_keys(l) k where k in ('distanceM','movingTimeS','elapsedTimeS','avgHeartRate','maxHeartRate')) <> 5
        or (select count(*) from jsonb_object_keys(l)) <> 5
        or jsonb_typeof(l->'distanceM') <> 'number' or (l->>'distanceM')::numeric not between 0 and 1000000
        or jsonb_typeof(l->'movingTimeS') <> 'number' or (l->>'movingTimeS')::numeric not between 0 and 604800
        or (l->>'movingTimeS')::numeric <> trunc((l->>'movingTimeS')::numeric)
        or jsonb_typeof(l->'elapsedTimeS') <> 'number' or (l->>'elapsedTimeS')::numeric not between 0 and 604800
        or (l->>'elapsedTimeS')::numeric <> trunc((l->>'elapsedTimeS')::numeric)
        or (jsonb_typeof(l->'avgHeartRate') <> 'null' and (jsonb_typeof(l->'avgHeartRate') <> 'number'
          or (l->>'avgHeartRate')::numeric not between 20 and 260 or (l->>'avgHeartRate')::numeric <> trunc((l->>'avgHeartRate')::numeric)))
        or (jsonb_typeof(l->'maxHeartRate') <> 'null' and (jsonb_typeof(l->'maxHeartRate') <> 'number'
          or (l->>'maxHeartRate')::numeric not between 20 and 260 or (l->>'maxHeartRate')::numeric <> trunc((l->>'maxHeartRate')::numeric)))
        then raise exception 'Invalid lap' using errcode='22023'; end if;
    end loop;
    update public.runs set laps=r->'laps', version=version+1, updated_at=now()
      where user_id=uid and source='strava' and strava_activity_id=(r->>'stravaActivityId')::bigint and laps is distinct from r->'laps';
    if found then changed := changed + 1; end if;
  end loop;
  return changed;
end $$;

revoke all on function public.store_strava_laps(jsonb) from public;
grant execute on function public.store_strava_laps(jsonb) to authenticated;
