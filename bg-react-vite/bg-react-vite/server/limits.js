// Slows down password and PIN guessing. Counts are kept in memory, which is enough for one server.
const WINDOW_MS = 15 * 60_000
const PER_DEVICE = 10     // tries for one account from one connection
const PER_ACCOUNT = 60    // tries for one account from everywhere
const tries = new Map()

setInterval(() => {
  const now = Date.now()
  for (const [key, t] of tries) if (t.until < now) tries.delete(key)
}, WINDOW_MS).unref()

function count(key) {
  const now = Date.now()
  let t = tries.get(key)
  if (!t || t.until < now) { t = { n: 0, until: now + WINDOW_MS }; tries.set(key, t) }
  t.n++
  return t.n
}

export const TOO_MANY = 'Too many tries. Please wait 15 minutes, or ask your manager to reset your password.'

// Counts the try before the password is checked, so many tries at once can't slip through.
// Returns null when over the limit; otherwise call ok() if the password was right.
export function takeTry(req, account) {
  const id = String(account).trim().toLowerCase().slice(0, 100)
  const all = `a:${id}`
  const own = `d:${id}:${req.headers['x-real-ip'] || req.ip}`
  if (count(own) > PER_DEVICE || count(all) > PER_ACCOUNT) return null
  return { ok() { tries.delete(own); const t = tries.get(all); if (t) t.n-- } }
}
