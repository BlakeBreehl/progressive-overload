# Progressive Overload 2.5 review and QA

Migration 015 is unapplied. Review and run it manually before validating the app against Supabase. Migrations 001–014 have already run. Use a staging project at migration 014 for the first review and authenticated QA.

## Apply migration 015 manually

1. Record the read-only preflight results below during a quiet period. Compare pre/post results before making any QA writes. Capture both the normalized starter matches and their assignments before the migration.
2. In the Supabase SQL Editor, use the database administrator role and paste the entire contents of [202612030015_strength_bodyweight_context.sql](../supabase/migrations/202612030015_strength_bodyweight_context.sql). Run it once as a single script, including `begin` and `commit`. The script takes a lock on `auth.users` before altering the exercise tables, so schedule application when a brief signup pause is acceptable.
3. Check the SQL Editor for any exception. If it fails, resolve the reported catalog conflict and rerun the whole file after rollback. The catalog checks and starter version marker allow a complete rerun. The script has no temporary tables. A successful prior install survives a rerun, including intentional deletion of the starter or disabling a canonical exercise’s flag.
4. Run the postflight queries below. Compare the performance fingerprints and existing normalized starter records against preflight. Inspect any mismatch before continuing.
5. Point a local copy of the app at the reviewed staging project with its public URL and publishable key. Run the authenticated steps below before considering release deployment.

### Read-only preflight and postflight

Run this group both before and after application. Keep outputs in a private location because some contain account identifiers and exercise records. In a quiet window, the four row counts and fingerprints should match exactly. The fingerprints omit the two new context columns so the same query works before and after 015.

```sql
select 'strength_workouts' as entity, count(*) as rows,
       sum(hashtextextended(to_jsonb(t)::text, 0)::numeric) as fingerprint
from public.strength_workouts t
union all
select 'strength_sets', count(*),
       sum(hashtextextended((to_jsonb(t) - 'bodyweight' - 'bodyweight_unit')::text, 0)::numeric)
from public.strength_sets t
union all
select 'strength_drop_sets', count(*),
       sum(hashtextextended(to_jsonb(t)::text, 0)::numeric)
from public.strength_drop_sets t
union all
select 'weigh_ins', count(*),
       sum(hashtextextended(to_jsonb(t)::text, 0)::numeric)
from public.weigh_ins t;

select e.user_id, e.id, to_jsonb(e) - 'uses_bodyweight' as exercise,
       coalesce((select jsonb_agg(to_jsonb(g) order by g.id)
                 from public.exercise_group_assignments g where g.exercise_id=e.id), '[]') as groups,
       coalesce((select jsonb_agg(to_jsonb(m) order by m.id)
                 from public.exercise_muscle_assignments m where m.exercise_id=e.id), '[]') as muscles
from public.exercises e
where lower(trim(regexp_replace(e.name,'[[:space:]]+',' ','g')))='dumbbell overhead extension'
order by e.user_id, e.id;
```

Run this group after 015, before authenticated QA writes. Expect zero preexisting set contexts and zero accounts missing a v3 marker. Owners without a preflight match should have exactly one new canonical row in the previous exercise query. Existing matching rows and assignments should compare identically by ID.

```sql
select count(*) as preexisting_sets_with_context
from public.strength_sets where bodyweight is not null or bodyweight_unit is not null;

select count(*) as accounts_missing_v3
from auth.users u
where not exists (select 1 from public.starter_library_installations s
                  where s.user_id=u.id and s.library_version>=3);

select regexp_replace(regexp_replace(lower(name),'[^a-z0-9]','','g'),'s$','') as catalog_key,
       count(*) filter (where uses_bodyweight) as marked,
       count(*) filter (where not uses_bodyweight) as missed
from public.exercises
where tracking_type='repetitions'
  and regexp_replace(regexp_replace(lower(name),'[^a-z0-9]','','g'),'s$','') in
    ('pullup','weightedpullup','assistedpullup','chinup','weightedchinup','assistedchinup',
     'dip','weighteddip','assisteddip','pushup','leglift')
group by 1 order by 1;
```

For the first install, expect no missed canonical repetition exercises. On a rerun, the installer respects existing v3 markers and keeps user changes.

## Authenticated QA

Use two disposable staging accounts, A and B, plus a new signup created after 015. Before applying 015, give A a normalized match with deliberately different tracking or muscle assignments and leave B without a match. Use a similarly named but non-equivalent exercise in B to verify that it is retained.

1. In A, open and refresh `/weight/new` at 12:59 AM, 1:00 AM, 12:59 PM, and 1:00 PM in the browser’s local timezone. Use the browser or OS clock on the QA device. Expect Evening, Morning, Morning, and Evening. Change the selection manually, edit another field across the boundary, save, reopen with **Edit Entry**, then use **Log Another** to verify that a new entry reevaluates the clock.
2. Log Morning and Evening weigh-ins on the same local date in A. Give Evening a distinct decimal value. Log a Morning-only reading on a different date. In Strength, select Pull Up, Weighted Pull Up, and Assisted Dip. Verify the date-specific choice, conversion to the preferred display unit, and separate performance weight or assistance and bodyweight fields. Move to an empty date, return to a date with readings, then manually enter or clear the value and change dates again. Check that the manual choice survives. Disable Bodyweight in module navigation and repeat the lookup.
3. Save a Main Set with decimal bodyweight and at least two Drop Sets. Duplicate the Main Set and one Drop Set, remove a drop, and check that each Main Set retains one context value. Confirm that changing to Distance/Laps or a non-bodyweight exercise explains the removal before clearing. Save, use **Edit Entry** from success, reopen from History, and verify saved weight, unit, reps, and drops. Save a cleared value, then reopen it to verify it stays blank. Block only the weigh-in read in browser DevTools to check retry guidance and restore it to retry. Block the workout RPC once to verify the draft survives and retry after unblocking.
4. Create a custom repetition exercise with **Bodyweight-based exercise** enabled. Log a set, disable the toggle, and check that its historical context still displays. Load Progress, Home, and Leaderboards before and after an edit that changes only bodyweight. Verify that PRs, performance charts, and set totals agree and that the saved weigh-ins are unchanged.
5. With B’s authenticated browser session and the public client, query `weigh_ins`, `strength_workouts`, `strength_sets`, and `exercises` by one of A’s known row IDs. Expect no visible rows. Call `save_strength_workout` using A’s known workout ID and a valid set payload and call `save_strength_exercise` using A’s exercise ID. Both should fail without mutating A’s rows. On a disposable A workout, verify that a bodyweight without a unit, zero, negative, `"NaN"`, and `"Infinity"` fail and leave the earlier save intact.
6. In A, verify that the original normalized starter match still has its original ID, fields, and assignments. Verify that B and the new signup each have one private **Dumbbell Overhead Extension** with Weight + Reps, Arms, Triceps, Compound off, and Bodyweight-based off. Delete B’s unused starter, sign out and back in, and verify it stays deleted. In staging, a second run of 015 should also leave it deleted.
7. With a ready account that has yet to dismiss 2.5, block only the `acknowledge_release` request and dismiss the popup. Refresh and sign out and in to confirm local suppression. Unblock the request and reconnect or refocus the page. Verify server acknowledgement for `progressive-overload-2.5-bodyweight-context` and confirm suppression in another browser that lacks the local key. Verify that a different account still sees its own announcement and that 2.4 acknowledgements remain intact.

## Local browser fixture

In one PowerShell window, run `node tests/browser/serveRelease25.mjs`. In another, run:

```powershell
$env:FIXTURE_URL = 'http://127.0.0.1:5199/__release25'
$env:FOCUSED_SNAPSHOT = 'release25'
node tests/browser/runDropSets.mjs
```

The fixture uses real browser navigation and React Strict Mode with simulated authenticated responses. Chromium runs at 320, 375, 390, 430, 768, and 1280 px with native keyboard and emulated touch input. Authenticated database validation remains a separate step.

## Changed files

```text
docs/RELEASE25_REVIEW.md
src/App.tsx
src/components/DropSetsAnnouncement.test.tsx
src/components/DropSetsAnnouncement.tsx
src/features/strength/StrengthFeature.tsx
src/features/strength/WorkoutCard.tsx
src/features/strength/bodyweightContext.test.tsx
src/features/strength/bodyweightContext.ts
src/features/strength/exerciseChange.ts
src/features/strength/logic.ts
src/features/strength/migration015.test.ts
src/features/strength/repository.ts
src/features/strength/starterLibrary.test.ts
src/features/strength/starterLibrary.ts
src/features/strength/types.ts
src/features/weight/WeightFeature.tsx
src/features/weight/defaultReadingPeriod.test.ts
src/features/weight/defaultReadingPeriod.ts
src/features/weight/repository.ts
src/lib/bodyweightRelease.ts
supabase/migrations/202612030015_strength_bodyweight_context.sql
tests/browser/release25.jsx
tests/browser/runDropSets.mjs
tests/browser/serveRelease25.mjs
```
