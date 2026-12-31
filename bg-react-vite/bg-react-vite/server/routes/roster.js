import { Router } from 'express'
import { transaction } from '../db.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { fillRoster } from '../roster.js'
import { isTime, sgNow } from '../time.js'

const router = Router()
router.use(authenticate, requireAdmin)

// Set someone's usual week. Today and past days never change.
// replace: also clear future shifts that were added by hand. Swapped shifts always stay.
router.put('/usual/:userId', async (req, res) => {
  try {
    const { days, replace = false } = req.body
    const uid = req.params.userId
    const valid = Array.isArray(days) && new Set(days.map((d) => d?.weekday)).size === days.length
      && days.every((d) => Number.isInteger(d.weekday) && d.weekday >= 0 && d.weekday <= 6 && d.branchId && isTime(d.startTime) && isTime(d.endTime))
    if (!valid) return res.status(400).json({ error: 'Each day needs a branch, a start time and an end time.' })

    const added = await transaction(async (client) => {
      const { rows } = await client.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [uid])
      if (!rows[0]) return null
      await client.query('DELETE FROM usual_shifts WHERE user_id=$1', [uid])
      for (const d of days) {
        await client.query(
          `INSERT INTO usual_shifts (user_id, weekday, branch_id, template_id, start_time, end_time, note, break_allowed)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [uid, d.weekday, d.branchId, d.templateId || null, d.startTime, d.endTime, d.note || '', d.breakAllowed !== false]
        )
      }
      const today = sgNow().date
      await client.query(
        `DELETE FROM schedules WHERE user_id=$1 AND date > $2 AND source = ANY($3)`,
        [uid, today, replace ? ['usual', 'manual'] : ['usual']]
      )
      if (replace) await client.query(`DELETE FROM roster_skips WHERE user_id=$1 AND date > $2 AND reason='removed'`, [uid, today])
      return fillRoster(client, uid)
    })
    if (added === null) return res.status(404).json({ error: 'User not found' })
    res.json({ ok: true, added })
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({ error: 'That branch or shift no longer exists. Please refresh the page.' })
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
