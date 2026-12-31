import { SG_PUBLIC_HOLIDAYS } from './holidays.js'
import { toMins } from './time.js'

export function metresBetween(lat1, lng1, lat2, lng2) {
  const rad = (x) => (x * Math.PI) / 180
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// Days when staff may clock in without a shift; one is added for them as they clock in.
// Every other day needs a shift. Dates are separated by commas.
export const OPEN_DAYS = (process.env.OPEN_CLOCK_IN_DAYS ?? '2027-01-01').split(',').map((d) => d.trim()).filter(Boolean)

// Lateness is measured from the rostered shift. The usual hours on the profile are
// only used if the shift has no times. A shift added at clock-in has no start to be late for.
export function timing(shift, user, inTime) {
  if (shift?.source === 'clockin') return { start: '', end: '', late: 0, isLate: false }
  const start = shift ? shift.start_time || user?.expected_start || '' : ''
  const end   = shift ? shift.end_time   || user?.expected_end   || '' : ''
  const late  = start ? Math.max(0, toMins(inTime) - toMins(start)) : 0
  return { start, end, late, isLate: late > 0 }
}

// Working on a public holiday earns one day in lieu, once per date.
export async function creditHoliday(client, userId, date) {
  const holiday = SG_PUBLIC_HOLIDAYS[date]
  if (!holiday) return ''
  const { rowCount } = await client.query(
    `UPDATE attendance SET ph_name = $3, ph_credit_added = true
     WHERE user_id = $1 AND date = $2 AND ph_credit_added IS NOT TRUE`, [userId, date, holiday.name]
  )
  if (!rowCount) return ''
  await client.query(
    `INSERT INTO leave_balances (user_id, leave_type, total, used) VALUES ($1, 'PH Off-in-Lieu', 1, 0)
     ON CONFLICT (user_id, leave_type) DO UPDATE SET total = leave_balances.total + 1`, [userId]
  )
  return holiday.name
}

export async function removeHolidayCredit(client, userId) {
  await client.query(
    `UPDATE leave_balances SET total = GREATEST(0, total - 1) WHERE user_id = $1 AND leave_type = 'PH Off-in-Lieu'`, [userId]
  )
}
