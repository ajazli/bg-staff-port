import { readSession } from '../session.js'

export async function authenticate(req, res, next) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing token' })
  let session
  try {
    session = await readSession(header.slice(7))
  } catch (err) {
    console.error(err)
    return res.status(500).json({ error: 'Server error' })
  }
  if (!session) return res.status(401).json({ error: 'Invalid or expired token' })
  req.user = { userId: session.user.id, role: session.user.role }
  if (session.renewedToken) res.setHeader('X-Renewed-Token', session.renewedToken)
  next()
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' })
  next()
}

export function requireAdminOrTeamLead(req, res, next) {
  if (req.user?.role !== 'admin' && req.user?.role !== 'team_lead') {
    return res.status(403).json({ error: 'Insufficient permissions' })
  }
  next()
}
