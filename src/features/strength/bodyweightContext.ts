import { convertWeight, type WeightUnit } from '../../lib/weightUnits'
import type { Exercise, StrengthSet, WorkoutExercise } from './types'

export function supportsBodyweight(exercise: Exercise | null) {
  return exercise?.trackingType === 'repetitions' && exercise.usesBodyweight === true
}

export type BodyweightContext = Pick<StrengthSet, 'bodyweight' | 'bodyweightUnit'>

export function bodyweightText({bodyweight, bodyweightUnit}: BodyweightContext) {
  return bodyweight !== undefined && Number.isFinite(bodyweight) && bodyweight > 0 && bodyweightUnit
    ? bodyweight + ' ' + bodyweightUnit : undefined
}

export function suggestedBodyweight(readings: {period: string; weight: number; unit: WeightUnit}[], unit: WeightUnit): BodyweightContext {
  // The repository orders each period by performed time, saved time, then ID.
  const valid = readings.filter(reading => Number.isFinite(reading.weight) && reading.weight > 0 &&
    (reading.unit === 'lb' || reading.unit === 'kg'))
  const reading = valid.find(row => row.period === 'evening') ?? valid.find(row => row.period === 'morning')
  if (!reading) return {}
  const bodyweight = convertWeight(reading.weight, reading.unit, unit)
  return bodyweight > 0 && Number.isFinite(bodyweight) ? {bodyweight, bodyweightUnit: unit} : {}
}

export function applyBodyweightSuggestion(block: WorkoutExercise, suggestion: BodyweightContext): WorkoutExercise {
  if (!supportsBodyweight(block.exercise)) return block
  return {...block, sets: block.sets.map(set => set.bodyweightLocked ? set : {
    ...set, bodyweight: suggestion.bodyweight, bodyweightUnit: suggestion.bodyweightUnit,
  })}
}
