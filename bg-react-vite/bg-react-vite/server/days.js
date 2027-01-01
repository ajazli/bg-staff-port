// Leave days can be part days. Two decimals at most, never below zero; null if it isn't a number.
export function cleanDays(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(Math.max(0, n) * 100) / 100 : null
}

const round = (n) => Math.round(n * 100) / 100

// Days of a leave that fall in one year, so leave over New Year counts in both.
export function daysInYear(start, end, year) {
  const from = start > `${year}-01-01` ? start : `${year}-01-01`
  const to = end < `${year}-12-31` ? end : `${year}-12-31`
  return from > to ? 0 : Math.round((new Date(to) - new Date(from)) / 86400000) + 1
}

// Approved days of one leave type taken in one year.
export const takenIn = (leaves, type, year) => (leaves || [])
  .filter((l) => l.status === 'approved' && l.type === type)
  .reduce((sum, l) => sum + daysInYear(l.start, l.end, year), 0)

// What a request leaves over: each year it touches is checked, and the tightest one returned.
export function checkRequest(bal, leaves, type, start, end) {
  const checks = []
  for (let year = Number(start.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) {
    const left = round((bal?.carried || 0) + (bal?.total || 0) - takenIn(leaves, type, year))
    const asked = daysInYear(start, end, year)
    checks.push({ year, asked, left, after: round(left - asked) })
  }
  return checks.reduce((a, b) => (b.after < a.after ? b : a))
}
