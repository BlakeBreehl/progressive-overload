export function defaultReadingPeriod(now: Date): 'morning' | 'evening' {
  const hour = now.getHours()
  return hour >= 1 && hour < 13 ? 'morning' : 'evening'
}
