// The café runs on Singapore time whatever the server's clock is set to.
const DAY_MS = 86_400_000
const sgt = (at) => new Date(at.getTime() + 8 * 3600_000)

export function sgNow(at = new Date()) {
  const iso = sgt(at).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), mins: toMins(iso.slice(11, 16)) }
}

export function toMins(time) {
  const [h, m] = String(time).split(':').map(Number)
  return h * 60 + m
}

export const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s || '') && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
export const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '')
export const addDays = (date, n) => new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10)
export const dateStr = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10))
