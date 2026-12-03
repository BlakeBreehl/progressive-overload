import type { SupabaseClient } from '@supabase/supabase-js'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { SetText } from './StrengthFeature'
import { applyBodyweightSuggestion, suggestedBodyweight, supportsBodyweight } from './bodyweightContext'
import { blankDropSet, duplicateSet, isCountableMainSet, performances } from './dropSets'
import { changeExercise, exerciseChangeWarning, workoutEditDraft } from './exerciseChange'
import { detectRepetitionPrs, validateWorkout } from './logic'
import { parseWorkoutRows, saveExercise, saveWorkout } from './repository'
import { loadWeighInsForLocalDate } from '../weight/repository'
import { planStarterSeed, starterExercises } from './starterLibrary'
import type { Exercise, StrengthSet, WorkoutDraft } from './types'

const exercise: Exercise = {
  id: 'pull-up', userId: 'owner', name: 'Custom Lift', trackingType: 'repetitions', loadMode: 'weight_reps',
  usesBodyweight: true, majorMuscleGroups: ['Back'], muscleTags: ['Lats'], isCompound: true,
  archived: false, createdAt: '', updatedAt: '', usageCount: 0, lastUsedAt: null,
}
const main: StrengthSet = {
  id: 'main', exerciseId: exercise.id, setOrder: 1, trackingType: 'repetitions',
  weight: 45, weightUnit: 'lb', reps: 8, bodyweight: 86.25, bodyweightUnit: 'kg',
}
const block = { key: 'block', exercise, sets: [main] }
const row = (period: string, weight: number, unit: 'lb' | 'kg' = 'lb') => ({period, weight, unit})

it('prefers the latest valid Evening, otherwise the latest valid Morning, and allows no reading', () => {
  const morning = row('morning', 180)
  const evening = row('evening', 185)
  expect(suggestedBodyweight([morning], 'lb')).toEqual({bodyweight: 180, bodyweightUnit: 'lb'})
  expect(suggestedBodyweight([evening], 'lb')).toEqual({bodyweight: 185, bodyweightUnit: 'lb'})
  expect(suggestedBodyweight([morning, row('evening', Infinity), evening, row('evening', 183)], 'lb'))
    .toEqual({bodyweight: 185, bodyweightUnit: 'lb'})
  expect(suggestedBodyweight([morning, row('morning', 178)], 'lb').bodyweight).toBe(180)
  expect(suggestedBodyweight([row('morning', 0), row('evening', NaN)], 'lb')).toEqual({})
  expect(suggestedBodyweight([], 'lb')).toEqual({})
})

it('converts only a copy into the display unit', () => {
  const reading = Object.freeze(row('evening', 190.5))
  expect(suggestedBodyweight([reading], 'kg').bodyweight).toBeCloseTo(86.40934, 4)
  expect(reading).toEqual(row('evening', 190.5))
})

it('scopes lookup by owner and a local-day interval with deterministic ordering', async () => {
  const result = [{id:'reading', measured_at:'2026-11-01T23:00:00Z', period:'evening', weight:191.5, weight_unit:'lb'}]
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
    lt: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn().mockResolvedValue({data: result}),
  }
  const from = vi.fn().mockReturnValue(query)
  const client = {from} as unknown as SupabaseClient
  expect(await loadWeighInsForLocalDate(client, 'owner', '2026-11-01')).toMatchObject([{weight:191.5, unit:'lb'}])
  expect(from).toHaveBeenCalledWith('weigh_ins')
  expect(query.eq).toHaveBeenCalledWith('user_id', 'owner')
  expect(query.gte).toHaveBeenCalledWith('measured_at', new Date(2026,10,1).toISOString())
  expect(query.lt).toHaveBeenCalledWith('measured_at', new Date(2026,10,2).toISOString())
  expect(query.order.mock.calls.map(([column]) => column)).toEqual(['measured_at', 'created_at', 'id'])
  query.range.mockResolvedValueOnce({error: new Error('offline')})
  await expect(loadWeighInsForLocalDate(client, 'owner', '2026-11-01')).rejects.toThrow('offline')
})

it('refreshes an automatic suggestion while preserving manual values and cleared values', () => {
  const manual = {...main, bodyweightLocked:true}
  const cleared = {...manual, bodyweight:undefined, bodyweightUnit:undefined}
  const sets = [main, manual, cleared]
  expect(applyBodyweightSuggestion({...block, sets}, {bodyweight:190, bodyweightUnit:'lb'}).sets).toEqual([
    {...main, bodyweight:190, bodyweightUnit:'lb'}, manual, cleared,
  ])
  expect(applyBodyweightSuggestion(block, {}).sets[0].bodyweight).toBeUndefined()
})

it('retains compatible context and warns before discarding it on incompatible exercise changes', () => {
  const other = {...exercise, id:'chin-up'}
  const ineligible = {...other, usesBodyweight:false}
  const distance = {...other, trackingType:'distance'} as const
  expect(supportsBodyweight(distance)).toBe(false)
  expect(exerciseChangeWarning(exercise, other, true)).toBe('')
  expect(changeExercise(block, other).sets[0].bodyweight).toBe(86.25)
  for (const target of [ineligible, distance]) {
    expect(exerciseChangeWarning(exercise, target, true)).toContain('Bodyweight context will be cleared')
    expect(exerciseChangeWarning(exercise, target)).toContain('Bodyweight context will be cleared')
    expect(changeExercise(block, target).sets[0].bodyweight).toBeUndefined()
  }
  expect(main.bodyweight).toBe(86.25)
})

it('duplicates the main context and leaves PRs and counts independent of that context', () => {
  const drop = {...blankDropSet(main), id:'drop', weight:25, reps:9}
  const group = {...main, dropSets:[drop]}
  expect(duplicateSet(group)).toMatchObject({bodyweight:86.25, bodyweightUnit:'kg'})
  expect(duplicateSet(drop).bodyweight).toBeUndefined()
  expect(performances(group)[1].bodyweight).toBe(main.bodyweight)
  expect(performances(group).filter(isCountableMainSet)).toHaveLength(1)
  const performedAt = '2026-11-01T18:00:00Z'
  expect(detectRepetitionPrs([{...group, performedAt}])).toEqual(
    detectRepetitionPrs([{...group, bodyweight:undefined, bodyweightUnit:undefined, performedAt}]),
  )
})

it('round-trips decimal context and stores it only on main sets, including on a failed save', async () => {
  const parsed = parseWorkoutRows([{
    id:'w', performed_at:'2026-11-01T18:00:00Z', notes:null, duration_seconds:null, location:null,
    sets:[{id:'main', exercise_id:exercise.id, tracking_type:'repetitions', weight:45, weight_unit:'lb',
      reps:8, set_order:1, bodyweight:86.25, bodyweight_unit:'kg',
      exercise:{id:exercise.id, name:exercise.name, uses_bodyweight:true, tracking_type:'repetitions', load_mode:'weight_reps'},
      drop_sets:[{id:'drop', weight_unit:'lb', weight:25, reps:10, drop_order:1}]}],
  }])[0]
  const draft = workoutEditDraft(parsed)
  expect(draft.exercises[0].sets[0]).toMatchObject({bodyweight:86.25, bodyweightUnit:'kg', bodyweightLocked:true})
  const rpc = vi.fn().mockResolvedValue({error: Error('retry')})
  const before = structuredClone(draft)
  await expect(saveWorkout({rpc} as unknown as SupabaseClient,'owner',draft)).rejects.toThrow('retry')
  expect(draft).toEqual(before)
  const payload = rpc.mock.calls[0][1].p_sets[0]
  expect(payload).toMatchObject({bodyweight:86.25, bodyweight_unit:'kg', weight:45})
  expect(payload.drop_sets[0]).not.toHaveProperty('bodyweight')
  expect(renderToStaticMarkup(<SetText set={parsed.sets[0]} unit="lb" />)).toContain('Bodyweight: 86.25 kg')
  const empty = renderToStaticMarkup(<SetText set={{...main,bodyweight:undefined}} unit="lb" />)
  expect(empty).not.toMatch(/Bodyweight|undefined|null/)
  const cleared = workoutEditDraft({...parsed, sets:[{...parsed.sets[0], bodyweight:undefined, bodyweightUnit:undefined}]}).exercises[0]
  expect(applyBodyweightSuggestion(cleared, {bodyweight:190,bodyweightUnit:'lb'}).sets[0].bodyweight).toBeUndefined()
})

it.each([0, -1, NaN, Infinity])('rejects invalid context %s while allowing decimal pounds', bodyweight => {
  const draft: WorkoutDraft = {date:'2026-11-01', notes:'', locationId:null, exercises:[block]}
  expect(validateWorkout({...draft, exercises:[{...block, sets:[{...main, bodyweight}]}]})).toEqual(
    [expect.stringContaining('Bodyweight must be a positive finite number')],
  )
  expect(validateWorkout({...draft, exercises:[{...block, sets:[{...main, bodyweight:190.25, bodyweightUnit:'lb'}]}]})).toEqual([])
})

it('sends custom metadata on both exercise creation and editing', async () => {
  const rpc = vi.fn().mockResolvedValue({data:'exercise'})
  const client = {rpc} as unknown as SupabaseClient
  const input = {...exercise, loadMode:'weight_reps'} as const
  await saveExercise(client, 'owner', input)
  await saveExercise(client, 'owner', {...input, usesBodyweight:false}, exercise.id)
  expect(rpc.mock.calls.map(([,payload]) => [payload.p_exercise.id, payload.p_exercise.uses_bodyweight]))
    .toEqual([[null, true], [exercise.id, false]])
})

it('marks all eleven canonical movements and plans a private starter with exact defaults', () => {
  expect(starterExercises.filter(item => item.usesBodyweight).map(item => item.name).sort()).toEqual([
    'Assisted Chin Up','Assisted Dip','Assisted Pull Up','Chin Up','Dip','Leg Lift','Pull Up','Push Up',
    'Weighted Chin Up','Weighted Dip','Weighted Pull Up',
  ])
  const name = 'Dumbbell Overhead Extension'
  const pending = (names: string[], installed = false) => planStarterSeed(names, installed).filter(item => item.name === name)
  expect(pending([])).toEqual([{name, groups:['Arms'], tags:['Triceps'], compound:false, tracking:'repetitions', loadMode:'weight_reps', usesBodyweight:false}])
  expect(pending(['  dUmbbell   overhead extension '])).toHaveLength(0)
  expect(pending(['Seated Dumbbell Overhead Extension'])).toHaveLength(1)
  expect(pending([], true)).toHaveLength(0)
})
