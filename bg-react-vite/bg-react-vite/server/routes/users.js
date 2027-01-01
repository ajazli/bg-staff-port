import { Router } from 'express'
import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { pool, transaction } from '../db.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { forgetUser } from '../session.js'
import { BadFile, removeFiles, storeUpload } from '../files.js'
import { cleanDays } from '../days.js'

const router = Router()

const CREWS = ['', 'kitchen', 'service']
const SELF_EDITABLE = ['avatarUrl', 'birthday', 'uniformQuantity']
router.use(authenticate)

// A PIN the admin hands over in person. Only its hash is stored, and it works once.
async function newPin() {
  const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
  return { pin, hash: await bcrypt.hash(pin, 10) }
}

// Create user (admin only)
router.post('/', requireAdmin, async (req, res) => {
  try {
    const { name, username, role, crew = '', branchIds = [], reportsTo = null } = req.body
    if (!name || !username) return res.status(400).json({ error: 'Name and username required' })
    if (!CREWS.includes(crew)) return res.status(400).json({ error: 'Crew must be kitchen or service' })
    const id       = username.trim().toLowerCase().replace(/\s+/g, '')
    const initials = name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase()

    const { pin, hash } = await newPin()
    await transaction(async (client) => {
      await client.query(
        `INSERT INTO users (id, name, initials, role, must_set_pw, branch_ids, reports_to, expected_start, expected_end, work_days, setup_pin_hash, crew)
         VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,'[1,2,3,4,5]',$9,$10)`,
        [id, name, initials, role || 'staff', JSON.stringify(branchIds), reportsTo || null,
         role === 'admin' ? '' : '09:00', role === 'admin' ? '' : '18:00', hash, crew]
      )
      const LEAVE_TYPES = [
        ['Annual Leave',14],['Sick Leave',14],['Hospitalisation Leave',60],['Childcare Leave',6],
        ['Maternity Leave',112],['Paternity Leave',14],['NS Leave',0],['Compassionate Leave',3],
        ['Unpaid Leave',0],['PH Off-in-Lieu',0],
      ]
      for (const [lt, days] of LEAVE_TYPES) {
        await client.query(
          'INSERT INTO leave_balances (user_id, leave_type, total, used) VALUES ($1,$2,$3,0)',
          [id, lt, days]
        )
      }
    })
    res.status(201).json({ id, pin })
  } catch (err) {
    console.error(err)
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' })
    res.status(500).json({ error: 'Server error' })
  }
})

// Update user
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params
    // Non-admin users can only update themselves
    if (req.user.role !== 'admin' && req.user.userId !== id) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    const { name, role, crew, branchIds, reportsTo, expectedStart, expectedEnd, workDays, memo, avatarUrl, birthday, breakAllowanceMinutes, startDate, uniformQuantity } =
      req.user.role === 'admin'
        ? req.body
        : Object.fromEntries(SELF_EDITABLE.filter((k) => k in req.body).map((k) => [k, req.body[k]]))
    if (crew !== undefined && !CREWS.includes(crew)) return res.status(400).json({ error: 'Crew must be kitchen or service' })
    const initials = name ? name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase() : undefined

    const sets = []
    const vals = []
    let n = 1
    const add = (col, val) => { sets.push(`${col} = $${n++}`); vals.push(val) }

    if (name          !== undefined) { add('name', name); add('initials', initials) }
    if (role          !== undefined) add('role', role)
    if (crew          !== undefined) add('crew', crew)
    if (branchIds     !== undefined) add('branch_ids', JSON.stringify(branchIds))
    if (reportsTo     !== undefined) add('reports_to', reportsTo || null)
    if (expectedStart !== undefined) add('expected_start', expectedStart)
    if (expectedEnd   !== undefined) add('expected_end', expectedEnd)
    if (workDays      !== undefined) add('work_days', JSON.stringify(workDays))
    if (memo          !== undefined) add('memo', memo)
    // The app sends the current photo's link back when the photo hasn't changed.
    const newPhoto = avatarUrl !== undefined && !String(avatarUrl).startsWith('/api/files/')
    let oldKey = null
    if (newPhoto) {
      const { rows: [before] } = await pool.query('SELECT avatar_key FROM users WHERE id = $1', [id])
      if (!before) return res.status(404).json({ error: 'User not found' })
      oldKey = before.avatar_key
      const photo = await storeUpload('avatar', avatarUrl)
      add('avatar_url', photo.inline)
      add('avatar_key', photo.key)
      sets.push('photo_version = photo_version + 1')
    }
    if (birthday              !== undefined) add('birthday', birthday || null)
    if (breakAllowanceMinutes !== undefined) add('break_allowance_minutes', Number(breakAllowanceMinutes) || 0)
    if (startDate             !== undefined) add('start_date', startDate || null)
    if (uniformQuantity       !== undefined) add('uniform_quantity', Math.max(0, Number(uniformQuantity) || 0))

    if (!sets.length && avatarUrl !== undefined) return res.json({ id })
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' })
    vals.push(id)
    const { rows } = await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${n} RETURNING id`, vals)
    forgetUser(id)
    if (!rows[0]) return res.status(404).json({ error: 'User not found' })
    removeFiles([oldKey])

    res.json(rows[0])
  } catch (err) {
    if (err instanceof BadFile) return res.status(400).json({ error: err.message })
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Delete user (admin only)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const { rows: files } = await pool.query(
      `SELECT avatar_key AS key FROM users WHERE id = $1
       UNION ALL SELECT attachment_key FROM leaves WHERE user_id = $1
       UNION ALL SELECT attachment_key FROM breakages WHERE user_id = $1`, [req.params.id]
    )
    await pool.query('DELETE FROM users WHERE id = $1', [req.params.id])
    forgetUser(req.params.id)
    removeFiles(files.map((f) => f.key))
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Reset password (admin only)
router.post('/:id/reset-password', requireAdmin, async (req, res) => {
  try {
    const { newPassword } = req.body
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' })
    }
    const hash = await bcrypt.hash(newPassword, 10)
    const { rows } = await pool.query(
      'UPDATE users SET password_hash = $1, must_set_pw = false, setup_pin_hash = NULL, token_version = token_version + 1 WHERE id = $2 RETURNING id',
      [hash, req.params.id]
    )
    forgetUser(req.params.id)
    if (!rows[0]) return res.status(404).json({ error: 'User not found' })
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Give someone a one-time PIN to choose a new password. Signs them out everywhere.
router.post('/:id/setup-pin', requireAdmin, async (req, res) => {
  try {
    if (req.params.id === req.user.userId) return res.status(400).json({ error: 'Use Change password for your own account.' })
    const { pin, hash } = await newPin()
    const { rowCount } = await pool.query(
      'UPDATE users SET setup_pin_hash=$1, password_hash=NULL, must_set_pw=true, token_version=token_version+1 WHERE id=$2',
      [hash, req.params.id]
    )
    forgetUser(req.params.id)
    if (!rowCount) return res.status(404).json({ error: 'User not found' })
    res.json({ pin })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

// Update leave balance (admin only)
router.put('/:id/balance', requireAdmin, async (req, res) => {
  try {
    const { leaveType, field, value } = req.body
    if (field !== 'total' && field !== 'used') return res.status(400).json({ error: 'Field must be total or used' })
    const days = cleanDays(value)
    if (days === null) return res.status(400).json({ error: 'Leave days must be a number, such as 9.5.' })
    const col = field === 'total' ? 'total' : 'used'
    await pool.query(
      `INSERT INTO leave_balances (user_id, leave_type, total, used) VALUES ($1,$2,$3,0)
       ON CONFLICT (user_id, leave_type) DO UPDATE SET ${col} = $4`,
      [req.params.id, leaveType, field === 'total' ? days : 0, days]
    )
    res.json({ ok: true })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
