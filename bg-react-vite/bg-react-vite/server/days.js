// Leave days can be part days. Two decimals at most, never below zero; null if it isn't a number.
export function cleanDays(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(Math.max(0, n) * 100) / 100 : null
}
