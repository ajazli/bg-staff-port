import { Router } from 'express'
import { pool, transaction } from '../db.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { creditHoliday, isFirstClockIn, metresBetween, removeHolidayCredit, timing } from '../clock.js'
import { isDate, isTime, sgNow, toMins } from '../time.js'

const router = Router()
router.use(authenticate)

router.post('/clock-in', async (req, res) => {
  try {
    const uid = req.user.userId
    const { branchId, lat, lng } = req.body

    const { rows: [branch] } = await pool.query('SELECT * FROM branches WHERE id = $1', [branchId])
    if (!branch) return res.status(400).json({ error: 'Branch not found' })

    const now = sgNow()
    let { rows: [shift] } = await pool.query('SELECT * FROM schedules WHERE user_id=$1 AND date=$2', [uid, now.date])
    const hasLocation = branch.lat !== null && branch.lng !== null
    let locOk = false

    if (req.user.role !== 'admin') {
      // 1. Must have a shift scheduled today, except for their first clock-in
      if (!shift && !(await isFirstClockIn(pool, uid, now.date))) return res.status(403).json({ error: 'You are not scheduled to work today.' })

      // 2. Blocked once the shift has ended. There is no earliest time.
      if (shift?.start_time && shift.end_time && now.mins >= toMins(shift.end_time)) {
        return res.status(403).json({ error: `Your shift ended at ${shift.end_time}. Contact your manager if this is an error.` })
      }

      // 3. Must not be on approved leave today
      const { rowCount: onLeave } = await pool.query(
        `SELECT 1 FROM leaves WHERE user_id=$1 AND status='approved' AND start_date <= $2::date AND end_date >= $2::date`,
        [uid, now.date]
      )
      if (onLeave) return res.status(403).json({ error: 'You are on approved leave today. Contact your manager if this is an error.' })
    }

    // 4. Must be at the branch. The distance is worked out here, not on the phone.
    if (hasLocation) {
      const known = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      const distance = known ? metresBetween(lat, lng, Number(branch.lat), Number(branch.lng)) : Infinity
      locOk = distance <= branch.radius
      if (!locOk && req.user.role !== 'admin') {
        return res.status(403).json({
          error: known
            ? `Too far: you are ${Math.round(distance)}m from ${branch.name} (max ${branch.radius}m).`
            : 'We couldn\'t check your location. Refresh this page, then clock in again.',
        })
      }
    }

    const { rows: [user] } = await pool.query('SELECT expected_start, expected_end FROM users WHERE id=$1', [uid])

    const result = await transaction(async (client) => {
      if (!shift && req.user.role !== 'admin') {
        await client.query(
          `INSERT INTO schedules (user_id, date, branch_id, note, source) VALUES ($1,$2,$3,'Added at clock-in','clockin')
           ON CONFLICT (user_id, date) DO NOTHING`, [uid, now.date, branch.id]
        );
        ({ rows: [shift] } = await client.query('SELECT * FROM schedules WHERE user_id=$1 AND date=$2', [uid, now.date]))
      }
      const t = timing(shift, user, now.time)
      // The first clock-in of the day is the one that counts.
      const { rows: [added] } = await client.query(
        `INSERT INTO attendance
           (user_id, date, in_time, status, branch_id, branch_name, loc_ok, expected_start, expected_end, late_minutes, is_late)
         VALUES ($1,$2,$3,'complete',$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (user_id, date) DO NOTHING RETURNING id`,
        [uid, now.date, now.time, branch.id, branch.name, locOk, t.start, t.end, t.late, t.isLate]
      )
      if (!added) {
        const { rows: [first] } = await client.query('SELECT * FROM attendance WHERE user_id=$1 AND date=$2', [uid, now.date])
        await startSession(client, uid, now.date, first, false)
        return { first, holiday: '' }
      }
      const holiday = await creditHoliday(client, uid, now.date)
      const { rows: [first] } = await client.query('SELECT * FROM attendance WHERE id=$1', [added.id])
      await startSession(client, uid, now.date, first, true)
      return { first, holiday }
    })

    const { rows: [session] } = await pool.query('SELECT * FROM active_sessions WHERE user_id=$1', [uid])
    res.json({
      ok: true, branchId: result.first.branch_id, branchName: result.first.branch_name, locOk: result.first.loc_ok,
      startedAt: session?.started_at || new Date().toISOString(), holiday: result.holiday,
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Shows someone as on shift. An existing session from today is kept unless restart is set.
async function startSession(client, uid, date, record, restart) {
  await client.query(
    `INSERT INTO active_sessions (user_id, started_at, branch_id, branch_name, loc_ok, role_of_day)
     VALUES ($1, ($2::text || ' ' || $3::text)::timestamp AT TIME ZONE 'Asia/Singapore', $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE SET started_at=EXCLUDED.started_at, branch_id=EXCLUDED.branch_id,
       branch_name=EXCLUDED.branch_name, loc_ok=EXCLUDED.loc_ok, on_break=false, break_started_at=NULL,
       total_break_minutes=0, role_of_day=EXCLUDED.role_of_day
     WHERE $8::boolean OR (active_sessions.started_at AT TIME ZONE 'Asia/Singapore')::date < $2::text::date`,
    [uid, date, record.in_time, record.branch_id, record.branch_name, record.loc_ok, record.role_of_day, restart]
  )
}

const logChange = (client, uid, date, from, to, reason, by) => client.query(
  'INSERT INTO attendance_changes (user_id, date, old_time, new_time, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6)',
  [uid, date, from, to, reason, by]
)

// Correct a clock-in, or add one that was missed.
router.put('/:userId/:date', requireAdmin, async (req, res) => {
  try {
    const { userId, date } = req.params
    const { inTime, branchId } = req.body
    const reason = String(req.body.reason || '').trim().slice(0, 500)
    const now = sgNow()
    if (!isDate(date) || !isTime(inTime)) return res.status(400).json({ error: 'Enter a valid time.' })
    if (!reason) return res.status(400).json({ error: 'Please give a reason.' })
    if (date > now.date || (date === now.date && inTime > now.time)) return res.status(400).json({ error: 'That time hasn\'t happened yet.' })

    const status = await transaction(async (client) => {
      const { rows: [user] } = await client.query('SELECT expected_start, expected_end FROM users WHERE id=$1 FOR UPDATE', [userId])
      if (!user) return 404
      const { rows: [before] } = await client.query('SELECT * FROM attendance WHERE user_id=$1 AND date=$2', [userId, date])
      const { rows: [shift] } = await client.query('SELECT * FROM schedules WHERE user_id=$1 AND date=$2', [userId, date])
      const { rows: [branch] } = await client.query('SELECT id, name FROM branches WHERE id=$1', [branchId || before?.branch_id || shift?.branch_id || null])
      if (!before && !branch) return 400
      const t = timing(shift, user, inTime)
      const { rows: [after] } = await client.query(
        `INSERT INTO attendance
           (user_id, date, in_time, status, branch_id, branch_name, loc_ok, expected_start, expected_end, late_minutes, is_late, corrected)
         VALUES ($1,$2,$3,'complete',$4,$5,false,$6,$7,$8,$9,true)
         ON CONFLICT (user_id, date) DO UPDATE
           SET in_time=$3, branch_id=$4, branch_name=$5, expected_start=$6, expected_end=$7, late_minutes=$8, is_late=$9, corrected=true
         RETURNING *`,
        [userId, date, inTime, branch?.id ?? before.branch_id, branch?.name ?? before.branch_name, t.start, t.end, t.late, t.isLate]
      )
      if (!before) await creditHoliday(client, userId, date)
      if (date === now.date) {
        await startSession(client, userId, date, after, false)
        await client.query(
          `UPDATE active_sessions SET started_at=($2::text || ' ' || $3::text)::timestamp AT TIME ZONE 'Asia/Singapore', branch_id=$4, branch_name=$5 WHERE user_id=$1`,
          [userId, date, inTime, after.branch_id, after.branch_name]
        )
      }
      await logChange(client, userId, date, before?.in_time ?? null, inTime, reason, req.user.userId)
      return 200
    })
    if (status === 404) return res.status(404).json({ error: 'User not found' })
    if (status === 400) return res.status(400).json({ error: 'Choose a branch.' })
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Add the day in lieu for a public holiday that was worked but not credited.
router.post('/:userId/:date/holiday', requireAdmin, async (req, res) => {
  try {
    const { userId, date } = req.params
    if (!isDate(date)) return res.status(400).json({ error: 'Invalid date.' })
    const holiday = await transaction((client) => creditHoliday(client, userId, date))
    if (!holiday) return res.status(409).json({ error: 'Nothing to add for that day.' })
    res.json({ ok: true, holiday })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Remove a clock-in that should never have been recorded.
router.delete('/:userId/:date', requireAdmin, async (req, res) => {
  try {
    const { userId, date } = req.params
    const reason = String(req.body?.reason || '').trim().slice(0, 500)
    if (!isDate(date)) return res.status(400).json({ error: 'Invalid date.' })
    if (!reason) return res.status(400).json({ error: 'Please give a reason.' })
    const removed = await transaction(async (client) => {
      const { rows: [gone] } = await client.query('DELETE FROM attendance WHERE user_id=$1 AND date=$2 RETURNING in_time, ph_credit_added', [userId, date])
      if (!gone) return false
      if (gone.ph_credit_added) await removeHolidayCredit(client, userId)
      await client.query(`DELETE FROM schedules WHERE user_id=$1 AND date=$2 AND source='clockin'`, [userId, date])
      if (date === sgNow().date) await client.query('DELETE FROM active_sessions WHERE user_id=$1', [userId])
      await logChange(client, userId, date, gone.in_time, null, reason, req.user.userId)
      return true
    })
    if (!removed) return res.status(404).json({ error: 'No clock-in on that day.' })
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/role-of-day', async (req, res) => {
  try {
    const uid  = req.user.userId
    const { role } = req.body
    if (!role) return res.status(400).json({ error: 'Role required' })
    const { rowCount } = await pool.query(
      'UPDATE active_sessions SET role_of_day=$1 WHERE user_id=$2', [role, uid]
    )
    if (!rowCount) return res.status(400).json({ error: 'No active clock-in session' })
    await pool.query(
      `UPDATE attendance a SET role_of_day=$1 FROM active_sessions s
       WHERE s.user_id=$2 AND a.user_id=s.user_id
         AND a.date=(s.started_at AT TIME ZONE 'Asia/Singapore')::date`,
      [role, uid]
    )
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})


router.post('/break-start', async (req, res) => {
  try {
    const uid = req.user.userId
    const { rows } = await pool.query('SELECT * FROM active_sessions WHERE user_id=$1', [uid])
    const session = rows[0]
    if (!session) return res.status(400).json({ error: 'No active clock-in session' })
    if (session.on_break) return res.status(400).json({ error: 'Already on break' })

    // Feature 4: check if break is allowed for today's shift
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
    const { rows: schedRows } = await pool.query('SELECT break_allowed FROM schedules WHERE user_id=$1 AND date=$2', [uid, today])
    if (schedRows[0] && schedRows[0].break_allowed === false) {
      return res.status(403).json({ error: 'Break not allowed for your shift today' })
    }

    await pool.query(
      'UPDATE active_sessions SET on_break=true, break_started_at=NOW() WHERE user_id=$1', [uid]
    )
    res.json({ ok: true, breakStartedAt: new Date().toISOString() })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/break-end', async (req, res) => {
  try {
    const uid = req.user.userId
    const { rows } = await pool.query('SELECT * FROM active_sessions WHERE user_id=$1', [uid])
    const session = rows[0]
    if (!session) return res.status(400).json({ error: 'No active clock-in session' })
    if (!session.on_break) return res.status(400).json({ error: 'Not on break' })
    const breakMins = session.break_started_at
      ? Math.max(0, Math.round((Date.now() - new Date(session.break_started_at)) / 60000))
      : 0
    await pool.query(
      `UPDATE active_sessions SET on_break=false, break_started_at=NULL,
       total_break_minutes=total_break_minutes+$1 WHERE user_id=$2`,
      [breakMins, uid]
    )
    await pool.query(
      `UPDATE attendance a SET break_minutes=s.total_break_minutes FROM active_sessions s
       WHERE s.user_id=$1 AND a.user_id=s.user_id
         AND a.date=(s.started_at AT TIME ZONE 'Asia/Singapore')::date`,
      [uid]
    )
    res.json({ ok: true, breakMinutes: breakMins })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
