import fs from 'fs'
import { Router } from 'express'
import { isFirstClockIn } from '../clock.js'
import { pool } from '../db.js'
import { authenticate } from '../middleware/auth.js'
import { fileUrl } from '../files.js'
import { takenIn } from '../days.js'
import { dateStr, sgNow } from '../time.js'

// The name of the built app file, so an open page can tell when a newer version is live.
let appVersion = ''
try {
  appVersion = fs.readFileSync(new URL('../../dist/index.html', import.meta.url), 'utf8').match(/assets\/index-[\w-]+\.js/)?.[0] || ''
} catch { /* not built, e.g. in development */ }

const router = Router()

const BREAKAGES = `SELECT id, user_id, date, time, reason, attachment_name, created_at,
  (attachment_key IS NOT NULL OR attachment_url <> '') AS has_file FROM breakages`

function groupByUser(rows, transform) {
  const map = {}
  rows.forEach((row) => {
    const uid = row.user_id
    if (!map[uid]) map[uid] = []
    map[uid].push(transform(row))
  })
  return map
}

function transformUser(row) {
  return {
    name:          row.name,
    initials:      row.initials,
    role:          row.role,
    crew:          row.crew,
    mustSetPw:     row.must_set_pw,
    hasPin:        row.has_pin,
    branchIds:     row.branch_ids || [],
    reportsTo:     row.reports_to,
    expectedStart: row.expected_start || '',
    expectedEnd:   row.expected_end   || '',
    workDays:      row.work_days      || [1,2,3,4,5],
    memo:          row.memo           || '',
    avatarUrl:             row.has_file ? fileUrl('avatar', row.id, row.photo_version) : null,
    birthday:              row.birthday instanceof Date ? row.birthday.toISOString().slice(0, 10)
                           : row.birthday ? String(row.birthday).slice(0, 10) : null,
    breakAllowanceMinutes: row.break_allowance_minutes || 0,
    startDate:             row.start_date instanceof Date ? row.start_date.toISOString().slice(0, 10)
                           : row.start_date ? String(row.start_date).slice(0, 10) : null,
    uniformQuantity:       row.uniform_quantity ?? 0,
  }
}

function transformAttendance(row) {
  return {
    id:                 row.id,
    date:               row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date),
    in:                 row.in_time,
    status:             row.status,
    branchId:           row.branch_id,
    branchName:         row.branch_name,
    locOk:              row.loc_ok,
    lateMinutes:        row.late_minutes,
    isLate:             row.is_late,
    earlyLeaveMinutes:  row.early_leave_minutes,
    leftEarly:          row.left_early,
    overtimeMinutes:    row.overtime_minutes,
    didOvertime:        row.did_overtime,
    expectedStart:      row.expected_start,
    expectedEnd:        row.expected_end,
    phName:             row.ph_name,
    phCreditAdded:      row.ph_credit_added,
    phCreditSkipped:    row.ph_credit_skipped,
    roleOfDay:          row.role_of_day || '',
    breakMinutes:       row.break_minutes || 0,
    corrected:          row.corrected,
  }
}

function transformLeave(row) {
  return {
    id:             row.id,
    type:           row.type,
    start:          row.start_date instanceof Date ? row.start_date.toISOString().slice(0, 10) : String(row.start_date),
    end:            row.end_date   instanceof Date ? row.end_date.toISOString().slice(0, 10)   : String(row.end_date),
    days:           row.days,
    reason:         row.reason,
    attachmentName: row.attachment_name,
    attachmentUrl:  row.has_file ? fileUrl('leave', row.id) : '',
    status:         row.status,
  }
}

function transformSchedule(row) {
  return {
    id:           row.id,
    date:         row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date),
    branchId:     row.branch_id,
    templateId:   row.template_id,
    startTime:    row.start_time,
    endTime:      row.end_time,
    note:         row.note,
    breakAllowed: row.break_allowed !== false,
    source:       row.source,
  }
}

// Colleagues see which shift was swapped, never its hours.
function transformSwap(row) {
  const shift = (s, date) => ({ date: dateStr(date), branchId: s.branchId, templateId: s.templateId })
  return {
    id: row.id, fromUser: row.from_user, toUser: row.to_user, status: row.status,
    from: shift(row.from_shift, row.from_date), to: shift(row.to_shift, row.to_date),
    createdAt: row.created_at, decidedAt: row.decided_at, seen: row.admin_seen,
  }
}

function transformTemplate(row) {
  return {
    id:        row.id,
    name:      row.name,
    startTime: row.start_time,
    endTime:   row.end_time,
    color:     row.color,
  }
}

function transformLeaveType(row) {
  return {
    id:           row.id,
    name:         row.name,
    label:        row.name,
    color:        row.color,
    defaultDays:  row.default_days,
    requiresFile: row.requires_file,
    sortOrder:    row.sort_order,
  }
}

function transformBreakage(row) {
  return {
    id:             row.id,
    userId:         row.user_id,
    date:           row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date),
    time:           row.time || '',
    reason:         row.reason,
    attachmentName: row.attachment_name || '',
    attachmentUrl:  row.has_file ? fileUrl('breakage', row.id) : '',
    createdAt:      row.created_at,
  }
}

// Birth year, memo, employment details and photos are only for the user themselves and admins.
function publicUser(u) {
  return {
    name: u.name, initials: u.initials, role: u.role,
    branchIds: u.branchIds, reportsTo: u.reportsTo,
    birthday: u.birthday ? `2000${u.birthday.slice(4)}` : null,
  }
}

function subordinatesOf(uid, rows) {
  const found = new Set()
  const queue = [uid]
  while (queue.length) {
    const cur = queue.shift()
    rows.forEach((r) => {
      if (r.reports_to === cur && r.id !== uid && !found.has(r.id)) { found.add(r.id); queue.push(r.id) }
    })
  }
  return [...found]
}

router.get('/', authenticate, async (req, res) => {
  try {
    const uid   = req.user.userId
    const isAdmin = req.user.role === 'admin'

    // Auto-clean stale active sessions from previous SGT days.
    // Without clock-out, sessions persist forever — this prevents staff
    // who worked yesterday (or weeks ago) from appearing as "on shift" today.
    await pool.query(`
      DELETE FROM active_sessions
      WHERE (started_at AT TIME ZONE 'Asia/Singapore')::date
          < (NOW()       AT TIME ZONE 'Asia/Singapore')::date
    `)

    // Photos and documents are never sent here, only links to them (see files.js).
    const usersRes = await pool.query(
      `SELECT id, name, initials, role, crew, must_set_pw, branch_ids, reports_to, expected_start, expected_end,
              work_days, memo, birthday, break_allowance_minutes, start_date, uniform_quantity,
              photo_version, (setup_pin_hash IS NOT NULL) AS has_pin, (avatar_key IS NOT NULL OR avatar_url <> '') AS has_file
       FROM users ORDER BY created_at`
    )
    const team = req.user.role === 'team_lead' ? subordinatesOf(uid, usersRes.rows) : []
    const visible = [uid, ...team]

    const [
      branchesRes, templatesRes,
      attendRes, leavesRes, balancesRes,
      schedulesRes, eventsRes, sessionsRes, breakagesRes, leaveTypesRes,
      swapsRes, usualRes, changesRes,
    ] = await Promise.all([
      pool.query('SELECT * FROM branches ORDER BY name'),
      pool.query('SELECT * FROM shift_templates ORDER BY name'),
      isAdmin
        ? pool.query('SELECT * FROM attendance ORDER BY date DESC, created_at DESC')
        : pool.query('SELECT * FROM attendance WHERE user_id=$1 ORDER BY date DESC, created_at DESC', [uid]),
      isAdmin
        ? pool.query(
            `SELECT id, user_id, type, start_date, end_date, days, status, reason, attachment_name,
                    (attachment_key IS NOT NULL OR attachment_url <> '') AS has_file
             FROM leaves ORDER BY created_at DESC`
          )
        : pool.query(
            `SELECT id, user_id, type, start_date, end_date, days, status,
                    CASE WHEN user_id = $1 THEN reason ELSE '' END AS reason,
                    CASE WHEN user_id = $1 THEN attachment_name ELSE '' END AS attachment_name,
                    (user_id = $1 AND (attachment_key IS NOT NULL OR attachment_url <> '')) AS has_file
             FROM leaves WHERE user_id = ANY($2) ORDER BY created_at DESC`,
            [uid, visible]
          ),
      isAdmin
        ? pool.query('SELECT * FROM leave_balances')
        : pool.query('SELECT * FROM leave_balances WHERE user_id=$1', [uid]),
      isAdmin
        ? pool.query('SELECT * FROM schedules ORDER BY date')
        : pool.query('SELECT * FROM schedules WHERE user_id = ANY($1) ORDER BY date', [visible]),
      pool.query('SELECT * FROM calendar_events ORDER BY date'),
      pool.query('SELECT * FROM active_sessions'),
      isAdmin
        ? pool.query(`${BREAKAGES} ORDER BY date DESC, created_at DESC`)
        : pool.query(`${BREAKAGES} WHERE user_id=$1 ORDER BY date DESC, created_at DESC`, [uid]),
      pool.query('SELECT * FROM leave_types ORDER BY sort_order, name'),
      // Unanswered requests lapse once either shift's day arrives.
      pool.query(
        `SELECT * FROM shift_swaps
         WHERE ($1 OR from_user=$2 OR to_user=$2) AND created_at > NOW() - interval '120 days'
           AND NOT (status='pending' AND LEAST(from_date, to_date) <= $3::date)
         ORDER BY created_at DESC`, [isAdmin, uid, sgNow().date]
      ),
      isAdmin ? pool.query('SELECT * FROM usual_shifts ORDER BY user_id, weekday') : { rows: [] },
      isAdmin ? pool.query('SELECT * FROM attendance_changes ORDER BY created_at DESC') : { rows: [] },
    ])

    // Build users map
    const users = {}
    usersRes.rows.forEach((row) => {
      const user = transformUser(row)
      users[row.id] = isAdmin || row.id === uid ? user : publicUser(user)
    })

    const attendMap    = groupByUser(attendRes.rows,    transformAttendance)
    const leavesMap    = groupByUser(leavesRes.rows,    transformLeave)
    const schedulesMap = groupByUser(schedulesRes.rows, transformSchedule)
    const breakagesMap = groupByUser(breakagesRes.rows, transformBreakage)

    // Ensure every user has an entry in all maps
    Object.keys(users).forEach((uid) => {
      if (!attendMap[uid])    attendMap[uid]    = []
      if (!leavesMap[uid])    leavesMap[uid]    = []
      if (!schedulesMap[uid]) schedulesMap[uid] = []
      if (!breakagesMap[uid]) breakagesMap[uid] = []
    })

    // "used" is approved leave dated this year, worked out from the leave itself.
    const year = Number(sgNow().date.slice(0, 4))
    // Build balances: { userId: { leaveType: { total, used, carried } } }
    const balances = {}
    balancesRes.rows.forEach((row) => {
      if (!balances[row.user_id]) balances[row.user_id] = {}
      balances[row.user_id][row.leave_type] = { total: row.total, used: takenIn(leavesMap[row.user_id], row.leave_type, year), carried: row.carried }
    })

    // Active sessions: { userId: { startedAt, branchId, branchName, locOk, onBreak, breakStartedAt, totalBreakMinutes } }
    const activeSessions = {}
    sessionsRes.rows.forEach((row) => {
      activeSessions[row.user_id] = {
        startedAt:         row.started_at,
        branchId:          row.branch_id,
        branchName:        row.branch_name,
        locOk:             row.loc_ok,
        onBreak:           row.on_break || false,
        breakStartedAt:    row.break_started_at || null,
        totalBreakMinutes: row.total_break_minutes || 0,
        roleOfDay:         row.role_of_day || '',
      }
    })

    res.json({
      appVersion,
      // Days this person may clock in without a shift
      openDays: !isAdmin && await isFirstClockIn(pool, uid, sgNow().date) ? [sgNow().date] : [],
      users,
      branches:       branchesRes.rows.map((b) => ({ ...b, lat: b.lat ? Number(b.lat) : null, lng: b.lng ? Number(b.lng) : null })),
      shiftTemplates: templatesRes.rows.map(transformTemplate),
      attendance:     attendMap,
      leaves:         leavesMap,
      balances,
      schedules:      schedulesMap,
      calendarEvents: eventsRes.rows.map((e) => ({
        id:        e.id,
        title:     e.title,
        date:      e.date instanceof Date ? e.date.toISOString().slice(0, 10) : String(e.date),
        color:     e.color,
        createdBy: e.created_by,
      })),
      activeSessions,
      breakages: breakagesMap,
      leaveTypes: leaveTypesRes.rows.map(transformLeaveType),
      swaps: swapsRes.rows.map(transformSwap),
      usualWeeks: groupByUser(usualRes.rows, (w) => ({
        weekday: w.weekday, branchId: w.branch_id, templateId: w.template_id, startTime: w.start_time,
        endTime: w.end_time, note: w.note || '', breakAllowed: w.break_allowed !== false,
      })),
      attendanceChanges: groupByUser(changesRes.rows, (c) => ({
        date: dateStr(c.date), from: c.old_time, to: c.new_time, reason: c.reason, by: c.changed_by, at: c.created_at,
      })),
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'Failed to load app data' })
  }
})

// Lightweight endpoint — only active sessions, used for live-attendance polling
router.get('/active-sessions', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM active_sessions')
    const activeSessions = {}
    rows.forEach((row) => {
      activeSessions[row.user_id] = {
        startedAt:         row.started_at,
        branchId:          row.branch_id,
        branchName:        row.branch_name,
        locOk:             row.loc_ok,
        onBreak:           row.on_break || false,
        breakStartedAt:    row.break_started_at || null,
        totalBreakMinutes: row.total_break_minutes || 0,
        roleOfDay:         row.role_of_day || '',
      }
    })
    res.json(activeSessions)
  } catch (err) {
    res.status(500).json({ error: 'Server error' })
  }
})

export default router
