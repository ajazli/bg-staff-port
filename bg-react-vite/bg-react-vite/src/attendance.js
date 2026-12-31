import { SG_PUBLIC_HOLIDAYS } from '../server/holidays.js'
import { localDateToStr, parseLocalDate, timeStrToMinutes, todayStr } from './utils'

export const nowMinutes = () => timeStrToMinutes(new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' }))
export const sgTime = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Singapore' })
export const holidayName = (date) => SG_PUBLIC_HOLIDAYS[date]?.name || ''

const fmt = (date, opts) => parseLocalDate(date).toLocaleDateString('en-GB', opts)
export const shortDay  = (date) => fmt(date, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
export const dayMonth  = (date) => fmt(date, { day: 'numeric', month: 'short' })
export const monthName = (month) => fmt(`${month}-01`, { month: 'long', year: 'numeric' })
export const dateRange = (a, b) => (a === b ? dayMonth(a) : `${dayMonth(a)} – ${dayMonth(b)}`)

export function shiftDate(date, days) {
  const d = parseLocalDate(date)
  d.setDate(d.getDate() + days)
  return localDateToStr(d)
}
export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number)
  return localDateToStr(new Date(y, m - 1 + n, 1)).slice(0, 7)
}
export function mondayOf(date) {
  return shiftDate(date, -((parseLocalDate(date).getDay() + 6) % 7))
}
// Every date in a month, with blanks before the 1st so weeks start on Monday.
export function monthCells(month) {
  const [y, m] = month.split('-').map(Number)
  const blanks = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const count = new Date(y, m, 0).getDate()
  return [...Array(blanks).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)]
}

export const leaveOn = (db, uid, date) => (db.leaves[uid] || []).find((l) => l.status === 'approved' && l.start <= date && l.end >= date) || null
export const shiftOn = (db, uid, date) => (db.schedules?.[uid] || []).find((s) => s.date === date) || null

// What happened on one day: ontime, late, leave, missed, due, upcoming or off.
export function dayStatus(db, uid, date) {
  const today = todayStr()
  const shift = shiftOn(db, uid, date)
  const record = (db.attendance[uid] || []).find((r) => r.date === date) || null
  const leave = leaveOn(db, uid, date)
  let status = 'off'
  if (record) status = record.isLate ? 'late' : 'ontime'
  else if (leave) status = 'leave'
  else if (shift && date < today) status = 'missed'
  else if (shift && date === today) status = shift.endTime && nowMinutes() >= timeStrToMinutes(shift.endTime) ? 'missed' : 'due'
  else if (shift) status = 'upcoming'
  return { date, status, shift, record, leave, holiday: holidayName(date) }
}

export function monthDays(db, uid, month, branchId = '') {
  return monthCells(month).filter(Boolean).map((d) => dayStatus(db, uid, d))
    .filter((d) => !branchId || (d.record?.branchId || d.shift?.branchId) === branchId || (d.leave && !d.record && !d.shift))
}

export function monthSummary(db, uid, month, branchId = '') {
  const days = monthDays(db, uid, month, branchId)
  const count = (s) => days.filter((d) => d.status === s).length
  const today = todayStr()
  return {
    days,
    shifts: days.filter((d) => d.shift && d.date <= today).length,
    onTime: count('ontime'), late: count('late'), missed: count('missed'),
    lateMinutes: days.reduce((n, d) => n + (d.record?.lateMinutes || 0), 0),
    leaveDays: count('leave'),
    holidays: days.filter((d) => d.record && d.holiday).length,
  }
}
