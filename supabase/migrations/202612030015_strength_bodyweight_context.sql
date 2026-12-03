-- Progressive Overload 2.5. Apply manually after migration 014.
begin;

-- Finish in-flight signups before taking the exercise-table DDL lock.
lock table auth.users in share row exclusive mode;

-- Validate the integration points before replacing their implementations.
do $$
declare spec record;
begin
  if to_regclass('public.strength_drop_sets') is null then raise exception 'Migration 014 is required'; end if;
  if exists (
    select 1 from pg_class where oid in ('public.strength_sets'::regclass, 'public.exercises'::regclass,
      'public.strength_drop_sets'::regclass, 'public.weigh_ins'::regclass, 'public.starter_library_installations'::regclass)
    and not relrowsecurity
  ) then raise exception 'Required ownership RLS is disabled'; end if;
  if exists (select 1 from pg_trigger where
    (tgrelid='public.strength_sets'::regclass and tgname='enforce_strength_bodyweight_context'
      and tgfoid is distinct from to_regprocedure('public.enforce_strength_bodyweight_context()'))
    or (tgrelid='auth.users'::regclass and tgname='on_auth_user_seed_zzz_strength_catalog_v3'
      and tgfoid is distinct from to_regprocedure('public.handle_new_user_strength_catalog_v3()'))
  ) then raise exception 'Incompatible migration 015 trigger'; end if;
  for spec in select * from (values
    ('public.save_strength_workout(jsonb,jsonb)', 'uuid', false, array['p_workout','p_sets']),
    ('public.save_strength_exercise(jsonb,text[])', 'uuid', false, array['p_exercise','p_muscle_tags']),
    ('public.install_strength_catalog_v3(uuid)', 'void', true, array['p_user_id']),
    ('public.handle_new_user_strength_catalog_v3()', 'trigger', true, null::text[]),
    ('public.enforce_strength_bodyweight_context()', 'trigger', false, null::text[])
  ) as expected(signature, result_type, definer, argument_names)
  loop
    if to_regprocedure(spec.signature) is null then
      if spec.result_type='uuid' then raise exception 'Missing required function %', spec.signature; end if;
    elsif not exists (
      select 1 from pg_proc where oid=to_regprocedure(spec.signature) and prokind='f' and not proretset
        and prorettype=to_regtype(spec.result_type) and prosecdef=spec.definer
        and proargnames is not distinct from spec.argument_names
    ) then raise exception 'Incompatible function %', spec.signature;
    end if;
  end loop;
end $$;

alter table public.exercises add column if not exists uses_bodyweight boolean not null default false;
alter table public.strength_sets add column if not exists bodyweight numeric;
alter table public.strength_sets add column if not exists bodyweight_unit public.weight_unit;

do $$
declare spec record; constraint_expr text; constraint_type "char"; validated boolean;
begin
  for spec in select * from (values
    ('public.exercises'::regclass, 'uses_bodyweight', 'boolean', true, 'false'),
    ('public.strength_sets'::regclass, 'bodyweight', 'numeric', false, null),
    ('public.strength_sets'::regclass, 'bodyweight_unit', 'public.weight_unit', false, null)
  ) as expected(rel, col, typ, required, default_expr)
  loop
    if not exists (
      select 1 from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
      where a.attrelid=spec.rel and a.attname=spec.col and not a.attisdropped
        and a.atttypid=to_regtype(spec.typ) and a.atttypmod=-1 and a.attnotnull=spec.required
        and a.attgenerated='' and a.attidentity=''
        and pg_get_expr(d.adbin,d.adrelid) is not distinct from spec.default_expr
    ) then raise exception 'Incompatible column %.%', spec.rel, spec.col; end if;
  end loop;

  for spec in select * from (values
    ('public.exercises'::regclass, 'exercise_bodyweight_requires_repetitions', 'not uses_bodyweight or tracking_type = ''repetitions''::public.exercise_tracking_type'),
    ('public.strength_sets'::regclass, 'strength_set_bodyweight_valid',
      '(bodyweight is null and bodyweight_unit is null) or (bodyweight is not null and bodyweight_unit is not null and bodyweight > 0::numeric and bodyweight < ''Infinity''::numeric and tracking_type = ''repetitions''::public.exercise_tracking_type)')
  ) as expected(rel, name, expression)
  loop
    select pg_get_expr(conbin,conrelid), contype, convalidated into constraint_expr, constraint_type, validated
      from pg_constraint where conrelid=spec.rel and conname=spec.name;
    if not found then
      execute format('alter table %s add constraint %I check (%s)',spec.rel,spec.name,spec.expression);
    elsif constraint_type <> 'c' or regexp_replace(replace(lower(constraint_expr),'public.',''),'[()[:space:]]','','g') is distinct from
      regexp_replace(replace(lower(spec.expression),'public.',''),'[()[:space:]]','','g') then
      raise exception 'Incompatible constraint %', spec.name;
    elsif not validated then
      execute format('alter table %s validate constraint %I',spec.rel,spec.name);
    end if;
  end loop;
end $$;

create or replace function public.enforce_strength_bodyweight_context()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.bodyweight is null then return new; end if;
  if tg_op='UPDATE' then
    -- Exercise metadata can be disabled without losing any saved context.
    if (new.exercise_id,new.user_id,new.bodyweight,new.bodyweight_unit) is not distinct from
       (old.exercise_id,old.user_id,old.bodyweight,old.bodyweight_unit) then return new; end if;
  end if;
  if not exists (
    select 1 from public.exercises
    where id=new.exercise_id and user_id=new.user_id and tracking_type='repetitions' and uses_bodyweight
  ) then
    -- A duplicate can still carry saved context after the exercise toggle is disabled.
    if tg_op='INSERT' and exists (
      select 1 from public.strength_sets
      where workout_id=new.workout_id and user_id=new.user_id and exercise_id=new.exercise_id
        and bodyweight=new.bodyweight and bodyweight_unit=new.bodyweight_unit
    ) then return new; end if;
    raise exception 'This exercise does not support bodyweight context';
  end if;
  return new;
end $$;
revoke all on function public.enforce_strength_bodyweight_context() from public,anon,authenticated;
drop trigger if exists enforce_strength_bodyweight_context on public.strength_sets;
create trigger enforce_strength_bodyweight_context before insert or update of exercise_id,user_id,bodyweight,bodyweight_unit
  on public.strength_sets for each row execute function public.enforce_strength_bodyweight_context();

create or replace function public.save_strength_workout(p_workout jsonb, p_sets jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_workout_id uuid := nullif(p_workout ->> 'id', '')::uuid;
  v_set jsonb;
  v_set_id uuid;
  v_exercise_id uuid;
  v_supports_bodyweight boolean;
  v_keep_ids uuid[] := array[]::uuid[];
  v_rows integer;
  v_drop jsonb;
  v_drop_created jsonb;
  v_drop_id uuid;
  v_drop_ids uuid[] := array[]::uuid[];
  v_parent_ids uuid[] := array[]::uuid[];
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_sets is null or jsonb_typeof(p_sets) <> 'array' or jsonb_array_length(p_sets) = 0 then raise exception 'At least one set is required'; end if;

  if v_workout_id is null then
    insert into public.strength_workouts(user_id, performed_at, location_id, notes, duration_seconds)
    values(v_user_id, (p_workout ->> 'performed_at')::timestamptz, nullif(p_workout ->> 'location_id','')::uuid, nullif(trim(p_workout ->> 'notes'),''), nullif(p_workout ->> 'duration_seconds','')::numeric)
    returning id into v_workout_id;
  else
    update public.strength_workouts set performed_at=(p_workout ->> 'performed_at')::timestamptz, location_id=nullif(p_workout ->> 'location_id','')::uuid,
      notes=nullif(trim(p_workout ->> 'notes'),''), duration_seconds=nullif(p_workout ->> 'duration_seconds','')::numeric
    where id=v_workout_id and user_id=v_user_id;
    get diagnostics v_rows = row_count;
    if v_rows <> 1 then raise exception 'Workout not found'; end if;
  end if;

  -- Move existing orders out of the target range so reorder/update operations cannot
  -- collide with the foundation's unique (workout_id, set_order) constraint.
  update public.strength_sets set set_order=set_order+1000000 where workout_id=v_workout_id and user_id=v_user_id;

  for v_set in select value from jsonb_array_elements(p_sets)
  loop
    -- A repeated parent ID must never overwrite another payload group.
    v_set_id := nullif(v_set ->> 'id','')::uuid;
    v_exercise_id := (v_set->>'exercise_id')::uuid;
    select uses_bodyweight into v_supports_bodyweight from public.exercises
      where id=v_exercise_id and user_id=v_user_id;
    if v_set_id is not null and v_set_id=any(v_parent_ids) then raise exception 'Duplicate main set ID'; end if;
    -- Validate child IDs before removing anything; RLS also applies to every statement.
    if v_set ? 'drop_sets' then
      if jsonb_typeof(v_set->'drop_sets') <> 'array' then raise exception 'Drop sets must be an array'; end if;
      for v_drop in select value from jsonb_array_elements(v_set->'drop_sets') loop
        if v_drop ? 'bodyweight' or v_drop ? 'bodyweight_unit' then raise exception 'Bodyweight belongs to the main set'; end if;
        v_drop_id := nullif(v_drop->>'id','')::uuid;
        if v_drop_id is not null then
          if v_drop_id=any(v_drop_ids) or not exists(select 1 from public.strength_drop_sets where id=v_drop_id and parent_set_id=v_set_id and user_id=v_user_id and workout_id=v_workout_id) then raise exception 'Drop set not found or duplicate ID'; end if;
          v_drop_ids := array_append(v_drop_ids,v_drop_id);
        end if;
      end loop;
      select coalesce(jsonb_object_agg(id::text,created_at),'{}'::jsonb) into v_drop_created
      from public.strength_drop_sets where parent_set_id=v_set_id and user_id=v_user_id;
      -- Remove before a compatible exercise/load-mode change. IDs are restored below.
      delete from public.strength_drop_sets where parent_set_id=v_set_id and user_id=v_user_id;
    end if;
    if v_set_id is null then
      insert into public.strength_sets(user_id,workout_id,exercise_id,set_order,tracking_type,weight,weight_unit,reps,load,distance,distance_unit,laps,duration_seconds,notes,bodyweight,bodyweight_unit)
      values(v_user_id,v_workout_id,(v_set->>'exercise_id')::uuid,(v_set->>'set_order')::integer,(v_set->>'tracking_type')::public.exercise_tracking_type,
        nullif(v_set->>'weight','')::numeric,coalesce(nullif(v_set->>'weight_unit','')::public.weight_unit,'lb'),nullif(v_set->>'reps','')::numeric,nullif(v_set->>'load','')::numeric,nullif(v_set->>'distance','')::numeric,
        nullif(v_set->>'distance_unit','')::public.distance_unit,nullif(v_set->>'laps','')::numeric,nullif(v_set->>'duration_seconds','')::numeric,nullif(trim(v_set->>'notes'),''),
        (v_set->>'bodyweight')::numeric,(v_set->>'bodyweight_unit')::public.weight_unit)
      returning id into v_set_id;
    else
      update public.strength_sets set exercise_id=(v_set->>'exercise_id')::uuid,set_order=(v_set->>'set_order')::integer,tracking_type=(v_set->>'tracking_type')::public.exercise_tracking_type,
        weight_unit=coalesce(nullif(v_set->>'weight_unit','')::public.weight_unit,'lb'),weight=nullif(v_set->>'weight','')::numeric,reps=nullif(v_set->>'reps','')::numeric,load=nullif(v_set->>'load','')::numeric,distance=nullif(v_set->>'distance','')::numeric,
        distance_unit=nullif(v_set->>'distance_unit','')::public.distance_unit,laps=nullif(v_set->>'laps','')::numeric,duration_seconds=nullif(v_set->>'duration_seconds','')::numeric,notes=nullif(trim(v_set->>'notes'),''),
        bodyweight=case when v_set ? 'bodyweight' or v_set ? 'bodyweight_unit' then (v_set->>'bodyweight')::numeric
          when exercise_id=v_exercise_id or v_supports_bodyweight then bodyweight end,
        bodyweight_unit=case when v_set ? 'bodyweight' or v_set ? 'bodyweight_unit' then (v_set->>'bodyweight_unit')::public.weight_unit
          when exercise_id=v_exercise_id or v_supports_bodyweight then bodyweight_unit end
      where id=v_set_id and workout_id=v_workout_id and user_id=v_user_id;
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then raise exception 'Set not found'; end if;
    end if;
    v_parent_ids := array_append(v_parent_ids,v_set_id);
    if v_set ? 'drop_sets' then
      for v_drop in select value from jsonb_array_elements(v_set->'drop_sets') loop
        insert into public.strength_drop_sets(id,parent_set_id,user_id,workout_id,exercise_id,tracking_type,drop_order,weight,weight_unit,reps,created_at)
        values(coalesce(nullif(v_drop->>'id','')::uuid,gen_random_uuid()),v_set_id,v_user_id,v_workout_id,(v_set->>'exercise_id')::uuid,
          (v_set->>'tracking_type')::public.exercise_tracking_type,(v_drop->>'drop_order')::integer,
          nullif(v_drop->>'weight','')::numeric,coalesce(nullif(v_drop->>'weight_unit','')::public.weight_unit,'lb'),(v_drop->>'reps')::numeric,coalesce((v_drop_created->>(v_drop->>'id'))::timestamptz,now()));
      end loop;
    end if;
    v_keep_ids := array_append(v_keep_ids,v_set_id);
  end loop;
  delete from public.strength_sets where workout_id=v_workout_id and user_id=v_user_id and not(id=any(v_keep_ids));
  return v_workout_id;
end;
$$;
revoke all on function public.save_strength_workout(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_strength_workout(jsonb,jsonb) to authenticated;

create or replace function public.save_strength_exercise(p_exercise jsonb, p_muscle_tags text[])
returns uuid language plpgsql set search_path='' as $$
declare
  v_user_id uuid:=auth.uid();
  v_id uuid:=nullif(p_exercise->>'id','')::uuid;
  v_name text:=trim(regexp_replace(p_exercise->>'name','\s+',' ','g'));
  v_tracking public.exercise_tracking_type:=(p_exercise->>'tracking_type')::public.exercise_tracking_type;
  v_mode text:=coalesce(nullif(p_exercise->>'load_mode',''),'weight_reps');
  v_direction text:=coalesce(nullif(p_exercise->>'progression_direction',''),
    (select progression_direction from public.exercises where id=v_id and user_id=v_user_id),'higher_is_better');
  v_bodyweight boolean:=(p_exercise->>'uses_bodyweight')::boolean;
  v_previous_name text;
  v_groups text[];
  v_rows integer;
begin
  if v_user_id is null then raise exception 'Authentication required';end if;
  if v_tracking='distance' then v_bodyweight:=false;end if;
  if v_name is null or v_name='' then raise exception 'Exercise name is required';end if;
  if v_mode not in ('weight_reps','reps_only') then raise exception 'Invalid load mode';end if;
  if v_direction not in ('higher_is_better','lower_is_better') or (v_direction='lower_is_better' and (v_tracking is distinct from 'repetitions' or v_mode<>'weight_reps')) then raise exception 'Invalid progression direction';end if;
  if v_tracking='distance' and v_mode<>'weight_reps' then raise exception 'Distance exercises cannot use reps-only mode';end if;
  if coalesce(array_length(p_muscle_tags,1),0)=0 then raise exception 'At least one muscle tag is required';end if;
  perform pg_advisory_xact_lock(hashtext(v_user_id::text));
  select name into v_previous_name from public.exercises where id=v_id and user_id=v_user_id;
  if trim(regexp_replace(v_previous_name,'\s+',' ','g')) is not distinct from v_name then
    v_name:=v_previous_name;
  elsif exists(select 1 from public.exercises where user_id=v_user_id and id is distinct from v_id
    and lower(trim(regexp_replace(name,'\s+',' ','g')))=lower(v_name)) then
    raise exception 'An exercise with this name already exists';
  end if;
  if v_id is null then
    insert into public.exercises(user_id,name,tracking_type,load_mode,progression_direction,major_muscle_group,is_compound,uses_bodyweight) values(v_user_id,v_name,v_tracking,v_mode,v_direction,p_exercise->>'major_muscle_group',(p_exercise->>'is_compound')::boolean,coalesce(v_bodyweight,false)) returning id into v_id;
  else
    update public.exercises set name=v_name,tracking_type=v_tracking,load_mode=v_mode,progression_direction=v_direction,major_muscle_group=p_exercise->>'major_muscle_group',is_compound=(p_exercise->>'is_compound')::boolean,uses_bodyweight=coalesce(v_bodyweight,uses_bodyweight) where id=v_id and user_id=v_user_id;
    get diagnostics v_rows=row_count;if v_rows<>1 then raise exception 'Exercise not found';end if;
  end if;
  -- Retain identifiers and timestamps of assignments the user kept.
  delete from public.exercise_muscle_assignments where exercise_id=v_id and user_id=v_user_id
    and muscle_tag not in (select unnest(p_muscle_tags));
  insert into public.exercise_muscle_assignments(user_id,exercise_id,muscle_tag)
    select v_user_id,v_id,tag from unnest(p_muscle_tags) tag on conflict(exercise_id,muscle_tag) do nothing;
  select array(
    select p_exercise->>'major_muscle_group'
    union select jsonb_array_elements_text(coalesce(p_exercise->'major_muscle_groups','[]'::jsonb))
  ) into v_groups;
  delete from public.exercise_group_assignments where exercise_id=v_id and user_id=v_user_id
    and major_group not in (select unnest(v_groups));
  insert into public.exercise_group_assignments(user_id,exercise_id,major_group)
    select v_user_id,v_id,group_name from unnest(v_groups) group_name on conflict(exercise_id,major_group) do nothing;
  return v_id;
end $$;
revoke all on function public.save_strength_exercise(jsonb,text[]) from public,anon,authenticated;
grant execute on function public.save_strength_exercise(jsonb,text[]) to authenticated;

-- Continue the private starter-library version sequence after the v2 and v2.1 signup triggers.
create or replace function public.install_strength_catalog_v3(p_user_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare v_exercise_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));
  if exists (select 1 from public.starter_library_installations where user_id=p_user_id and library_version>=3) then
    return;
  end if;

  update public.exercises set uses_bodyweight=true
  where user_id=p_user_id and tracking_type='repetitions' and not uses_bodyweight
    and regexp_replace(regexp_replace(lower(name),'[^a-z0-9]','','g'),'s$','') in
      ('pullup','weightedpullup','assistedpullup','chinup','weightedchinup','assistedchinup',
       'dip','weighteddip','assisteddip','pushup','leglift');

  if not exists (
    select 1 from public.exercises where user_id=p_user_id
      and lower(trim(regexp_replace(name,'[[:space:]]+',' ','g')))='dumbbell overhead extension'
  ) then
    insert into public.exercises(user_id,name,tracking_type,load_mode,progression_direction,major_muscle_group,is_compound,uses_bodyweight)
    values(p_user_id,'Dumbbell Overhead Extension','repetitions','weight_reps','higher_is_better','Arms',false,false)
    returning id into v_exercise_id;
    insert into public.exercise_group_assignments(user_id,exercise_id,major_group)
    values(p_user_id,v_exercise_id,'Arms');
    insert into public.exercise_muscle_assignments(user_id,exercise_id,muscle_tag)
    values(p_user_id,v_exercise_id,'Triceps');
  end if;

  insert into public.starter_library_installations(user_id,library_version) values(p_user_id,3)
  on conflict(user_id) do update set library_version=greatest(starter_library_installations.library_version,excluded.library_version);
end $$;
revoke all on function public.install_strength_catalog_v3(uuid) from public,anon,authenticated;

create or replace function public.handle_new_user_strength_catalog_v3()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform public.install_strength_catalog_v3(new.id);
  return new;
end $$;
revoke all on function public.handle_new_user_strength_catalog_v3() from public,anon,authenticated;
drop trigger if exists on_auth_user_seed_zzz_strength_catalog_v3 on auth.users;
create trigger on_auth_user_seed_zzz_strength_catalog_v3 after insert on auth.users
  for each row execute function public.handle_new_user_strength_catalog_v3();

do $$
declare account uuid;
begin
  for account in select id from auth.users loop
    perform public.install_strength_catalog_v3(account);
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid='auth.users'::regclass
    and tgname='on_auth_user_seed_zzz_strength_catalog_v3' and tgenabled='O'
    and tgfoid='public.handle_new_user_strength_catalog_v3()'::regprocedure)
    or not exists (select 1 from pg_trigger where tgrelid='public.strength_sets'::regclass
    and tgname='enforce_strength_bodyweight_context' and tgenabled='O'
    and tgfoid='public.enforce_strength_bodyweight_context()'::regprocedure)
    or (select count(*) from pg_constraint where convalidated and (
      (conrelid='public.strength_sets'::regclass and conname='strength_set_bodyweight_valid') or
      (conrelid='public.exercises'::regclass and conname='exercise_bodyweight_requires_repetitions'))) <> 2
    or not has_function_privilege('authenticated','public.save_strength_workout(jsonb,jsonb)','execute')
    or not has_function_privilege('authenticated','public.save_strength_exercise(jsonb,text[])','execute')
    or has_function_privilege('anon','public.save_strength_workout(jsonb,jsonb)','execute')
    or has_function_privilege('anon','public.save_strength_exercise(jsonb,text[])','execute')
    or has_function_privilege('authenticated','public.install_strength_catalog_v3(uuid)','execute')
    or has_function_privilege('anon','public.install_strength_catalog_v3(uuid)','execute')
  then raise exception 'Migration 015 catalog postflight failed'; end if;
end $$;

commit;
