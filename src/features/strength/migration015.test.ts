import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const sql = readFileSync('supabase/migrations/202612030015_strength_bodyweight_context.sql', 'utf8')
const prior = readFileSync('supabase/migrations/202611130014_nested_strength_drop_sets.sql', 'utf8')
const installer = sql.split('create or replace function public.install_strength_catalog_v3')[1]

it('is a single atomic forward migration with catalog checks and no session objects', () => {
  expect(sql).toMatch(/begin;[\s\S]*commit;\s*$/)
  expect(sql).not.toMatch(/create\s+(?:temp|temporary)\b/i)
  for (const contract of ['to_regprocedure', 'relrowsecurity', 'pg_attribute', 'pg_get_expr', 'pg_constraint',
    'convalidated', 'pg_trigger', 'Incompatible column', 'Incompatible constraint', 'Incompatible function',
    'Migration 015 catalog postflight failed']) expect(sql).toContain(contract)
})

it('validates a finite positive paired unit and preserves unchanged values when metadata is disabled', () => {
  expect(sql).toContain('(bodyweight is null and bodyweight_unit is null)')
  expect(sql).toContain("bodyweight > 0::numeric and bodyweight < ''Infinity''::numeric")
  expect(sql).toContain('old.exercise_id,old.user_id,old.bodyweight,old.bodyweight_unit')
  expect(sql).toContain("where id=new.exercise_id and user_id=new.user_id and tracking_type='repetitions' and uses_bodyweight")
  expect(sql).not.toMatch(/alter table public\.strength_drop_sets|update public\.weigh_ins|insert into public\.weigh_ins/i)
})

it('extends the same owned RPCs without replacing drop-set ownership or leaderboard calculations', () => {
  const update = sql.split('create or replace function public.save_strength_workout')[1]
    .split('create or replace function public.save_strength_exercise')[0]
  for (const line of ["where id=v_set_id and workout_id=v_workout_id and user_id=v_user_id",
    'id=v_drop_id and parent_set_id=v_set_id and user_id=v_user_id and workout_id=v_workout_id',
    "delete from public.strength_sets where workout_id=v_workout_id and user_id=v_user_id and not(id=any(v_keep_ids))"]) {
    expect(prior).toContain(line)
    expect(update).toContain(line)
  }
  expect(sql).not.toMatch(/create or replace function public\.private_group_summary/)
  expect(sql.match(/update public\.strength_sets/g)).toHaveLength(2)
  expect(sql).toContain('uses_bodyweight=coalesce(v_bodyweight,uses_bodyweight)')
  expect(sql).toContain('on conflict(exercise_id,muscle_tag) do nothing')
  for (const signature of ['save_strength_exercise(jsonb,text[])', 'save_strength_workout(jsonb,jsonb)']) {
    expect(sql).toContain(`revoke all on function public.${signature} from public,anon,authenticated`)
    expect(sql).toContain(`grant execute on function public.${signature} to authenticated`)
  }
})

it('installs private starters for old and new accounts, preserving normalized matches and later deletes', () => {
  const marker = installer.indexOf('library_version>=3')
  const duplicate = installer.indexOf("='dumbbell overhead extension'")
  const insert = installer.indexOf('insert into public.exercises')
  expect(marker).toBeGreaterThan(-1)
  expect(marker).toBeLessThan(duplicate)
  expect(duplicate).toBeLessThan(insert)
  expect(installer).toContain("lower(trim(regexp_replace(name,'[[:space:]]+',' ','g')))")
  expect(installer).toContain("'Dumbbell Overhead Extension','repetitions','weight_reps','higher_is_better','Arms',false,false")
  expect(installer).toContain("values(p_user_id,v_exercise_id,'Triceps')")
  expect(installer).toContain("values(p_user_id,v_exercise_id,'Arms')")
  expect(installer).toContain('on conflict(user_id) do update')
  expect(installer).toContain('perform public.install_strength_catalog_v3(new.id)')
  expect(installer).toContain('perform public.install_strength_catalog_v3(account)')
  expect(installer).toContain('revoke all on function public.install_strength_catalog_v3(uuid) from public,anon,authenticated')
})
