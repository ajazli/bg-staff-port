import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { pool } from '../db.js'
import { authenticate } from '../middleware/auth.js'
import { forgetUser, issueToken } from '../session.js'

const router = Router()

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body
    if (!username) return res.status(400).json({ error: 'Username required' })

    const { rows } = await pool.query('SELECT id, role, password_hash, must_set_pw, token_version FROM users WHERE id = $1', [username.trim().toLowerCase()])
    const user = rows[0]
    if (!user) return res.status(401).json({ error: 'Incorrect username or password.' })

    if (user.must_set_pw) return res.json({ ok: true, setupRequired: true, userId: user.id })

    const valid = await bcrypt.compare(password || '', user.password_hash || '')
    if (!valid) return res.status(401).json({ error: 'Incorrect username or password.' })

    res.json({ ok: true, token: issueToken(user) })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/setup-password', async (req, res) => {
  try {
    const { userId, password } = req.body
    if (!userId || !password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' })
    }
    const hash = await bcrypt.hash(password, 10)
    const { rows } = await pool.query(
      'UPDATE users SET password_hash = $1, must_set_pw = false WHERE id = $2 AND must_set_pw = true RETURNING id, role, token_version',
      [hash, userId]
    )
    if (!rows[0]) return res.status(403).json({ error: 'This account already has a password. Ask your manager to reset it.' })

    res.json({ ok: true, token: issueToken(rows[0]) })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.post('/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body
    if (!currentPassword || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' })
    }
    const { rows } = await pool.query('SELECT id, role, password_hash, must_set_pw, token_version FROM users WHERE id = $1', [req.user.userId])
    const user = rows[0]
    if (!user) return res.status(404).json({ error: 'User not found' })

    const valid = await bcrypt.compare(currentPassword, user.password_hash || '')
    if (!valid) return res.status(400).json({ error: 'Current password is incorrect.' })

    const hash = await bcrypt.hash(newPassword, 10)
    // Signs out every other device; this one gets a fresh token.
    const updated = await pool.query(
      'UPDATE users SET password_hash = $1, token_version = token_version + 1 WHERE id = $2 RETURNING id, role, token_version',
      [hash, req.user.userId]
    )
    forgetUser(req.user.userId)
    if (!updated.rows[0]) return res.status(404).json({ error: 'User not found' })
    res.json({ ok: true, token: issueToken(updated.rows[0]) })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

router.get('/me', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, name, initials, role FROM users WHERE id = $1', [req.user.userId])
    if (!rows[0]) return res.status(404).json({ error: 'User not found' })
    res.json(rows[0])
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
