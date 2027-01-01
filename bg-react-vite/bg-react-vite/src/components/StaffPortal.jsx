import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { compressImage, daysLeft, todayStr } from '../utils'
import { checkRequest } from '../../server/days.js'
import { dateRange, holidayName } from '../attendance'
import AppShell from './AppShell'
import Badge from './Badge'
import CalendarView from './CalendarView'
import Modal from './Modal'
import MonthCalendar from './MonthCalendar'
import { Greeting, HomeExtras, useClockIn } from './staff/Home'
import More, { HolidaysEarned, MyAttendance } from './staff/More'
import { SwapRequests, UpcomingShifts } from './staff/Shifts'

const MAX_FILE_BYTES = 3 * 1024 * 1024  // 3 MB

// ─── Isolated 1-second sub-components ────────────────────────────────────────
// These own their own timers so ClockTab itself never re-renders every second.

function LiveClock() {
  const [t, setT] = useState(new Date())
  useEffect(() => {
    const id = setInterval(() => setT(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <>
      <div className="clock-time">{t.toLocaleTimeString('en-SG', { hour12: false, timeZone: 'Asia/Singapore' })}</div>
      <div className="clock-date">{t.toLocaleDateString('en-SG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Singapore' })}</div>
    </>
  )
}

function BreakCountdown({ breakStartedAt }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const elapsed = Math.floor((now - new Date(breakStartedAt)) / 60000)
  const secsLeft = Math.max(0, 3600 - Math.floor((now - new Date(breakStartedAt)) / 1000))
  const minsLeft = Math.floor(secsLeft / 60)
  const secsRem  = secsLeft % 60
  const over = elapsed >= 60
  return (
    <div style={{ fontSize: 13, fontWeight: 'normal', marginBottom: 8, color: over ? 'var(--danger)' : 'var(--muted)' }}>
      {over
        ? `Over by ${elapsed - 60}m — please end break`
        : `Time remaining: ${minsLeft}m ${String(secsRem).padStart(2, '0')}s`}
    </div>
  )
}

// ─── Clock tab ───────────────────────────────────────────────────────────────
const ROLES_OF_DAY = ['Incharge', 'Barista', 'Service', 'Grab Packer', 'Kitchen Staff', 'Dishwasher']

function ClockTab({ userId, user, db, helpers, clockSession, onClockIn, onBreakStart, onBreakEnd, onSetRoleOfDay }) {
  const todayShift = helpers.getTodayShift(userId)
  // Their own branches, plus today's branch if a swap or one-off shift put them somewhere else.
  const branches = [...helpers.getUserBranches(userId)]
  const shiftBranch = todayShift && helpers.getBranch(todayShift.branchId)
  if (shiftBranch && !branches.some((b) => b.id === shiftBranch.id)) branches.unshift(shiftBranch)
  const [picked, setBranchId] = useState('')
  const branchId = picked || shiftBranch?.id || branches[0]?.id || ''
  const { busy, error: clockError, holiday, clockIn } = useClockIn(onClockIn)
  const handleClockIn = () => clockIn(helpers.getBranch(branchId))
  const [breakPending, setBreakPending] = useState(false)
  const [actionError, setActionError] = useState('')

  const handleBreakStart = async () => {
    if (breakPending) return
    setBreakPending(true)
    setActionError('')
    try { await onBreakStart() } catch (err) { setActionError(err.message) } finally { setBreakPending(false) }
  }

  const handleBreakEnd = async () => {
    if (breakPending) return
    setBreakPending(true)
    setActionError('')
    try { await onBreakEnd() } catch (err) { setActionError(err.message) } finally { setBreakPending(false) }
  }

  const todayBranch  = shiftBranch
  const breakAllowed = todayShift ? todayShift.breakAllowed !== false : true

  // ── Clock-in eligibility (mirrors server rules) ──────────────────────────
  const clockInBlock = (() => {
    if (clockSession.active) return null  // already in — no block needed

    // Check for approved leave covering today
    const todayDate = todayStr()
    const onLeave = (db.leaves[userId] || []).some(
      (l) => l.status === 'approved' && l.start <= todayDate && l.end >= todayDate
    )
    if (onLeave) return 'You are on approved leave today. Contact your manager if this needs to change.'

    if (!todayShift) return db.openDays?.includes(todayDate) ? null : 'You are not scheduled to work today.'
    const { endTime } = todayShift
    if (endTime) {
      const sgFmt   = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hour12: false })
      const sgParts = sgFmt.formatToParts(new Date())
      const nowMins = Number(sgParts.find(p => p.type === 'hour').value) * 60 + Number(sgParts.find(p => p.type === 'minute').value)
      const toM     = (t) => { const [h,m] = t.split(':').map(Number); return h*60+m }
      if (nowMins >= toM(endTime)) return `Your shift ended at ${endTime}.`
    }
    return null
  })()

  return (
    <section>
      <Greeting name={user.name} />
      {todayShift
        ? (
          <div className="panel shift-today">
            <small>Today's shift</small>
            <strong className="shift-line">{helpers.getShiftTemplate(todayShift.templateId)?.name || 'Custom'}</strong>
            <span>{todayBranch?.name || '—'}{todayShift.note ? ` · ${todayShift.note}` : ''}</span>
          </div>
        )
        : <div className="info-panel">You have no shift today.{db.openDays?.includes(todayStr()) && !clockSession.active ? ' You can still clock in, and one will be added for you.' : ''}</div>}

      <div className="panel clock-panel">
        <LiveClock />
        <div className="status-row">
          {clockSession.active
            ? <Badge tone="success">Clocked in — {clockSession.branchName}</Badge>
            : <Badge>Not clocked in</Badge>}
        </div>

        {!clockSession.active && (
          <label className="field max-280">
            <span>Branch</span>
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}

        {!clockSession.active && clockInBlock && (
          <div className="error-box">{clockInBlock}</div>
        )}
        {busy && <div className="gps-checking">{busy}</div>}
        {(clockError || actionError) && <div className="error-box">{clockError || actionError}</div>}
        {holiday && <div className="success-box">{holiday}: 1 PH day in lieu has been added for you.</div>}

        {!clockSession.active && (
          <button className="primary-btn clock-btn" onClick={handleClockIn} disabled={!!clockInBlock || !!busy || !branchId}>Clock In</button>
        )}

        {clockSession.active && (
          <>
            {/* Role of the day selector */}
            <div className="role-selector">
              <div className="role-label">Role today</div>
              <div className="role-chips">
                {ROLES_OF_DAY.map((r) => (
                  <button key={r} type="button"
                    className={`role-chip${clockSession.roleOfDay === r ? ' active' : ''}`}
                    onClick={() => { setActionError(''); onSetRoleOfDay(r).catch((err) => setActionError(err.message)) }}>
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {/* Break controls */}
            <div className="break-section">
              {!breakAllowed ? (
                <div style={{color:'var(--muted)',fontSize:13}}>No break for today's shift</div>
              ) : clockSession.onBreak ? (
                <>
                  <div className="break-status">
                    <Badge tone="warn">On break{clockSession.breakStartedAt ? ` since ${new Date(clockSession.breakStartedAt).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Singapore' })}` : ''}</Badge>
                  </div>
                  <BreakCountdown breakStartedAt={clockSession.breakStartedAt} />
                  <button className="primary-btn break-end-btn" onClick={handleBreakEnd} disabled={breakPending}>
                    {breakPending ? 'Ending…' : 'End Break'}
                  </button>
                </>
              ) : (
                <button className="ghost-btn break-start-btn" onClick={handleBreakStart} disabled={breakPending}>
                  {breakPending ? 'Starting…' : 'Start Break'}
                </button>
              )}
            </div>
          </>
        )}

        {!clockSession.active && (
          <div className="gps-info">
            <span className="gps-icon">📍</span>
            {helpers.getBranch(branchId)?.address || 'Select branch above'}
          </div>
        )}
      </div>

      {clockSession.active && (() => {
        const colleagues = Object.entries(db.activeSessions || {})
          .filter(([uid, sess]) => uid !== userId && sess.branchId === clockSession.branchId)
          .map(([uid, sess]) => ({ uid, name: db.users[uid]?.name || uid, startedAt: sess.startedAt }))
        return (
          <>
            <div className="section-title" style={{ marginTop: 20 }}>
              Colleagues on shift — {clockSession.branchName}
            </div>
            <div className="table-card">
              <table>
                <thead><tr><th>Name</th><th>Clocked in at</th></tr></thead>
                <tbody>
                  {colleagues.length === 0
                    ? <tr><td colSpan="2" className="empty-cell">No colleagues clocked in at this branch</td></tr>
                    : colleagues.map((c) => (
                      <tr key={c.uid}>
                        <td>{c.name}</td>
                        <td>{new Date(c.startedAt).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Singapore' })}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        )
      })()}
    </section>
  )
}

// ─── Team schedules (team leads) ─────────────────────────────────────────────
function TeamSchedules({ userId, user, db, helpers, assignShift, deleteShift }) {
  const today = todayStr()

  // Team lead: assign shifts to their direct reports
  const [assignUid, setAssignUid]  = useState('')
  const [modal, setModal]          = useState(false)
  const [form, setForm]            = useState({ date: today, branchId: user.branchIds?.[0] || '', templateId: '', startTime: '09:00', endTime: '18:00', note: '' })

  const reports = helpers.getDirectReports(userId)
  const [error, setError] = useState('')

  const handleTemplateChange = (templateId) => {
    const tpl = helpers.getShiftTemplate(templateId)
    setForm((f) => ({ ...f, templateId, startTime: tpl?.startTime || f.startTime, endTime: tpl?.endTime || f.endTime }))
  }

  const handleAssign = () => {
    if (!assignUid || !form.date || !form.branchId) return
    setError('')
    assignShift(assignUid, form).then(() => setModal(false)).catch((err) => setError(err.message))
  }

  const ShiftRow = ({ s, uid }) => {
    const tpl    = helpers.getShiftTemplate(s.templateId)
    const branch = helpers.getBranch(s.branchId)
    return (
      <tr>
        <td>{helpers.fmtDate(s.date)}</td>
        <td>{tpl ? <span style={{ color: tpl.color }}>■ {tpl.name}</span> : 'Custom'}</td>
        <td>{branch?.name || '—'}</td>
        <td>{s.note || '—'}</td>
        <td><button className="ghost-btn danger-text" onClick={() => deleteShift(uid, s.id).catch((err) => alert(err.message))}>Remove</button></td>
      </tr>
    )
  }

  return (
    <section>
      {/* Team lead: manage team schedules */}
      {reports.length > 0 && (
        <>
          <div className="section-header" style={{ marginTop: 24 }}>
            <div className="section-title">Team schedules</div>
            <button className="primary-btn" onClick={() => setModal(true)}>+ Assign shift</button>
          </div>
          {reports.map((rep) => {
            const repSchedule = (db.schedules?.[rep.id] || []).slice().sort((a, b) => a.date.localeCompare(b.date))
            return (
              <div key={rep.id} style={{ marginBottom: 16 }}>
                <div className="section-title" style={{ fontSize: 14 }}>{rep.name}</div>
                <div className="table-card compact">
                  <table>
                    <thead><tr><th>Date</th><th>Shift</th><th>Branch</th><th>Note</th><th>Action</th></tr></thead>
                    <tbody>
                      {repSchedule.length === 0
                        ? <tr><td colSpan="5" className="empty-cell">No shifts</td></tr>
                        : repSchedule.map((s) => <ShiftRow key={s.id} s={s} uid={rep.id} />)}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })}

          {modal && (
            <Modal title="Assign shift to team member" onClose={() => setModal(false)}>
              <label className="field"><span>Team member</span>
                <select value={assignUid} onChange={(e) => setAssignUid(e.target.value)}>
                  <option value="">— Select —</option>
                  {reports.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </label>
              <label className="field"><span>Date</span><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
              <label className="field"><span>Branch</span>
                <select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
                  <option value="">— Select —</option>
                  {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
              <label className="field"><span>Template</span>
                <select value={form.templateId} onChange={(e) => handleTemplateChange(e.target.value)}>
                  <option value="">— Custom —</option>
                  {(db.shiftTemplates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              {!form.templateId && <div className="two-col-form">
                <label className="field"><span>Start</span><input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></label>
                <label className="field"><span>End</span><input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></label>
              </div>}
              {error && <div className="error-box">{error}</div>}
              <button className="primary-btn" onClick={handleAssign}>Assign shift</button>
            </Modal>
          )}
        </>
      )}
    </section>
  )
}

// ─── Apply Leave ─────────────────────────────────────────────────────────────
function LeaveApplyTab({ userId, db, helpers, onSubmitLeave, leaveTypes }) {
  const balances = db.balances[userId] || {}

  const getRemaining = (lt) => {
    const bal = balances[lt.id] || { total: 0, used: 0 }
    return daysLeft(bal)
  }

  // Default to the first type that has days remaining, or just the first type
  const firstAvailable = leaveTypes.find((t) => getRemaining(t) > 0)?.id || leaveTypes[0]?.id || ''
  const INIT = { type: firstAvailable, start: '', end: '', reason: '', attachment: null }
  const [form, setForm]       = useState(INIT)
  const [success, setSuccess] = useState('')
  const [error, setError]     = useState('')
  const [submitting, setSubmitting] = useState(false)
  const fileRef = useRef()

  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const [showAll, setShowAll] = useState(false)
  // First tap picks the day, a later day extends it, anything else starts again.
  const pickDay = (date) => {
    setSuccess(''); setError('')
    setForm((f) => (f.start && f.start === f.end && date > f.start ? { ...f, end: date }
      : f.start === date && f.end === date ? { ...f, start: '', end: '' } : { ...f, start: date, end: date }))
  }
  const main = ['Annual Leave', 'PH Off-in-Lieu', 'Sick Leave']
  const cards = [...main.map((id) => leaveTypes.find((t) => t.id === id)).filter(Boolean), ...leaveTypes.filter((t) => !main.includes(t.id))]
  const shown = showAll ? cards : cards.filter((t, i) => i < 3 || t.id === form.type)
  const leaveType     = leaveTypes.find((t) => t.id === form.type)
  const needsFile     = leaveType?.requiresFile || false
  const selectedBal   = leaveType ? (balances[leaveType.id] || { total: 0, used: 0 }) : null
  const requestedDays = form.start && form.end && form.end >= form.start
    ? Math.round((new Date(form.end) - new Date(form.start)) / 86400000) + 1
    : 0
  // Leave next year counts against next year
  const check         = requestedDays > 0 ? checkRequest(selectedBal, db.leaves[userId], form.type, form.start, form.end) : null
  const selectedRem   = check ? check.left : daysLeft(selectedBal)
  const hasBalance    = selectedRem > 0
  const overBalance   = !!check && check.after < 0

  const handleFile = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_FILE_BYTES) { setError('File must be under 3 MB.'); return }
    const reader = new FileReader()
    reader.onload = (ev) => setForm((f) => ({ ...f, attachment: { name: file.name, url: ev.target.result } }))
    reader.readAsDataURL(file)
    setError('')
  }

  const handleSubmit = async () => {
    if (submitting) return
    setError('')
    if (!hasBalance) return setError('You have no remaining balance for this leave type.')
    if (!form.start || !form.end) return setError('Please select start and end dates.')
    if (form.start > form.end) return setError('End date must be after start date.')
    if (overBalance) return setError(`You only have ${selectedRem} day${selectedRem !== 1 ? 's' : ''} remaining but selected ${requestedDays}.`)
    if (needsFile && !form.attachment) return setError('Please attach the required document for this leave type.')
    setSubmitting(true)
    try {
      await onSubmitLeave({ type: form.type, start: form.start, end: form.end, reason: form.reason, attachmentName: form.attachment?.name || '', attachmentUrl: form.attachment?.url || '' })
    } catch (err) {
      return setError(err.message || 'Your leave request was not sent. Please try again.')
    } finally {
      setSubmitting(false)
    }
    setForm(INIT)
    if (fileRef.current) fileRef.current.value = ''
    setSuccess('Leave application submitted successfully.')
    setTimeout(() => setSuccess(''), 4000)
  }

  return (
    <section>
      <h1 className="page-title">Leave</h1>
      <div className="type-cards">
        {shown.map((t) => (
          <button key={t.id} type="button" className={`type-card${t.id === form.type ? ' active' : ''}`} aria-pressed={t.id === form.type}
            onClick={() => setForm((f) => ({ ...f, type: t.id, attachment: null }))}>
            <b className={getRemaining(t) <= 0 ? 'c-bad' : ''}>{getRemaining(t)}</b>
            <span>{t.id === 'PH Off-in-Lieu' ? 'PH in lieu' : (t.name || t.label).replace(' Leave', '')}</span>
            <small>{(balances[t.id] || { used: 0 }).used} of {(balances[t.id]?.total || 0) + (balances[t.id]?.carried || 0)} used</small>
          </button>
        ))}
      </div>
      {cards.length > 3 && <button type="button" className="link-btn more-types" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Fewer leave types' : 'More leave types'}</button>}

      <div className="panel">
        <MonthCalendar month={month} onMonth={setMonth} onPick={pickDay} cell={(date) => {
          const mine = (db.leaves[userId] || []).find((l) => l.status !== 'rejected' && l.start <= date && l.end >= date)
          const inRange = form.start && date >= form.start && date <= form.end
          const ph = holidayName(date)
          return { className: inRange ? 'is-chosen' : mine ? 'st-leave' : ph ? 'is-ph' : '', sub: mine ? 'Leave' : ph ? 'PH' : '', pressed: !!inRange, label: `${date}${ph ? `, ${ph}` : ''}${mine ? ', leave already requested' : ''}` }
        }} />
        <p className="hint">Tap a day, or a first and last day. Your manager approves each request.</p>
      </div>

      <div className="panel">
        <strong>{requestedDays > 0 ? `${requestedDays} day${requestedDays > 1 ? 's' : ''} of ${leaveType?.name || ''}, ${dateRange(form.start, form.end)}` : 'Choose your dates above'}</strong>
        {requestedDays > 0 && (
          <div style={{
            fontSize: 13, padding: '6px 10px', borderRadius: 6, marginBottom: 8,
            background: overBalance ? 'var(--danger-bg, #fdecea)' : 'var(--card)',
            border: `1px solid ${overBalance ? 'var(--danger)' : 'var(--border)'}`,
            color: overBalance ? 'var(--danger)' : 'var(--text)',
            fontWeight: overBalance ? 600 : 400,
          }}>
            {requestedDays} day{requestedDays !== 1 ? 's' : ''} requested
            {overBalance
              ? ` — exceeds your ${selectedRem} remaining day${selectedRem !== 1 ? 's' : ''}`
              : ` — ${check.after} day${check.after !== 1 ? 's' : ''} will remain`}
          </div>
        )}

        <label className="field"><span>Reason</span><textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Optional — describe your reason" /></label>

        {needsFile && (
          <div className="field">
            <span>Supporting document <span className="req-star">*required</span></span>
            <div className="upload-area" onClick={() => fileRef.current?.click()}>
              {form.attachment
                ? <><span className="upload-icon">📎</span>{form.attachment.name}</>
                : <><span className="upload-icon">⬆️</span>Click to upload (PDF, JPG, PNG — max 3 MB)</>}
            </div>
            <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} onChange={handleFile} />
          </div>
        )}

        {error   && <div className="error-box">{error}</div>}
        {success && <div className="success-box">{success}</div>}
        <button className="primary-btn" onClick={handleSubmit} disabled={!hasBalance || overBalance || submitting}>{submitting ? 'Sending…' : 'Send request'}</button>
      </div>
    </section>
  )
}

// ─── Leave History ────────────────────────────────────────────────────────────
function LeaveHistoryTab({ userId, db, helpers, onRevokeLeave }) {
  const leaves = db.leaves[userId] || []

  if (leaves.length === 0) {
    return (
      <section>
        <div className="section-title">My leave history</div>
        <div className="table-card"><div className="empty-cell">No leave history yet</div></div>
      </section>
    )
  }

  return (
    <section>
      <div className="section-title">My leave history</div>

      {/* Desktop table */}
      <div className="table-card leave-table-desktop">
        <table>
          <thead>
            <tr>
              <th>Type</th><th>Start</th><th>End</th><th>Days</th>
              <th>Reason</th><th>Doc</th><th>Status</th><th>Action</th>
            </tr>
          </thead>
          <tbody>
            {leaves.map((leave, index) => {
              const lt = helpers.getLeaveType(leave.type)
              return (
                <tr key={leave.id || `${leave.type}-${leave.start}-${index}`}>
                  <td><span style={{ color: lt?.color }}>{leave.type}</span></td>
                  <td>{helpers.fmtDate(leave.start)}</td>
                  <td>{helpers.fmtDate(leave.end)}</td>
                  <td>{leave.days}</td>
                  <td className="td-reason">{leave.reason || '—'}</td>
                  <td>
                    {leave.attachmentUrl
                      ? <a href={leave.attachmentUrl} download={leave.attachmentName} className="link-btn">{leave.attachmentName}</a>
                      : '—'}
                  </td>
                  <td><Badge tone={leave.status === 'approved' ? 'success' : leave.status === 'rejected' ? 'danger' : 'info'}>{helpers.cap(leave.status)}</Badge></td>
                  <td>{leave.status === 'pending' ? <button className="ghost-btn danger-text" onClick={() => onRevokeLeave(leave.id).catch((err) => alert(err.message))}>Revoke</button> : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="leave-cards-mobile">
        {leaves.map((leave, index) => {
          const lt = helpers.getLeaveType(leave.type)
          return (
            <div key={leave.id || `${leave.type}-${leave.start}-${index}`} className="leave-card">
              <div className="leave-card-header">
                <span className="leave-card-type" style={{ color: lt?.color }}>{leave.type}</span>
                <Badge tone={leave.status === 'approved' ? 'success' : leave.status === 'rejected' ? 'danger' : 'info'}>{helpers.cap(leave.status)}</Badge>
              </div>
              <div className="leave-card-dates">
                {helpers.fmtDate(leave.start)} — {helpers.fmtDate(leave.end)}
                <span className="leave-card-days"> · {leave.days} day{leave.days !== 1 ? 's' : ''}</span>
              </div>
              {leave.reason && <div className="leave-card-reason">{leave.reason}</div>}
              {(leave.attachmentUrl || leave.status === 'pending') && (
                <div className="leave-card-footer">
                  {leave.attachmentUrl && (
                    <a href={leave.attachmentUrl} download={leave.attachmentName} className="link-btn">{leave.attachmentName}</a>
                  )}
                  {leave.status === 'pending' && (
                    <button className="ghost-btn danger-text" onClick={() => onRevokeLeave(leave.id).catch((err) => alert(err.message))}>Revoke</button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ─── Breakage Tab ────────────────────────────────────────────────────────────
const MAX_IMG_BYTES = 5 * 1024 * 1024  // 5 MB

function BreakageTab({ userId, db, helpers, onSubmitBreakage }) {
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' })
  const nowStr   = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Singapore' })

  const INIT = { date: todayStr, time: nowStr, reason: '', attachment: null }
  const [form, setForm]         = useState(INIT)
  const [error, setError]       = useState('')
  const [success, setSuccess]   = useState('')
  const [submitting, setSubmitting] = useState(false)
  const imgRef = useRef()

  const handleImg = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_IMG_BYTES) { setError('Image must be under 5 MB.'); return }
    if (!file.type.startsWith('image/')) { setError('Only image files are accepted.'); return }
    setError('')
    const url = await compressImage(file, 1200, 0.80)
    setForm((f) => ({ ...f, attachment: { name: file.name, url } }))
  }

  const handleSubmit = async () => {
    if (submitting) return
    setError('')
    setSuccess('')
    if (!form.date) return setError('Please select a date.')
    if (!form.reason.trim()) return setError('Please describe what happened.')
    setSubmitting(true)
    try {
      await onSubmitBreakage({
        date: form.date, time: form.time, reason: form.reason,
        attachmentName: form.attachment?.name || '',
        attachmentUrl:  form.attachment?.url  || '',
      })
      setForm(INIT)
      if (imgRef.current) imgRef.current.value = ''
      setSuccess('Breakage report submitted.')
      setTimeout(() => setSuccess(''), 4000)
    } catch (err) {
      setError(err.message || 'Failed to submit report.')
    } finally {
      setSubmitting(false)
    }
  }

  const myBreakages = (db.breakages?.[userId] || [])

  return (
    <section>
      <div className="two-col breakage-layout">
        {/* Submit form */}
        <div className="panel">
          <div className="section-title">Report a breakage</div>
          <div className="two-col-form">
            <label className="field">
              <span>Date</span>
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </label>
            <label className="field">
              <span>Time</span>
              <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
            </label>
          </div>
          <label className="field">
            <span>What was broken / what happened</span>
            <textarea
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              placeholder="Describe the item and how it broke…"
              rows={4}
            />
          </label>
          <div className="field">
            <span>Photo of breakage <span style={{ color: 'var(--muted)', fontWeight: 400 }}>(optional)</span></span>
            <div className="upload-area" onClick={() => imgRef.current?.click()}>
              {form.attachment
                ? (
                  <div className="breakage-preview">
                    <img src={form.attachment.url} alt="preview" className="breakage-thumb" />
                    <span className="breakage-fname">{form.attachment.name}</span>
                  </div>
                )
                : <><span className="upload-icon">📷</span>Click to upload photo (JPG, PNG — max 5 MB)</>}
            </div>
            <input ref={imgRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleImg} />
          </div>
          {form.attachment && (
            <button
              className="ghost-btn"
              style={{ marginBottom: 12 }}
              onClick={() => { setForm((f) => ({ ...f, attachment: null })); if (imgRef.current) imgRef.current.value = '' }}
            >
              Remove photo
            </button>
          )}
          {error   && <div className="error-box">{error}</div>}
          {success && <div className="success-box">{success}</div>}
          <button className="primary-btn" onClick={handleSubmit} disabled={submitting}>
            {submitting ? 'Submitting…' : 'Submit report'}
          </button>
        </div>

        {/* History */}
        <div>
          <div className="section-title">My breakage history</div>
          {myBreakages.length === 0
            ? <div className="table-card"><div className="empty-cell">No breakage reports yet</div></div>
            : myBreakages.map((b) => (
              <div key={b.id} className="breakage-card">
                <div className="breakage-card-header">
                  <span className="breakage-card-date">{helpers.fmtDate(b.date)}{b.time ? ` · ${b.time}` : ''}</span>
                </div>
                <div className="breakage-card-reason">{b.reason}</div>
                {b.attachmentUrl && (
                  <a href={b.attachmentUrl} target="_blank" rel="noreferrer" className="breakage-card-img-link">
                    <img src={b.attachmentUrl} loading="lazy" alt="breakage" className="breakage-card-img" />
                  </a>
                )}
              </div>
            ))}
        </div>
      </div>
    </section>
  )
}

// ─── Settings (profile + change password) ────────────────────────────────────
const MAX_AVATAR_BYTES = 5 * 1024 * 1024

function SettingsTab({ user, onChangePassword, onSaveProfile }) {
  const [form, setForm]       = useState({ current: '', next: '', confirm: '' })
  const [pwError, setPwError] = useState('')
  const [pwSuccess, setPwSuccess] = useState('')

  const [avatarUrl, setAvatarUrl]     = useState(user.avatarUrl || '')
  const [birthday, setBirthday]       = useState(user.birthday || '')
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileSuccess, setProfileSuccess] = useState('')
  const [profileError, setProfileError]     = useState('')
  const avatarRef = useRef()

  const [uniformQty, setUniformQty]       = useState(user.uniformQuantity ?? 0)
  const [uniformSaving, setUniformSaving] = useState(false)
  const [uniformSuccess, setUniformSuccess] = useState('')

  const handleUniformSave = async () => {
    setUniformSaving(true)
    setUniformSuccess('')
    try {
      await onSaveProfile({ uniformQuantity: uniformQty })
      setUniformSuccess('Uniform quantity saved.')
      setTimeout(() => setUniformSuccess(''), 3000)
    } finally {
      setUniformSaving(false)
    }
  }

  const handlePwSubmit = async () => {
    setPwError('')
    setPwSuccess('')
    if (!form.current) return setPwError('Please enter your current password.')
    if (form.next.length < 6) return setPwError('New password must be at least 6 characters.')
    if (form.next !== form.confirm) return setPwError('New passwords do not match.')
    try {
      await onChangePassword(form.current, form.next)
      setForm({ current: '', next: '', confirm: '' })
      setPwSuccess('Password changed successfully.')
    } catch (err) {
      setPwError(err.message || 'Failed to change password.')
    }
  }

  const handleAvatarFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_AVATAR_BYTES) { setProfileError('Image must be under 5 MB.'); return }
    setProfileError('')
    const url = await compressImage(file, 320, 0.85)
    setAvatarUrl(url)
  }

  const handleSaveProfile = async () => {
    setProfileSaving(true)
    setProfileError('')
    try {
      await onSaveProfile({ avatarUrl: avatarUrl || null, birthday: birthday || null })
      setProfileSuccess('Profile saved!')
      setTimeout(() => setProfileSuccess(''), 3000)
    } catch (err) {
      setProfileError(err.message || 'Failed to save profile.')
    } finally {
      setProfileSaving(false)
    }
  }

  return (
    <section className="settings-section">
      <div className="panel" style={{ maxWidth: 420 }}>
        <div className="section-title">Profile</div>
        <div className="avatar-upload-row">
          {avatarUrl
            ? <img src={avatarUrl} alt="avatar" className="avatar-lg" />
            : <div className="avatar-lg-initials">{user.initials}</div>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="ghost-btn" onClick={() => avatarRef.current?.click()}>
              {avatarUrl ? 'Change photo' : 'Upload photo'}
            </button>
            {avatarUrl && (
              <button className="ghost-btn danger-text"
                onClick={() => { setAvatarUrl(''); if (avatarRef.current) avatarRef.current.value = '' }}>
                Remove
              </button>
            )}
            <input ref={avatarRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleAvatarFile} />
          </div>
        </div>
        <label className="field">
          <span>Birthday</span>
          <input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
        </label>
        {profileError   && <div className="error-box">{profileError}</div>}
        {profileSuccess && <div className="success-box">{profileSuccess}</div>}
        <button className="primary-btn" onClick={handleSaveProfile} disabled={profileSaving}>
          {profileSaving ? 'Saving…' : 'Save profile'}
        </button>
      </div>

      <div className="panel" style={{ maxWidth: 420 }}>
        <div className="section-title">Company uniform</div>
        <p style={{ fontSize: 14, color: 'var(--muted)', marginBottom: 12 }}>
          Enter the number of uniform pieces you have taken. Set to 0 if none.
        </p>
        {uniformQty > 0 && (
          <div style={{ background: '#fff3f3', border: '1px solid var(--danger)', borderRadius: 8, padding: '10px 14px', color: 'var(--danger)', fontSize: 14, marginBottom: 12 }}>
            Please ensure all company uniforms are returned by your final shift. Failure to do so will result in a replacement fee being deducted from your final paycheck.
          </div>
        )}
        <label className="field" style={{ maxWidth: 160 }}>
          <span>Quantity taken</span>
          <input type="number" min={0} value={uniformQty} onChange={(e) => setUniformQty(Math.max(0, Number(e.target.value)))} />
        </label>
        <button className="primary-btn" onClick={handleUniformSave} disabled={uniformSaving}>
          {uniformSaving ? '…' : 'Save'}
        </button>
        {uniformSuccess && <div className="success-box" style={{ marginTop: 10 }}>{uniformSuccess}</div>}
      </div>

      <div className="panel" style={{ maxWidth: 420 }}>
        <div className="section-title">Change password</div>
        <label className="field"><span>Current password</span>
          <input type="password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
        </label>
        <label className="field"><span>New password</span>
          <input type="password" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />
        </label>
        <label className="field"><span>Confirm new password</span>
          <input type="password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
        </label>
        {pwError   && <div className="error-box">{pwError}</div>}
        {pwSuccess && <div className="success-box">{pwSuccess}</div>}
        <button className="primary-btn" onClick={handlePwSubmit}>Change password</button>
      </div>
    </section>
  )
}

// ─── Main StaffPortal ─────────────────────────────────────────────────────────
export default function StaffPortal({ state }) {
  const {
    db, currentUserId, currentUser, helpers,
    clockSession, clockIn, breakStart, breakEnd, setRoleOfDay,
    submitLeave, revokeLeave,
    addCalendarEvent, deleteCalendarEvent,
    assignShift, deleteShift,
    submitBreakage,
    changePassword,
    saveStaff,
    logout,
    leaveTypes, askSwap, answerSwap,
  } = state

  const isTeamLead = currentUser?.role === 'team_lead'
  const [activeTab, setActiveTab] = useState('home')
  const [page, setPage] = useState('')
  const open = (tab) => { setActiveTab(tab); setPage(''); window.scrollTo(0, 0) }
  const swapAsks = (db.swaps || []).filter((s) => s.status === 'pending' && s.toUser === currentUserId).length

  const TABS = [
    { id: 'home',     label: 'Home',     icon: 'home' },
    { id: 'schedule', label: 'Schedule', icon: 'calendar', count: swapAsks },
    { id: 'leave',    label: 'Leave',    icon: 'document' },
    { id: 'more',     label: 'More',     icon: 'menu' },
  ]

  const todayBirthdays = useMemo(() => {
    if (!db) return []
    const today = new Date()
    const mmdd  = `${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    return Object.entries(db.users)
      .filter(([, u]) => u.birthday && String(u.birthday).slice(5, 10) === mmdd)
      .map(([uid, u]) => ({ uid, name: u.name, isMe: uid === currentUserId }))
  }, [db, currentUserId])

  const saveProfile = useCallback((payload) => saveStaff(currentUserId, payload), [saveStaff, currentUserId])

  return (
    <AppShell user={currentUser} tabs={TABS} activeTab={activeTab} onTabChange={open} layout="staff">
      {todayBirthdays.length > 0 && (
        <div className="birthday-bar">
          {todayBirthdays.map(({ uid, name, isMe }) => (
            <div key={uid} className="birthday-item">
              🎂 {isMe ? "It's your birthday! Happy birthday!" : `Today is ${name}'s birthday! 🎉`}
            </div>
          ))}
        </div>
      )}

      {activeTab === 'home' && (
        <>
          <ClockTab
            userId={currentUserId} user={currentUser}
            db={db} helpers={helpers}
            clockSession={clockSession}
            onClockIn={clockIn}
            onBreakStart={breakStart} onBreakEnd={breakEnd}
            onSetRoleOfDay={setRoleOfDay}
          />
          <HomeExtras db={db} uid={currentUserId} onOpenSwaps={() => open('schedule')} />
        </>
      )}
      {activeTab === 'schedule' && (
        <>
          <SwapRequests db={db} uid={currentUserId} helpers={helpers} answerSwap={answerSwap} />
          <UpcomingShifts db={db} uid={currentUserId} helpers={helpers} askSwap={askSwap} />
          <button type="button" className="outline-btn wide" onClick={() => { open('more'); setPage('calendar') }}>Open calendar</button>
          {isTeamLead && (
            <TeamSchedules userId={currentUserId} user={currentUser} db={db} helpers={helpers} assignShift={assignShift} deleteShift={deleteShift} />
          )}
        </>
      )}
      {activeTab === 'leave' && (
        <>
          <LeaveApplyTab userId={currentUserId} db={db} helpers={helpers} onSubmitLeave={submitLeave} leaveTypes={leaveTypes} />
          <LeaveHistoryTab userId={currentUserId} db={db} helpers={helpers} onRevokeLeave={revokeLeave} />
        </>
      )}
      {activeTab === 'more' && (
        <More page={page} onPage={setPage} onLogout={logout}>
          {page === 'breakage' && <BreakageTab userId={currentUserId} db={db} helpers={helpers} onSubmitBreakage={submitBreakage} />}
          {page === 'calendar' && (
            <CalendarView db={db} helpers={helpers} currentUserId={currentUserId} currentUser={currentUser}
              onAddEvent={addCalendarEvent} onDeleteEvent={deleteCalendarEvent} />
          )}
          {page === 'attendance' && <MyAttendance db={db} uid={currentUserId} />}
          {page === 'holidays' && <HolidaysEarned db={db} uid={currentUserId} helpers={helpers} />}
          {page === 'settings' && <SettingsTab user={currentUser} onChangePassword={changePassword} onSaveProfile={saveProfile} />}
        </More>
      )}
    </AppShell>
  )
}
