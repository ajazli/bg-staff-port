import { Router } from 'express'
import { pool, transaction } from '../db.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { skipDay, unskipDay } from '../roster.js'
import { dateStr, sgNow } from '../time.js'

const router = Router()
router.use(authenticate)

class Refused extends Error {
  constructor(message, status = 409) { super(message); this.status = status }
}
const handle = (fn) => async (req, res) => {
  try { res.json(await fn(req)) } catch (err) {
    if (err instanceof Refused) return res.status(err.status).json({ error: err.message })
    if (err.code === '23505') return res.status(409).json({ error: 'One of you already has a shift that day.' })
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
}

const content = (s) => [s.branch_id, s.template_id, s.start_time, s.end_time].join('|')
const snapshot = (s) => ({ branchId: s.branch_id, templateId: s.template_id, startTime: s.start_time, endTime: s.end_time, source: s.source })
const sameShift = (s, snap) => content(s) === [snap.branchId, snap.templateId, snap.startTime, snap.endTime].join('|')

// Everything needed to judge a swap: who already works, and who is on approved leave, on which days.
async function loadDays(db, userIds) {
  const today = sgNow().date
  const [shifts, leaves] = [
    await db.query('SELECT * FROM schedules WHERE user_id = ANY($1) AND date >= $2 ORDER BY date', [userIds, today]),
    await db.query(`SELECT user_id, start_date, end_date FROM leaves WHERE user_id = ANY($1) AND status='approved' AND end_date >= $2`, [userIds, today]),
  ]
  const working = new Set(shifts.rows.map((s) => `${s.user_id}|${dateStr(s.date)}`))
  const away = leaves.rows.map((l) => ({ uid: l.user_id, from: dateStr(l.start_date), to: dateStr(l.end_date) }))
  return {
    today, shifts: shifts.rows,
    works: (uid, d) => working.has(`${uid}|${d}`),
    onLeave: (uid, d) => away.some((l) => l.uid === uid && l.from <= d && l.to >= d),
  }
}

// Why two shifts can't be swapped, or null if they can.
function problem(days, a, b) {
  const [da, db] = [dateStr(a.date), dateStr(b.date)]
  if (da <= days.today || db <= days.today) return 'Only shifts from tomorrow onwards can be swapped.'
  if (da === db) return content(a) === content(b) ? 'Those shifts are the same.' : null
  if (days.works(a.user_id, db) || days.works(b.user_id, da)) return 'One of you already has a shift that day.'
  if (days.onLeave(a.user_id, db) || days.onLeave(b.user_id, da)) return 'One of you is on approved leave that day.'
  return null
}

// Colleagues' shifts that could be swapped for one of mine. Never includes shift times.
router.get('/options/:shiftId', handle(async (req) => {
  const uid = req.user.userId
  const { rows: [mine] } = await pool.query('SELECT * FROM schedules WHERE id=$1 AND user_id=$2', [req.params.shiftId, uid])
  if (!mine) throw new Refused('This shift is no longer on your schedule.', 404)
  const { rows: people } = await pool.query(`SELECT id, name FROM users WHERE role <> 'admin' ORDER BY name`)
  const days = await loadDays(pool, people.map((p) => p.id))
  return people.filter((p) => p.id !== uid).map((p) => ({
    userId: p.id, name: p.name,
    shifts: days.shifts
      .filter((s) => s.user_id === p.id && !days.onLeave(p.id, dateStr(s.date)) && !problem(days, mine, s))
      .map((s) => ({ id: s.id, date: dateStr(s.date), branchId: s.branch_id, templateId: s.template_id })),
  })).filter((p) => p.shifts.length)
}))

router.post('/', handle(async (req) => transaction(async (client) => {
  const { shiftId, withShiftId } = req.body
  const { rows } = await client.query('SELECT * FROM schedules WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[shiftId, withShiftId]])
  const mine = rows.find((s) => s.id === shiftId && s.user_id === req.user.userId)
  const theirs = rows.find((s) => s.id === withShiftId && s.user_id !== req.user.userId)
  if (!mine || !theirs) throw new Refused('One of these shifts has changed. Please choose again.')
  const { rows: [other] } = await client.query('SELECT role FROM users WHERE id=$1', [theirs.user_id])
  if (other.role === 'admin') throw new Refused('That shift can\'t be swapped.')
  const why = problem(await loadDays(client, [mine.user_id, theirs.user_id]), mine, theirs)
  if (why) throw new Refused(why)
  const { rowCount: asked } = await client.query(
    `SELECT 1 FROM shift_swaps WHERE status='pending' AND from_shift_id=$1 AND to_shift_id=$2`, [mine.id, theirs.id]
  )
  if (asked) throw new Refused('You have already asked for this swap.')
  const { rows: [swap] } = await client.query(
    `INSERT INTO shift_swaps (from_user, to_user, from_shift_id, to_shift_id, from_date, to_date, from_shift, to_shift)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [mine.user_id, theirs.user_id, mine.id, theirs.id, dateStr(mine.date), dateStr(theirs.date), snapshot(mine), snapshot(theirs)]
  )
  return { id: swap.id }
})))

// Give each shift to the other person. Both rows keep their id.
async function exchange(client, a, b, sources) {
  await client.query('DELETE FROM schedules WHERE id = ANY($1)', [[a.id, b.id]])
  for (const [s, owner, source] of [[a, b.user_id, sources[0]], [b, a.user_id, sources[1]]]) {
    await client.query(
      `INSERT INTO schedules (id, user_id, date, branch_id, template_id, start_time, end_time, note, break_allowed, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [s.id, owner, dateStr(s.date), s.branch_id, s.template_id, s.start_time, s.end_time, s.note, s.break_allowed, source]
    )
  }
}

async function lockSwap(client, id, status) {
  // One swap at a time, so two answers for the same shift can't block each other.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('shift-swaps'))`)
  const { rows: [swap] } = await client.query('SELECT * FROM shift_swaps WHERE id=$1 FOR UPDATE', [id])
  if (!swap) throw new Refused('Swap not found.', 404)
  if (swap.status !== status) throw new Refused('This swap has already been dealt with. Please refresh.')
  const { rows } = await client.query('SELECT * FROM schedules WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[swap.from_shift_id, swap.to_shift_id]])
  return { swap, a: rows.find((s) => s.id === swap.from_shift_id), b: rows.find((s) => s.id === swap.to_shift_id) }
}

router.post('/:id/accept', handle(async (req) => transaction(async (client) => {
  const { swap, a, b } = await lockSwap(client, req.params.id, 'pending')
  if (swap.to_user !== req.user.userId) throw new Refused('Forbidden', 403)
  const intact = a && b && a.user_id === swap.from_user && b.user_id === swap.to_user
    && dateStr(a.date) === dateStr(swap.from_date) && dateStr(b.date) === dateStr(swap.to_date)
    && sameShift(a, swap.from_shift) && sameShift(b, swap.to_shift)
  if (!intact) throw new Refused('One of these shifts has changed since the request was sent, so it can\'t be swapped.')
  const why = problem(await loadDays(client, [a.user_id, b.user_id]), a, b)
  if (why) throw new Refused(why)

  await exchange(client, a, b, ['swap', 'swap'])
  if (dateStr(a.date) !== dateStr(b.date)) {
    // Stops the usual week from putting the given-away days back.
    await skipDay(client, a.user_id, dateStr(a.date), 'swap')
    await skipDay(client, b.user_id, dateStr(b.date), 'swap')
  }
  await client.query(`UPDATE shift_swaps SET status='accepted', decided_at=NOW() WHERE id=$1`, [swap.id])
  await client.query(
    `UPDATE shift_swaps SET status='cancelled', decided_at=NOW()
     WHERE status='pending' AND (from_shift_id = ANY($1) OR to_shift_id = ANY($1))`, [[a.id, b.id]]
  )
  return { ok: true }
})))

const close = (status, who) => handle(async (req) => {
  const { rowCount } = await pool.query(
    `UPDATE shift_swaps SET status=$1, decided_at=NOW() WHERE id=$2 AND ${who}=$3 AND status='pending'`,
    [status, req.params.id, req.user.userId]
  )
  if (!rowCount) throw new Refused('This swap has already been dealt with. Please refresh.')
  return { ok: true }
})
router.post('/:id/decline', close('declined', 'to_user'))
router.post('/:id/cancel', close('cancelled', 'from_user'))

router.post('/:id/undo', requireAdmin, handle(async (req) => transaction(async (client) => {
  const { swap, a, b } = await lockSwap(client, req.params.id, 'accepted')
  const intact = a && b && a.user_id === swap.to_user && b.user_id === swap.from_user && a.source === 'swap' && b.source === 'swap'
  if (!intact) throw new Refused('One of these shifts has changed since the swap. Please edit the roster instead.')
  const [da, db] = [dateStr(a.date), dateStr(b.date)]
  const days = await loadDays(client, [a.user_id, b.user_id])
  if (da <= days.today || db <= days.today) throw new Refused('Only swaps for tomorrow onwards can be undone.')
  if (da !== db && (days.works(swap.from_user, da) || days.works(swap.to_user, db))) {
    throw new Refused('One of them now has another shift that day. Please edit the roster instead.')
  }
  await exchange(client, a, b, [swap.from_shift.source, swap.to_shift.source])
  await unskipDay(client, swap.from_user, da)
  await unskipDay(client, swap.to_user, db)
  await client.query(`UPDATE shift_swaps SET status='undone', undone_at=NOW() WHERE id=$1`, [swap.id])
  return { ok: true }
})))

router.post('/seen', requireAdmin, handle(async () => {
  await pool.query(`UPDATE shift_swaps SET admin_seen=true WHERE status='accepted' AND NOT admin_seen`)
  return { ok: true }
}))

export default router
