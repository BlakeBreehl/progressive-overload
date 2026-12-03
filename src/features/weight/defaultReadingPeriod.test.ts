import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { defaultReadingPeriod } from './defaultReadingPeriod'

it.each([
  [0, 59, 59, 'evening'],
  [1, 0, 0, 'morning'],
  [12, 59, 59, 'morning'],
  [13, 0, 0, 'evening'],
] as const)('uses local time at %i:%i:%i', (hour, minute, second, period) => {
  expect(defaultReadingPeriod(new Date(2026, 11, 3, hour, minute, second))).toBe(period)
})

it('classifies the same instant differently in UTC and New York', () => {
  const source = `import { defaultReadingPeriod } from './src/features/weight/defaultReadingPeriod.ts';
    console.log(defaultReadingPeriod(new Date('2026-12-03T17:59:59Z')))`
  const run = (TZ: string) => execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    env: { ...process.env, TZ }, encoding: 'utf8',
  }).trim()
  expect(run('UTC')).toBe('evening')
  expect(run('America/New_York')).toBe('morning')
})
