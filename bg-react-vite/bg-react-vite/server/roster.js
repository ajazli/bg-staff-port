import { pool } from './db.js'
import { sgNow } from './time.js'

export const DAYS_AHEAD = 35

// Adds each person's usual week to the roster for the next few weeks. Only fills empty days,
// and never one that was removed or swapped away, so it is safe to run at any time.
export async function fillRoster(db, userId = null) {
  const { rowCount } = await db.query(
    `INSERT INTO schedules (user_id, date, branch_id, template_id, start_time, end_time, note, break_allowed, source)
     SELECT w.user_id, d::date, w.branch_id, w.template_id, w.start_time, w.end_time, w.note, w.break_allowed, 'usual'
     FROM usual_shifts w
     CROSS JOIN generate_series($1::date + 1, $1::date + $2::int, interval '1 day') d
     WHERE EXTRACT(DOW FROM d) = w.weekday
       AND ($3::text IS NULL OR w.user_id = $3)
       AND NOT EXISTS (SELECT 1 FROM roster_skips s WHERE s.user_id = w.user_id AND s.date = d::date)
     ON CONFLICT (user_id, date) DO NOTHING`,
    [sgNow().date, DAYS_AHEAD, userId]
  )
  return rowCount
}

export const skipDay = (db, userId, date, reason) => db.query(
  `INSERT INTO roster_skips (user_id, date, reason) VALUES ($1,$2,$3)
   ON CONFLICT (user_id, date) DO UPDATE SET reason = EXCLUDED.reason`, [userId, date, reason]
)
export const unskipDay = (db, userId, date) => db.query('DELETE FROM roster_skips WHERE user_id=$1 AND date=$2', [userId, date])

export function keepRosterFilled() {
  const run = () => fillRoster(pool)
    .then((n) => { if (n) console.log(`Roster: added ${n} usual shifts.`) })
    .catch((err) => console.error('Filling the roster failed:', err.message))
  run()
  setInterval(run, 60 * 60_000).unref()
}
