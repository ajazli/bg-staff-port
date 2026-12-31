import jwt from 'jsonwebtoken'
import { pool } from './db.js'

const HOUR = 3600
const DAY  = 24 * HOUR
const ADMIN_TTL = 12 * HOUR
const STAFF_TTL = 30 * DAY

const ttlFor = (role) => (role === 'admin' ? ADMIN_TTL : STAFF_TTL)
const nowSec = () => Math.floor(Date.now() / 1000)

export function issueToken(user) {
  return jwt.sign(
    { userId: user.id, role: user.role, v: user.token_version },
    process.env.JWT_SECRET,
    { expiresIn: ttlFor(user.role) }
  )
}

// Short cache so most requests don't need an extra database round trip.
// Routes that change a role, password or account call forgetUser() so it applies at once.
const CACHE_MS = 60_000
const cache = new Map()

export const forgetUser = (id) => cache.delete(id)

async function currentUser(id) {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user
  const { rows } = await pool.query('SELECT id, role, token_version FROM users WHERE id = $1', [id])
  if (!rows[0]) { cache.delete(id); return null }
  cache.set(id, { user: rows[0], at: Date.now() })
  return rows[0]
}

// Returns null when the token is no longer good. Database errors are thrown,
// so an outage is never mistaken for a signed-out user.
export async function readSession(token) {
  let claims
  try { claims = jwt.verify(token, process.env.JWT_SECRET) } catch { return null }

  const user = await currentUser(claims.userId)
  // Tokens issued before versions existed count as version 0.
  if (!user || (claims.v ?? 0) !== user.token_version) return null

  // Someone promoted to admin must not keep a 30-day session.
  if (user.role === 'admin' && nowSec() - claims.iat > ADMIN_TTL) return null

  // Staff sessions slide: renew at most about once a day. Admin sessions never renew.
  const renew = user.role !== 'admin' && claims.exp - nowSec() < STAFF_TTL - DAY
  return { user, renewedToken: renew ? issueToken(user) : null }
}
