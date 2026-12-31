import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../middleware/auth.js'
import { BadFile, fileUrl, storeUpload } from '../files.js'

const router = Router()
router.use(authenticate)

// Submit a breakage report
router.post('/', async (req, res) => {
  try {
    const uid = req.user.userId
    const { date, time = '', reason, attachmentName = '', attachmentUrl = '' } = req.body
    if (!date || !reason?.trim()) {
      return res.status(400).json({ error: 'Date and reason are required' })
    }
    const file = await storeUpload('breakage', attachmentUrl)
    const { rows } = await pool.query(
      `INSERT INTO breakages (user_id, date, time, reason, attachment_name, attachment_url, attachment_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
      [uid, date, time, reason.trim(), attachmentName, file.inline || '', file.key]
    )
    res.status(201).json({ ...rows[0], attachmentUrl: attachmentUrl ? fileUrl('breakage', rows[0].id) : '' })
  } catch (err) {
    if (err instanceof BadFile) return res.status(400).json({ error: err.message })
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
