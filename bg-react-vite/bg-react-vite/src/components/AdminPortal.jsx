import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { compressImage, daysLeft, localDateToStr, timeStrToMinutes, todayStr } from '../utils'
import { sgTime } from '../attendance'
import { CREWS, byCrew } from '../crew'
import CrewRows from './admin/CrewRows'
import SetCrews from './admin/SetCrews'
import AppShell from './AppShell'
import Badge from './Badge'
import CalendarView from './CalendarView'
import Modal from './Modal'
import Corrections, { PinModal } from './admin/Corrections'
import MonthlyReport from './admin/Reports'
import Requests from './admin/Requests'
import { UsualWeek, WeekGrid } from './admin/Roster'
import Today from './admin/Today'

// ─── Live Attendance ─────────────────────────────────────────────────────────
function AttendancePanel({ db, helpers, live = false }) {
  const today = todayStr()
  const [tab, setTab] = useState(live ? 'live' : 'all')
  const [histFilter, setHistFilter] = useState('')
  const [monthFilter, setMonthFilter] = useState('')

  const activeSessions = useMemo(() =>
    Object.entries(db.activeSessions || {}).map(([uid, session]) => {
      const user       = db.users[uid]
      const todayShift = helpers.getTodayShift(uid)
      const expStart   = todayShift?.source === 'clockin' ? '' : todayShift?.startTime || user?.expectedStart || ''
      let lateMin = 0
      if (expStart && session.startedAt) {
        const clockedAt = new Date(session.startedAt)
        lateMin = Math.max(0, timeStrToMinutes(sgTime(clockedAt)) - timeStrToMinutes(expStart))
      }
      return { uid, user, session, expStart, lateMin, branch: helpers.getBranch(session.branchId) }
    })
  , [db.activeSessions, db.users, helpers])

  const allAttendance = useMemo(() =>
    Object.entries(db.attendance).flatMap(([uid, records]) =>
      records.map((rec, idx) => ({ ...rec, uid, idx }))
    ).sort((a, b) => b.date.localeCompare(a.date))
  , [db.attendance])

  const todayAttendance = useMemo(() => allAttendance.filter((r) => r.date === today), [allAttendance, today])

  const filteredAttendance = useMemo(() => histFilter.trim()
    ? allAttendance.filter(r => (db.users[r.uid]?.name||'').toLowerCase().includes(histFilter.toLowerCase()) || r.date.includes(histFilter))
    : allAttendance
  , [allAttendance, histFilter, db.users])

  const reportAttendance = useMemo(() => {
    const filtered = monthFilter ? filteredAttendance.filter(r => r.date.startsWith(monthFilter)) : filteredAttendance
    return filtered
  }, [filteredAttendance, monthFilter])

  function downloadCSV() {
    const headers = ['Staff','Date','Expected Start','Expected End','In','Branch','Location','Late (min)','Early Leave (min)','Overtime (min)','Break (min)','Role']
    const rows = reportAttendance.map(r=>[
      db.users[r.uid]?.name||r.uid, r.date, r.expectedStart||'', r.expectedEnd||'',
      r.in||'',
      r.branchName||'', r.corrected?'Corrected':r.locOk?'On-site':'Flagged',
      r.lateMinutes||0, r.earlyLeaveMinutes||0, r.overtimeMinutes||0,
      r.breakMinutes||0, r.roleOfDay||''
    ])
    const csv = [headers,...rows].map(row=>row.map(v=>`"${String(v).replaceAll('"','""')}"`).join(',')).join('\n')
    const blob = new Blob([csv],{type:'text/csv'})
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href=url; a.download=`attendance-${monthFilter||'all'}.csv`; a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div>
      {!live && <div className="brush-row">
        <button className={`pill${tab === 'all' ? ' active' : ''}`} onClick={() => setTab('all')}>All history</button>
        <button className={`pill${tab === 'today' ? ' active' : ''}`} onClick={() => setTab('today')}>Today's records</button>
      </div>}

      {tab === 'live' && (
        <div className="table-card">
          <table>
            <thead><tr><th>Staff</th><th>Branch</th><th>Clocked in at</th><th>Expected start</th><th>Late by</th><th>Break</th><th>Location</th></tr></thead>
            <tbody>
              {activeSessions.length === 0
                ? <tr><td colSpan="7" className="empty-cell">No one is currently clocked in</td></tr>
                : <CrewRows staff={activeSessions.map((s) => [s.uid, s.user || {}, s])} columns={7}>{([, , { uid, user, session, expStart, lateMin, branch }]) => {
                  const allowance = user?.breakAllowanceMinutes || 0
                  let breakCell
                  if (session.onBreak) {
                    const taken = session.totalBreakMinutes || 0
                    const overshoot = allowance > 0 && taken > allowance
                    breakCell = (
                      <Badge tone={overshoot ? 'danger' : 'warn'}>
                        {'On break ' + taken + 'm'}{allowance > 0 ? ' / ' + allowance + 'm' : ''}
                      </Badge>
                    )
                  } else if ((session.totalBreakMinutes || 0) > 0) {
                    const taken = session.totalBreakMinutes
                    const overshoot = allowance > 0 && taken > allowance
                    breakCell = (
                      <span style={{ color: overshoot ? 'var(--danger)' : 'var(--muted)' }}>
                        {taken + 'm break taken'}{allowance > 0 ? ' / ' + allowance + 'm' : ''}
                      </span>
                    )
                  } else {
                    breakCell = '—'
                  }
                  return (
                    <tr key={uid}>
                      <td>{user?.name}</td>
                      <td>{branch?.name || session.branchName}</td>
                      <td>{new Date(session.startedAt).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Singapore' })}</td>
                      <td>{expStart || '—'}</td>
                      <td>{lateMin > 0 ? <Badge tone="warn">{lateMin}m late</Badge> : <Badge tone="success">On time</Badge>}</td>
                      <td>{breakCell}</td>
                      <td><Badge tone={session.locOk ? 'success' : 'danger'}>{session.locOk ? 'On-site' : 'Flagged'}</Badge></td>
                    </tr>
                  )
                }}</CrewRows>}
            </tbody>
          </table>
        </div>
      )}

      {(tab === 'today' || tab === 'all') && (
        <div className="table-card">
          {tab === 'all' && (
            <div className="filter-row" style={{gap:8,flexWrap:'wrap',marginBottom:8}}>
              <input className="search-input" placeholder="Filter by name or date…" value={histFilter} onChange={e=>setHistFilter(e.target.value)} />
              <input type="month" className="si-time" value={monthFilter} onChange={e=>setMonthFilter(e.target.value)} style={{width:150}} />
              <button className="ghost-btn" onClick={downloadCSV}>⬇ Download CSV</button>
              {reportAttendance.length > 0 && (
                <span style={{fontSize:12,color:'var(--muted)',marginLeft:'auto',alignSelf:'center'}}>
                  {reportAttendance.length} record{reportAttendance.length !== 1 ? 's' : ''}
                  {!monthFilter && reportAttendance.length > 100 ? ' — use month filter to narrow results' : ''}
                </span>
              )}
            </div>
          )}
          <table>
            <thead><tr><th>Staff</th><th>Date</th><th>In</th><th>Branch</th><th>Location</th><th>Timing</th><th>Role</th></tr></thead>
            <tbody>
              {(tab === 'today' ? todayAttendance : reportAttendance).length === 0
                ? <tr><td colSpan="7" className="empty-cell">No records</td></tr>
                : (tab === 'today' ? todayAttendance : reportAttendance).slice(0, 200).map((rec) => (
                  <tr key={`${rec.uid}-${rec.date}-${rec.in}`}>
                    <td>{db.users[rec.uid]?.name}</td>
                    <td style={{whiteSpace:'nowrap'}}>{helpers.fmtDate(rec.date)}</td>
                    <td>{rec.in}</td>
                    <td>{rec.branchName}</td>
                    <td><Badge tone={rec.corrected ? 'info' : rec.locOk ? 'success' : 'danger'}>{rec.corrected ? 'Corrected' : rec.locOk ? 'On-site' : 'Flagged'}</Badge></td>
                    <td style={{whiteSpace:'nowrap'}}><div className="stack-inline">{helpers.getTimingBadges(rec).map((t) => <Badge key={t} tone={t.includes('Late') || t.includes('early') ? 'warn' : 'info'}>{t}</Badge>)}</div></td>
                    <td>{rec.roleOfDay || '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ─── Breakages (admin) ───────────────────────────────────────────────────────
function BreakagesPanel({ db, helpers }) {
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState(null)  // url string

  const allBreakages = Object.entries(db.breakages || {}).flatMap(([uid, records]) =>
    records.map((r) => ({ ...r, uid }))
  ).sort((a, b) => {
    if (b.date !== a.date) return b.date.localeCompare(a.date)
    return new Date(b.createdAt) - new Date(a.createdAt)
  })

  const filtered = search.trim()
    ? allBreakages.filter((b) =>
        (db.users[b.uid]?.name || '').toLowerCase().includes(search.toLowerCase()) ||
        b.reason.toLowerCase().includes(search.toLowerCase())
      )
    : allBreakages

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Breakage reports</div>
        <input
          className="search-input"
          placeholder="Search staff or reason…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {/* Desktop table */}
      <div className="table-card leave-table-desktop">
        <table>
          <thead>
            <tr><th>Staff</th><th>Date</th><th>Time</th><th>Reason</th><th>Photo</th><th>Submitted</th></tr>
          </thead>
          <tbody>
            {filtered.length === 0
              ? <tr><td colSpan="6" className="empty-cell">No breakage reports</td></tr>
              : filtered.map((b) => (
                <tr key={b.id}>
                  <td><strong>{db.users[b.uid]?.name || b.uid}</strong></td>
                  <td>{helpers.fmtDate(b.date)}</td>
                  <td>{b.time || '—'}</td>
                  <td className="td-reason">{b.reason}</td>
                  <td>
                    {b.attachmentUrl
                      ? (
                        <button className="ghost-btn breakage-thumb-btn" onClick={() => setPreview(b.attachmentUrl)}>
                          <img src={b.attachmentUrl} loading="lazy" alt="breakage" className="breakage-thumb-sm" />
                        </button>
                      )
                      : '—'}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', color: 'var(--muted)', fontSize: 12 }}>
                    {b.createdAt ? new Date(b.createdAt).toLocaleString('en-SG', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore' }) : '—'}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="leave-cards-mobile">
        {filtered.length === 0
          ? <div className="table-card"><div className="empty-cell">No breakage reports</div></div>
          : filtered.map((b) => (
            <div key={b.id} className="breakage-card">
              <div className="breakage-card-header">
                <strong>{db.users[b.uid]?.name || b.uid}</strong>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>{helpers.fmtDate(b.date)}{b.time ? ` · ${b.time}` : ''}</span>
              </div>
              <div className="breakage-card-reason">{b.reason}</div>
              {b.attachmentUrl && (
                <button className="ghost-btn breakage-thumb-btn" onClick={() => setPreview(b.attachmentUrl)} style={{ marginTop: 8 }}>
                  <img src={b.attachmentUrl} loading="lazy" alt="breakage" className="breakage-thumb-sm" />
                </button>
              )}
            </div>
          ))}
      </div>

      {/* Full-size image preview modal */}
      {preview && (
        <div className="modal-overlay" onClick={() => setPreview(null)}>
          <div className="breakage-fullimg-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close breakage-fullimg-close" onClick={() => setPreview(null)}>✕</button>
            <img src={preview} alt="breakage" className="breakage-fullimg" />
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Staff Profile View ───────────────────────────────────────────────────────
const MAX_AVATAR_ADMIN = 5 * 1024 * 1024

function StaffProfileView({ uid, db, helpers, leaveTypes, saveStaff, resetPassword, newSetupPin, correctClockIn, removeClockIn, deleteUser, setBalance, onBack }) {
  const [pin, setPin] = useState('')
  const u = db.users[uid]
  const [memo, setMemo]           = useState(u?.memo || '')
  const [memoSaved, setMemoSaved] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [resetForm, setResetForm] = useState({ next: '', confirm: '' })
  const [resetError, setResetError]     = useState('')
  const [resetSuccess, setResetSuccess] = useState('')

  const [editAvatar, setEditAvatar]                   = useState(u?.avatarUrl || '')
  const [editBirthday, setEditBirthday]               = useState(u?.birthday || '')
  const [editBreakAllowance, setEditBreakAllowance]   = useState(u?.breakAllowanceMinutes ?? 0)
  const [editStartDate, setEditStartDate]             = useState(u?.startDate || '')
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileSuccess, setProfileSuccess] = useState('')
  const avatarFileRef = useRef()

  const handleAvatarFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_AVATAR_ADMIN) { alert('Image must be under 5 MB.'); return }
    const url = await compressImage(file, 320, 0.85)
    setEditAvatar(url)
  }

  const saveProfileData = async () => {
    setProfileSaving(true)
    try {
      await saveStaff(uid, {
        avatarUrl: editAvatar || null,
        birthday: editBirthday || null,
        breakAllowanceMinutes: Number(editBreakAllowance) || 0,
        startDate: editStartDate || null,
      })
      setProfileSuccess('Saved!')
      setTimeout(() => setProfileSuccess(''), 2500)
    } finally {
      setProfileSaving(false)
    }
  }

  const saveMemo = async () => {
    await saveStaff(uid, { memo })
    setMemoSaved(true)
    setTimeout(() => setMemoSaved(false), 2500)
  }

  const handleReset = async () => {
    setResetError(''); setResetSuccess('')
    if (resetForm.next.length < 6) return setResetError('Password must be at least 6 characters.')
    if (resetForm.next !== resetForm.confirm) return setResetError('Passwords do not match.')
    try {
      await resetPassword(uid, resetForm.next)
      setResetSuccess('Password reset successfully.')
      setResetForm({ next: '', confirm: '' })
    } catch (err) { setResetError(err.message || 'Failed.') }
  }

  const DAY_NAMES = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 0: 'Sun' }
  const workDayStr = (u?.workDays || [])
    .slice().sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b))
    .map((d) => DAY_NAMES[d]).join(', ')

  const leaves     = (db.leaves[uid]     || []).slice(0, 15)
  const breakages  = (db.breakages?.[uid] || []).slice(0, 15)

  if (!u) return null

  return (
    <div>
      <div className="profile-header">
        <button className="ghost-btn profile-back-btn" onClick={onBack}>← Back</button>
        {editAvatar
          ? <img src={editAvatar} alt={u.initials} className="avatar-lg" />
          : <div className="avatar-lg-initials">{u.initials}</div>}
        <div>
          <span className="profile-name">{u.name}</span>
          <Badge tone={u.role === 'team_lead' ? 'info' : 'default'}>{helpers.cap(u.role)}</Badge>
        </div>
      </div>

      <div className="profile-grid-top">
        {/* Details */}
        <div className="panel">
          <div className="section-title">Details</div>
          {[
            ['Username',   uid],
            ['Branches',   helpers.getUserBranches(uid).map((b) => b.name).join(', ') || '—'],
            ['Hours',      `${u.expectedStart || '—'} – ${u.expectedEnd || '—'}`],
            ['Work days',  workDayStr || '—'],
            ['Reports to', u.reportsTo ? (db.users[u.reportsTo]?.name || u.reportsTo) : '—'],
          ].map(([label, value]) => (
            <div key={label} className="detail-row">
              <span className="detail-label">{label}</span>
              <strong className="detail-value">{value}</strong>
            </div>
          ))}

          {/* Avatar + birthday edit */}
          <div style={{ marginTop: 14 }}>
            <div className="avatar-upload-row" style={{ marginBottom: 10 }}>
              {editAvatar
                ? <img src={editAvatar} alt="avatar" className="avatar-lg" />
                : <div className="avatar-lg-initials">{u.initials}</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button className="ghost-btn" style={{ padding: '5px 10px', fontSize: 13 }}
                  onClick={() => avatarFileRef.current?.click()}>
                  {editAvatar ? 'Change photo' : 'Upload photo'}
                </button>
                {editAvatar && (
                  <button className="ghost-btn danger-text" style={{ padding: '5px 10px', fontSize: 13 }}
                    onClick={() => { setEditAvatar(''); if (avatarFileRef.current) avatarFileRef.current.value = '' }}>
                    Remove photo
                  </button>
                )}
                <input ref={avatarFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleAvatarFile} />
              </div>
            </div>
            <label className="field">
              <span>Birthday</span>
              <input type="date" value={editBirthday} onChange={(e) => setEditBirthday(e.target.value)} />
            </label>
            <label className="field">
              <span>Employment start date</span>
              <input type="date" value={editStartDate} onChange={(e) => setEditStartDate(e.target.value)} />
            </label>
            <label className="field">
              <span>Break allowance (minutes, 0 = no limit)</span>
              <input type="number" min={0} step={5} value={editBreakAllowance}
                onChange={(e) => setEditBreakAllowance(Number(e.target.value))} />
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button className="primary-btn" style={{ padding: '8px 14px', fontSize: 13 }}
                onClick={saveProfileData} disabled={profileSaving}>
                {profileSaving ? 'Saving…' : 'Save details'}
              </button>
              {profileSuccess && <span style={{ color: '#2e7d32', fontSize: 13, fontWeight: 600 }}>{profileSuccess}</span>}
            </div>
          </div>

          <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {u.mustSetPw && <div className="warn-box">{u.hasPin ? 'Has not used their one-time PIN yet.' : 'Has no password. Give them a one-time PIN so they can sign in.'}</div>}
            <button className="ghost-btn" onClick={() => {
              if (!u.mustSetPw && !confirm(`Give ${u.name} a one-time PIN? Their old password stops working and they are signed out.`)) return
              newSetupPin(uid).then(setPin).catch((err) => alert(err.message))
            }}>Give a one-time PIN</button>
            {pin && <PinModal name={u.name} username={uid} pin={pin} onClose={() => setPin('')} />}
            <button className="ghost-btn" onClick={() => setShowReset((r) => !r)}>
              {showReset ? 'Cancel' : 'Set a password for them'}
            </button>
            {showReset && (
              <div>
                <label className="field"><span>New password</span>
                  <input type="password" value={resetForm.next} onChange={(e) => setResetForm({ ...resetForm, next: e.target.value })} />
                </label>
                <label className="field"><span>Confirm</span>
                  <input type="password" value={resetForm.confirm} onChange={(e) => setResetForm({ ...resetForm, confirm: e.target.value })} />
                </label>
                {resetError   && <div className="error-box">{resetError}</div>}
                {resetSuccess && <div className="success-box">{resetSuccess}</div>}
                <button className="primary-btn" onClick={handleReset}>Reset password</button>
              </div>
            )}
            <button className="ghost-btn danger-text"
              onClick={() => { if (confirm(`Delete ${u.name}? This cannot be undone.`)) deleteUser(uid).then(onBack).catch((err) => alert(err.message)) }}>
              Delete staff member
            </button>
          </div>
        </div>

        {/* Memo */}
        <div className="panel">
          <div className="section-title">Memo</div>
          <textarea className="memo-textarea" value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="Notes about this staff member…" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
            <button className="primary-btn" onClick={saveMemo}>Save memo</button>
            {memoSaved && <span style={{ color: '#2e7d32', fontSize: 13, fontWeight: 600 }}>Saved!</span>}
          </div>
        </div>
      </div>

      {/* Leave balances */}
      <div className="section-title" style={{ marginTop: 4 }}>Leave balances</div>
      <div className="balance-grid" style={{ marginBottom: 16 }}>
        {(leaveTypes || []).map((lt) => {
          const bal = db.balances[uid]?.[lt.id] || { total: 0, used: 0 }
          return (
            <div key={lt.id} className="balance-card" style={{ borderTop: `3px solid ${lt.color}` }}>
              <div className="balance-title" style={{ color: lt.color }}>{lt.label || lt.name}</div>
              <div className="balance-value" style={{ color: lt.color }}>{daysLeft(bal)}</div>
              <div className="balance-sub">{bal.used} used of {bal.total}</div>
            </div>
          )
        })}
      </div>

      {/* Uniform warning */}
      {(u.uniformQuantity > 0) && (
        <div style={{ background: '#fff3f3', border: '1px solid var(--danger)', borderRadius: 8, padding: '12px 16px', marginBottom: 20, color: 'var(--danger)', fontSize: 14 }}>
          {u.uniformQuantity} uniform piece{u.uniformQuantity !== 1 ? 's' : ''} taken. Please ensure all company uniforms are returned by the final shift. Failure to do so will result in a replacement fee being deducted from the final paycheck.
        </div>
      )}

      {/* Attendance and corrections */}
      <div className="section-title">Attendance</div>
      <Corrections db={db} uid={uid} helpers={helpers} correctClockIn={correctClockIn} removeClockIn={removeClockIn} />

      {/* Leave history */}
      <div className="section-title">Leave history</div>
      <div className="table-card" style={{ marginBottom: 20 }}>
        <table>
          <thead><tr><th>Type</th><th>Start</th><th>End</th><th>Days</th><th>Reason</th><th>Status</th></tr></thead>
          <tbody>
            {leaves.length === 0
              ? <tr><td colSpan="6" className="empty-cell">No leave records</td></tr>
              : leaves.map((rec) => {
                  const lt = helpers.getLeaveType(rec.type)
                  return (
                    <tr key={rec.id}>
                      <td><span style={{ color: lt?.color }}>{rec.type}</span></td>
                      <td>{helpers.fmtDate(rec.start)}</td>
                      <td>{helpers.fmtDate(rec.end)}</td>
                      <td>{rec.days}</td>
                      <td className="td-reason">{rec.reason}</td>
                      <td>
                        <Badge tone={rec.status === 'approved' ? 'success' : rec.status === 'rejected' ? 'danger' : 'info'}>
                          {helpers.cap(rec.status)}
                        </Badge>
                      </td>
                    </tr>
                  )
                })}
          </tbody>
        </table>
      </div>

      {/* Breakage history */}
      <div className="section-title">Breakage history</div>
      <div className="table-card">
        <table>
          <thead><tr><th>Date</th><th>Time</th><th>Reason</th><th>Photo</th></tr></thead>
          <tbody>
            {breakages.length === 0
              ? <tr><td colSpan="4" className="empty-cell">No breakage records</td></tr>
              : breakages.map((b) => (
                <tr key={b.id}>
                  <td>{helpers.fmtDate(b.date)}</td>
                  <td>{b.time || '—'}</td>
                  <td className="td-reason">{b.reason}</td>
                  <td>
                    {b.attachmentUrl
                      ? <a href={b.attachmentUrl} target="_blank" rel="noopener noreferrer" className="link-btn">View photo</a>
                      : '—'}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Staff CRUD ──────────────────────────────────────────────────────────────
function StaffPanel({ db, helpers, leaveTypes, addUser, saveStaff, deleteUser, setBalance, resetPassword, newSetupPin, correctClockIn, removeClockIn }) {
  const [created, setCreated] = useState(null)
  const [createError, setCreateError] = useState('')
  const [profileUid, setProfileUid] = useState(null)
  const [createModal, setCreateModal] = useState(false)
  const [createForm, setCreateForm]   = useState({ name: '', username: '', role: 'staff', crew: '', branchIds: [], reportsTo: '' })
  const [rowEdits, setRowEdits]       = useState({})
  const [saving, setSaving]           = useState({})
  const [staffSearch, setStaffSearch] = useState('')
  const [perfMonth, setPerfMonth]     = useState(() => {
    const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`
  })

  const DAY_OPTIONS = [
    { value: 1, label: 'M' }, { value: 2, label: 'Tu' }, { value: 3, label: 'W' },
    { value: 4, label: 'Th' }, { value: 5, label: 'F' }, { value: 6, label: 'Sa' }, { value: 0, label: 'Su' },
  ]

  function initEdit(uid) {
    const u   = db.users[uid]
    const bal = db.balances[uid] || {}
    const balFields = {}
    leaveTypes.forEach((lt) => {
      balFields[`bal_${lt.id}`] = Number(bal[lt.id]?.total ?? lt.defaultDays ?? 0)
    })
    return {
      name:              u.name || '',
      role:              u.role || 'staff',
      crew:              u.crew || '',
      branchIds:         [...(u.branchIds || [])],
      expectedStart:     u.expectedStart || '',
      expectedEnd:       u.expectedEnd   || '',
      workDays:          [...(u.workDays || [1, 2, 3, 4, 5])],
      ...balFields,
      breakAllowanceMins: u.breakAllowanceMinutes || 0,
      startDate:         u.startDate || '',
    }
  }

  const getEdit = (uid) => rowEdits[uid] ?? initEdit(uid)

  const setField = (uid, field, value) =>
    setRowEdits((prev) => ({ ...prev, [uid]: { ...getEdit(uid), [field]: value } }))

  const toggleDay = (uid, day) => {
    const days = getEdit(uid).workDays
    setField(uid, 'workDays', days.includes(day) ? days.filter((d) => d !== day) : [...days, day])
  }

  const toggleBranch = (uid, bid) => {
    const ids = getEdit(uid).branchIds
    setField(uid, 'branchIds', ids.includes(bid) ? ids.filter((i) => i !== bid) : [...ids, bid])
  }

  const handleSave = async (uid) => {
    const edit = rowEdits[uid]
    if (!edit) return
    setSaving((prev) => ({ ...prev, [uid]: true }))
    try {
      await saveStaff(uid, {
        name: edit.name, role: edit.role, crew: edit.crew, branchIds: edit.branchIds,
        expectedStart: edit.expectedStart, expectedEnd: edit.expectedEnd,
        workDays: edit.workDays,
        breakAllowanceMinutes: edit.breakAllowanceMins,
        startDate: edit.startDate || null,
      })
      await Promise.all(
        // Only what was edited, so a holiday credit added meanwhile isn't undone.
        leaveTypes.filter((lt) => edit[`bal_${lt.id}`] !== initEdit(uid)[`bal_${lt.id}`])
          .map((lt) => setBalance(uid, lt.id, 'total', edit[`bal_${lt.id}`] ?? 0))
      )
      setRowEdits((prev) => { const n = { ...prev }; delete n[uid]; return n })
    } catch (err) {
      alert(err.message || 'Not saved. Please try again.')
    } finally {
      setSaving((prev) => { const n = { ...prev }; delete n[uid]; return n })
    }
  }

  const setCrew = async (uid, crew) => {
    await saveStaff(uid, { crew })
    // Keep any other unsaved edits in that row.
    setRowEdits((prev) => (prev[uid] ? { ...prev, [uid]: { ...prev[uid], crew } } : prev))
  }

  const handleCreate = async () => {
    if (!createForm.name.trim() || !createForm.username.trim()) return
    setCreateError('')
    try {
      const { id, pin } = await addUser({ ...createForm, reportsTo: createForm.reportsTo || null })
      setCreated({ name: createForm.name, username: id, pin })
    } catch (err) { return setCreateError(err.message) }
    setCreateModal(false)
    setCreateForm({ name: '', username: '', role: 'staff', crew: '', branchIds: [], reportsTo: '' })
  }

  const toggleCreateBranch = (bid) =>
    setCreateForm((prev) => ({
      ...prev,
      branchIds: prev.branchIds.includes(bid) ? prev.branchIds.filter((i) => i !== bid) : [...prev.branchIds, bid],
    }))

  const nonAdminUsers = useMemo(() =>
    Object.entries(db.users)
      .filter(([, u]) => u.role !== 'admin')
      .filter(([uid, u]) => !staffSearch.trim() ||
        u.name?.toLowerCase().includes(staffSearch.toLowerCase()) ||
        uid.toLowerCase().includes(staffSearch.toLowerCase())
      )
  , [db.users, staffSearch])

  if (profileUid && db.users[profileUid]) {
    return (
      <StaffProfileView
        uid={profileUid} db={db} helpers={helpers} leaveTypes={leaveTypes}
        saveStaff={saveStaff} resetPassword={resetPassword} newSetupPin={newSetupPin}
        correctClockIn={correctClockIn} removeClockIn={removeClockIn}
        deleteUser={deleteUser} setBalance={setBalance}
        onBack={() => setProfileUid(null)}
      />
    )
  }

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Team members</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="si-input"
            style={{ width: 200 }}
            placeholder="Search by name or username…"
            value={staffSearch}
            onChange={(e) => setStaffSearch(e.target.value)}
          />
          <button className="primary-btn" onClick={() => setCreateModal(true)}>+ Add staff</button>
        </div>
      </div>

      <SetCrews users={db.users} setCrew={setCrew} />

      <div className="table-card">
        <table className="staff-inline-table">
          <thead>
            <tr>
              <th>Name</th><th>Username</th><th>Role</th><th>Crew</th><th>Branches</th>
              <th>Start</th><th>End</th><th>Work days</th>
              {leaveTypes.map((lt) => (
                <th key={lt.id} title={`${lt.name}: total days given, before any are used`}>{lt.name.split(' ')[0]} total</th>
              ))}
              <th title="Total minus approved leave taken">Leave left</th>
              <th title="Company uniform taken by staff">Uniform</th>
              <th title="Break allowance in minutes (0 = no limit)">Break (min)</th>
              <th title="Employment start date">Start date</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <CrewRows staff={nonAdminUsers} columns={13 + leaveTypes.length}>{([uid]) => {
              const edit  = getEdit(uid)
              const dirty = !!rowEdits[uid]
              return (
                <tr key={uid} className={dirty ? 'row-dirty' : ''}>
                  <td>
                    <input className="si-input" value={edit.name}
                      onChange={(e) => setField(uid, 'name', e.target.value)} />
                  </td>
                  <td className="uid-cell">{uid}</td>
                  <td>
                    <select className="si-select" value={edit.role}
                      onChange={(e) => setField(uid, 'role', e.target.value)}>
                      <option value="staff">Staff</option>
                      <option value="team_lead">Team Lead</option>
                    </select>
                  </td>
                  <td>
                    <select className="si-select" style={{ width: 110 }} aria-label="Crew" value={edit.crew}
                      onChange={(e) => setField(uid, 'crew', e.target.value)}>
                      {CREWS.map((c) => <option key={c.id} value={c.id}>{c.id ? c.label.replace(' crew', '') : 'Not set'}</option>)}
                    </select>
                  </td>
                  <td>
                    <div className="si-chips">
                      {db.branches.map((b) => (
                        <button key={b.id} type="button"
                          className={`day-toggle${edit.branchIds.includes(b.id) ? ' active' : ''}`}
                          style={edit.branchIds.includes(b.id)
                            ? { background: b.color + '22', color: b.color, borderColor: b.color }
                            : {}}
                          onClick={() => toggleBranch(uid, b.id)}>
                          {b.name.length > 7 ? b.name.slice(0, 6) + '…' : b.name}
                        </button>
                      ))}
                    </div>
                  </td>
                  <td><input type="time" className="si-time" value={edit.expectedStart} onChange={(e) => setField(uid, 'expectedStart', e.target.value)} /></td>
                  <td><input type="time" className="si-time" value={edit.expectedEnd}   onChange={(e) => setField(uid, 'expectedEnd',   e.target.value)} /></td>
                  <td>
                    <div className="si-chips">
                      {DAY_OPTIONS.map((d) => (
                        <button key={d.value} type="button"
                          className={`day-toggle${edit.workDays.includes(d.value) ? ' active' : ''}`}
                          onClick={() => toggleDay(uid, d.value)}>
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </td>
                  {leaveTypes.map((lt) => (
                    <td key={lt.id}>
                      <input type="number" className="si-num" min={0} step={0.5} aria-label={`${lt.name} total`}
                        value={edit[`bal_${lt.id}`] ?? 0}
                        onChange={(e) => setField(uid, `bal_${lt.id}`, Number(e.target.value))} />
                    </td>
                  ))}
                  <td className="leave-left">
                    {[['AL', 'Annual Leave'], ['PH', 'PH Off-in-Lieu']].filter(([, id]) => leaveTypes.some((lt) => lt.id === id)).map(([short, id]) => {
                      const used = db.balances[uid]?.[id]?.used || 0
                      const left = daysLeft({ total: edit[`bal_${id}`], used })
                      return <div key={id} title={`${id}: ${used} used`}>{short} <strong className={left < 0 ? 'c-bad' : ''}>{left}</strong></div>
                    })}
                  </td>
                  <td>
                    <span style={{ fontSize: 12, fontWeight: 600, color: (db.users[uid]?.uniformQuantity > 0) ? 'var(--danger)' : 'var(--muted)' }}>
                      {db.users[uid]?.uniformQuantity > 0 ? `${db.users[uid].uniformQuantity} taken` : '—'}
                    </span>
                  </td>
                  <td><input type="number" className="si-num" min={0} style={{ width: 60 }} value={edit.breakAllowanceMins} onChange={(e) => setField(uid, 'breakAllowanceMins', Number(e.target.value))} /></td>
                  <td><input type="date" className="si-time" style={{ width: 120 }} value={edit.startDate} onChange={(e) => setField(uid, 'startDate', e.target.value)} /></td>
                  <td>
                    <div className="stack-inline">
                      <button className="ghost-btn si-view-btn" onClick={() => setProfileUid(uid)}>View</button>
                      {dirty && (
                        <button className="primary-btn si-save-btn" onClick={() => handleSave(uid)} disabled={saving[uid]}>
                          {saving[uid] ? '…' : 'Save'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            }}</CrewRows>
          </tbody>
        </table>
      </div>

      {/* Monthly Performance Panel */}
      <div style={{ marginTop: 32 }}>
        <div className="section-header" style={{ marginBottom: 12 }}>
          <div className="section-title">Monthly performance</div>
          <input
            type="month"
            className="si-time"
            value={perfMonth}
            onChange={(e) => setPerfMonth(e.target.value)}
          />
        </div>
        <div className="table-card">
          <table className="staff-inline-table">
            <thead>
              <tr>
                <th>Staff</th>
                <th title="Number of times clocked in late">Late count</th>
                <th title="Total late minutes accumulated">Late mins</th>
                <th title="Number of breakage reports submitted">Breakages</th>
                <th title="Number of sessions where break exceeded allowance">Overshot break</th>
              </tr>
            </thead>
            <tbody>
              <CrewRows staff={Object.entries(db.users).filter(([, u]) => u.role !== 'admin')} columns={5}>{([uid, u]) => {
                const attRecs = (db.attendance[uid] || []).filter((r) => r.date?.startsWith(perfMonth))
                const lateCount = attRecs.filter((r) => r.isLate || r.lateMinutes > 0).length
                const lateMins  = attRecs.reduce((s, r) => s + (r.lateMinutes || 0), 0)
                const allowance = u.breakAllowanceMinutes || 0
                const overshootCount = allowance > 0
                  ? attRecs.filter((r) => (r.breakMinutes || 0) > allowance).length
                  : 0
                const breakageRecs = (db.breakages?.[uid] || []).filter((b) => b.date?.startsWith(perfMonth))
                const breakageCount = breakageRecs.length
                return (
                  <tr key={uid}>
                    <td>{u.name}</td>
                    <td style={{ color: lateCount > 0 ? 'var(--danger)' : 'inherit' }}>{lateCount}</td>
                    <td style={{ color: lateMins > 0 ? 'var(--danger)' : 'inherit' }}>{lateMins > 0 ? `${lateMins}m` : '—'}</td>
                    <td style={{ color: breakageCount > 0 ? '#fb8c00' : 'inherit' }}>{breakageCount > 0 ? breakageCount : '—'}</td>
                    <td style={{ color: overshootCount > 0 ? 'var(--danger)' : 'inherit' }}>{overshootCount > 0 ? overshootCount : '—'}</td>
                  </tr>
                )
              }}</CrewRows>
            </tbody>
          </table>
        </div>
      </div>

      {created && <PinModal {...created} onClose={() => setCreated(null)} />}

      {createModal && (
        <Modal title="Add new team member" onClose={() => setCreateModal(false)}>
          <label className="field"><span>Full name</span>
            <input value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} />
          </label>
          <label className="field"><span>Username</span>
            <input value={createForm.username} onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })} />
          </label>
          <label className="field"><span>Role</span>
            <select value={createForm.role} onChange={(e) => setCreateForm({ ...createForm, role: e.target.value })}>
              <option value="staff">Staff</option>
              <option value="team_lead">Team Lead</option>
            </select>
          </label>
          <label className="field"><span>Crew</span>
            <select value={createForm.crew} onChange={(e) => setCreateForm({ ...createForm, crew: e.target.value })}>
              {CREWS.map((c) => <option key={c.id} value={c.id}>{c.id ? c.label : 'Not set'}</option>)}
            </select>
          </label>
          <label className="field"><span>Reports to</span>
            <select value={createForm.reportsTo} onChange={(e) => setCreateForm({ ...createForm, reportsTo: e.target.value })}>
              <option value="">— None —</option>
              {Object.entries(db.users).filter(([, u]) => u.role !== 'staff').map(([id, u]) => (
                <option key={id} value={id}>{u.name} ({helpers.cap(u.role)})</option>
              ))}
            </select>
          </label>
          <div className="field"><span>Branches</span>
            <div className="check-grid">
              {db.branches.map((b) => (
                <label className="check-chip" key={b.id}>
                  <input type="checkbox" checked={createForm.branchIds.includes(b.id)} onChange={() => toggleCreateBranch(b.id)} />
                  {b.name}
                </label>
              ))}
            </div>
          </div>
          {createError && <div className="error-box">{createError}</div>}
          <button className="primary-btn" onClick={handleCreate}>Create account</button>
        </Modal>
      )}
    </div>
  )
}

// ─── Branch Management ────────────────────────────────────────────────────────
function BranchForm({ f, setF }) {
  return (
    <>
      <label className="field"><span>Branch name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field"><span>Address</span><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      <div className="two-col-form">
        <label className="field"><span>Latitude</span><input type="number" step="0.00001" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} placeholder="e.g. 1.33968" /></label>
        <label className="field"><span>Longitude</span><input type="number" step="0.00001" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} placeholder="e.g. 103.77606" /></label>
      </div>
      <label className="field"><span>Clock-in radius (metres)</span><input type="number" min={50} max={500} value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value })} /></label>
      <label className="field"><span>Colour</span>
        <div className="color-row">
          {['#5b7fb8','#43a047','#e53935','#fb8c00','#AB47BC','#00acc1','#546e7a'].map((c) => (
            <button key={c} className={`color-dot${f.color === c ? ' selected' : ''}`} style={{ background: c }} onClick={() => setF({ ...f, color: c })} />
          ))}
        </div>
      </label>
    </>
  )
}

function BranchPanel({ db, helpers, addBranch, saveBranch, deleteBranch }) {
  const [modal, setModal]   = useState(null)   // null | 'new' | branchId
  const [form, setForm]     = useState({ name: '', address: '', lat: '', lng: '', radius: 100, color: '#7986CB' })
  const [editForm, setEditForm] = useState(null)

  const openNew = () => { setForm({ name: '', address: '', lat: '', lng: '', radius: 100, color: '#7986CB' }); setModal('new') }
  const openEdit = (b) => { setEditForm({ ...b, lat: b.lat ?? '', lng: b.lng ?? '' }); setModal(b.id) }

  const handleCreate = () => {
    if (!form.name.trim()) return
    addBranch(form)
    setModal(null)
  }

  const handleSave = () => {
    if (!editForm) return
    saveBranch(editForm.id, editForm)
    setModal(null)
  }

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Branches</div>
        <button className="primary-btn" onClick={openNew}>+ New branch</button>
      </div>
      <div className="branch-grid">
        {db.branches.map((b) => (
          <div key={b.id} className="branch-card" style={{ borderTop: `4px solid ${b.color}` }}>
            <div className="branch-name">{b.name}</div>
            <div className="branch-addr">{b.address || '—'}</div>
            <div className="branch-meta">
              <span>GPS: {b.lat ? `${b.lat}, ${b.lng}` : 'Not set'}</span>
              <span>Radius: {b.radius}m</span>
            </div>
            <div className="branch-staff">
              Staff: {Object.values(db.users).filter((u) => (u.branchIds || []).includes(b.id)).map((u) => u.name).join(', ') || '—'}
            </div>
            <div className="stack-inline" style={{ marginTop: 10 }}>
              <button className="ghost-btn" onClick={() => openEdit(b)}>Edit</button>
              {db.branches.length > 1 && (
                <button className="ghost-btn danger-text" onClick={() => { if (confirm(`Delete branch "${b.name}"?`)) deleteBranch(b.id) }}>Delete</button>
              )}
            </div>
          </div>
        ))}
      </div>

      {modal === 'new' && (
        <Modal title="New branch" onClose={() => setModal(null)}>
          <BranchForm f={form} setF={setForm} />
          <button className="primary-btn" onClick={handleCreate}>Create branch</button>
        </Modal>
      )}
      {modal && modal !== 'new' && editForm && (
        <Modal title={`Edit branch — ${editForm.name}`} onClose={() => setModal(null)}>
          <BranchForm f={editForm} setF={setEditForm} />
          <button className="primary-btn" onClick={handleSave}>Save changes</button>
        </Modal>
      )}
    </div>
  )
}

// ─── Shift Templates ─────────────────────────────────────────────────────────
function TemplateForm({ f, setF }) {
  return (
    <>
      <label className="field"><span>Template name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Morning" /></label>
      <div className="two-col-form">
        <label className="field"><span>Start time</span><input type="time" value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></label>
        <label className="field"><span>End time</span><input type="time" value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></label>
      </div>
      <label className="field"><span>Colour</span>
        <div className="color-row">
          {['#FFB74D','#4DB6AC','#7986CB','#e53935','#43a047','#AB47BC','#00acc1'].map((c) => (
            <button key={c} className={`color-dot${f.color === c ? ' selected' : ''}`} style={{ background: c }} onClick={() => setF({ ...f, color: c })} />
          ))}
        </div>
      </label>
    </>
  )
}

function TemplatesPanel({ db, addShiftTemplate, saveShiftTemplate, deleteShiftTemplate }) {
  const [modal, setModal] = useState(null)
  const [form, setForm]   = useState({ name: '', startTime: '09:00', endTime: '18:00', color: '#7986CB' })
  const [editForm, setEditForm] = useState(null)

  const openNew  = () => { setForm({ name: '', startTime: '09:00', endTime: '18:00', color: '#7986CB' }); setModal('new') }
  const openEdit = (t) => { setEditForm({ ...t }); setModal(t.id) }

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Shift templates</div>
        <button className="primary-btn" onClick={openNew}>+ New template</button>
      </div>
      <div className="template-grid">
        {(db.shiftTemplates || []).map((tpl) => (
          <div key={tpl.id} className="template-card" style={{ borderLeft: `5px solid ${tpl.color}` }}>
            <div className="template-name">{tpl.name}</div>
            <div className="template-hours">{tpl.startTime} – {tpl.endTime}</div>
            <div className="stack-inline" style={{ marginTop: 8 }}>
              <button className="ghost-btn" onClick={() => openEdit(tpl)}>Edit</button>
              <button className="ghost-btn danger-text" onClick={() => { if (confirm(`Delete template "${tpl.name}"?`)) deleteShiftTemplate(tpl.id) }}>Delete</button>
            </div>
          </div>
        ))}
      </div>

      {modal === 'new' && (
        <Modal title="New shift template" onClose={() => setModal(null)}>
          <TemplateForm f={form} setF={setForm} />
          <button className="primary-btn" onClick={() => { if (!form.name) return; addShiftTemplate(form); setModal(null) }}>Create</button>
        </Modal>
      )}
      {modal && modal !== 'new' && editForm && (
        <Modal title={`Edit — ${editForm.name}`} onClose={() => setModal(null)}>
          <TemplateForm f={editForm} setF={setEditForm} />
          <button className="primary-btn" onClick={() => { saveShiftTemplate(editForm.id, editForm); setModal(null) }}>Save</button>
        </Modal>
      )}
    </div>
  )
}

function getMondayOfWeek(dateStr) {
  const d   = new Date(dateStr + 'T00:00:00')
  const day = d.getDay()
  d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day))
  return localDateToStr(d)
}

function dayInWeek(mondayStr, dayNum) {
  const d = new Date(mondayStr + 'T00:00:00')
  d.setDate(d.getDate() + dayNum - 1)
  return localDateToStr(d)
}

// ─── Schedule ────────────────────────────────────────────────────────────────
function SchedulePanel({ db, helpers, assignShift, deleteShift, currentUserId, loadData }) {
  const [selectedUid, setSelectedUid] = useState('')
  const [modal, setModal]             = useState(false)
  const [weekModal, setWeekModal]     = useState(false)
  const [recurModal, setRecurModal]   = useState(false)
  const [recurAssigning, setRecurAssigning] = useState(false)
  const [form, setForm]               = useState({ date: localDateToStr(new Date()), branchId: '', templateId: '', startTime: '09:00', endTime: '18:00', note: '', breakAllowed: true })
  const [weekForm, setWeekForm]       = useState({
    pickedDate: localDateToStr(new Date()), branchId: '', templateId: '',
    startTime: '09:00', endTime: '18:00',
    days: [1, 2, 3, 4, 5],
    breakAllowed: true,
  })
  const [recurForm, setRecurForm]     = useState({
    startDate: localDateToStr(new Date()), endDate: '', branchId: '', templateId: '',
    startTime: '09:00', endTime: '18:00',
    days: [1, 2, 3, 4, 5],
    breakAllowed: true,
  })

  const staffOptions = Object.entries(db.users).filter(([, u]) => u.role !== 'admin')

  const handleTemplateChange = (templateId) => {
    const tpl = helpers.getShiftTemplate(templateId)
    setForm((f) => ({ ...f, templateId, startTime: tpl?.startTime || f.startTime, endTime: tpl?.endTime || f.endTime }))
  }

  const handleWeekTemplateChange = (templateId) => {
    const tpl = helpers.getShiftTemplate(templateId)
    setWeekForm((f) => ({ ...f, templateId, startTime: tpl?.startTime || f.startTime, endTime: tpl?.endTime || f.endTime }))
  }

  const handleAssign = () => {
    if (!selectedUid || !form.date || !form.branchId) return
    assignShift(selectedUid, form).then(() => setModal(false)).catch((err) => alert(err.message))
  }

  const handleAssignWeek = async () => {
    if (!selectedUid || !weekForm.pickedDate || !weekForm.branchId || weekForm.days.length === 0) return
    const monday = getMondayOfWeek(weekForm.pickedDate)
    await Promise.all(weekForm.days.map((day) => {
      const date = dayInWeek(monday, day === 0 ? 7 : day)
      return assignShift(selectedUid, { date, branchId: weekForm.branchId, templateId: weekForm.templateId, startTime: weekForm.startTime, endTime: weekForm.endTime, breakAllowed: weekForm.breakAllowed })
    }))
    await loadData()
    setWeekModal(false)
  }

  const toggleWeekDay = (day) =>
    setWeekForm((f) => ({ ...f, days: f.days.includes(day) ? f.days.filter((d) => d !== day) : [...f.days, day] }))

  const toggleRecurDay = (day) =>
    setRecurForm((f) => ({ ...f, days: f.days.includes(day) ? f.days.filter((d) => d !== day) : [...f.days, day] }))

  const handleRecurTemplateChange = (templateId) => {
    const tpl = helpers.getShiftTemplate(templateId)
    setRecurForm((f) => ({ ...f, templateId, startTime: tpl?.startTime || f.startTime, endTime: tpl?.endTime || f.endTime }))
  }

  const handleAssignRecurring = async () => {
    if (!selectedUid || !recurForm.startDate || !recurForm.endDate || !recurForm.branchId || recurForm.days.length === 0) return
    setRecurAssigning(true)
    try {
      const start = new Date(recurForm.startDate + 'T00:00:00')
      const end   = new Date(recurForm.endDate   + 'T00:00:00')
      const dates = []
      for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        if (recurForm.days.includes(d.getDay())) dates.push(localDateToStr(new Date(d)))
      }
      await Promise.all(dates.map((date) => assignShift(selectedUid, {
        date, branchId: recurForm.branchId, templateId: recurForm.templateId,
        startTime: recurForm.startTime, endTime: recurForm.endTime,
        breakAllowed: recurForm.breakAllowed,
      })))
      await loadData()
      setRecurModal(false)
    } finally {
      setRecurAssigning(false)
    }
  }

  const recurDateCount = (() => {
    if (!recurForm.startDate || !recurForm.endDate) return 0
    const start = new Date(recurForm.startDate + 'T00:00:00')
    const end   = new Date(recurForm.endDate   + 'T00:00:00')
    let count = 0
    for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      if (recurForm.days.includes(d.getDay())) count++
    }
    return count
  })()

  // Upcoming shifts soonest first, past shifts latest first, a page at a time.
  const PAGE_SIZE = 10
  const [past, setPast] = useState(false)
  const [page, setPage] = useState(0)
  const today = todayStr()
  const shifts = (db.schedules?.[selectedUid] || []).filter((s) => (s.date < today) === past)
    .sort((a, b) => (past ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)))
  const pages = Math.max(1, Math.ceil(shifts.length / PAGE_SIZE))
  const shownPage = Math.min(page, pages - 1)
  const userSchedule = shifts.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE)

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Shift schedule</div>
        {selectedUid && (
          <div className="stack-inline">
            <button className="primary-btn" onClick={() => setModal(true)}>+ Assign shift</button>
            <button className="ghost-btn" onClick={() => setWeekModal(true)}>+ Assign week</button>
            <button className="ghost-btn" onClick={() => setRecurModal(true)}>+ Recurring</button>
          </div>
        )}
      </div>
      <label className="field" style={{ maxWidth: 280 }}>
        <span>Select staff member</span>
        <select value={selectedUid} onChange={(e) => { setSelectedUid(e.target.value); setPage(0) }}>
          <option value="">— Choose staff —</option>
          {byCrew(staffOptions).map((g) => (
            <optgroup key={g.id} label={g.label}>
              {g.people.map(([uid, u]) => <option key={uid} value={uid}>{u.name} ({helpers.cap(u.role)})</option>)}
            </optgroup>
          ))}
        </select>
      </label>

      {selectedUid && (
        <div className="brush-row">
          <button type="button" className={`pill${past ? '' : ' active'}`} onClick={() => { setPast(false); setPage(0) }}>Upcoming</button>
          <button type="button" className={`pill${past ? ' active' : ''}`} onClick={() => { setPast(true); setPage(0) }}>Past</button>
          {pages > 1 && (
            <>
              <button type="button" className="pill" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)}>‹ Previous</button>
              <span>Page {shownPage + 1} of {pages}</span>
              <button type="button" className="pill" disabled={shownPage === pages - 1} onClick={() => setPage(shownPage + 1)}>Next ›</button>
            </>
          )}
        </div>
      )}

      {selectedUid && (
        <div className="table-card">
          <table>
            <thead><tr><th>Date</th><th>Shift</th><th>Branch</th><th>Note</th><th>Break</th><th>Breakages</th><th>Action</th></tr></thead>
            <tbody>
              {userSchedule.length === 0
                ? <tr><td colSpan="7" className="empty-cell">{past ? 'No past shifts' : 'No upcoming shifts'}</td></tr>
                : userSchedule.map((s) => {
                    const tpl         = helpers.getShiftTemplate(s.templateId)
                    const branch      = helpers.getBranch(s.branchId)
                    const dayBreakages = (db.breakages?.[selectedUid] || []).filter((b) => b.date === s.date)
                    return (
                      <tr key={s.id}>
                        <td>{helpers.fmtDate(s.date)}</td>
                        <td>{tpl ? <span style={{ color: tpl.color }}>■ {tpl.name}</span> : 'Custom'}</td>
                        <td>{branch?.name || '—'}</td>
                        <td>{s.note || '—'}</td>
                        <td>{s.breakAllowed !== false ? '✓' : '—'}</td>
                        <td>
                          {dayBreakages.length > 0
                            ? <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                                {dayBreakages.length} report{dayBreakages.length > 1 ? 's' : ''}
                              </span>
                            : '—'}
                        </td>
                        <td><button className="ghost-btn danger-text" onClick={() => deleteShift(selectedUid, s.id)}>Remove</button></td>
                      </tr>
                    )
                  })}
            </tbody>
          </table>
        </div>
      )}

      {modal && (
        <Modal title={`Assign shift — ${db.users[selectedUid]?.name}`} onClose={() => setModal(false)}>
          <label className="field"><span>Date</span><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
          <label className="field"><span>Branch</span>
            <select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
              <option value="">— Select branch —</option>
              {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Shift template</span>
            <select value={form.templateId} onChange={(e) => handleTemplateChange(e.target.value)}>
              <option value="">— Custom / none —</option>
              {(db.shiftTemplates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {!form.templateId && <div className="two-col-form">
            <label className="field"><span>Start time</span><input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></label>
            <label className="field"><span>End time</span><input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></label>
          </div>}
          <label className="field"><span>Note (optional)</span><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
          <label className="check-chip"><input type="checkbox" checked={form.breakAllowed} onChange={(e)=>setForm({...form,breakAllowed:e.target.checked})} />Allow break</label>
          <button className="primary-btn" onClick={handleAssign}>Assign shift</button>
        </Modal>
      )}

      {weekModal && (
        <Modal title={`Assign week — ${db.users[selectedUid]?.name}`} onClose={() => setWeekModal(false)}>
          <label className="field"><span>Pick any day in the week</span>
            <input type="date" value={weekForm.pickedDate} onChange={(e) => setWeekForm({ ...weekForm, pickedDate: e.target.value })} />
          </label>
          <div className="field"><span>Days to assign</span>
            <div className="si-chips" style={{ marginTop: 6 }}>
              {[{v:1,l:'Mon'},{v:2,l:'Tue'},{v:3,l:'Wed'},{v:4,l:'Thu'},{v:5,l:'Fri'},{v:6,l:'Sat'},{v:0,l:'Sun'}].map(({v,l}) => (
                <button key={v} type="button"
                  className={`day-toggle${weekForm.days.includes(v) ? ' active' : ''}`}
                  onClick={() => toggleWeekDay(v)}>{l}</button>
              ))}
            </div>
          </div>
          <label className="field"><span>Branch</span>
            <select value={weekForm.branchId} onChange={(e) => setWeekForm({ ...weekForm, branchId: e.target.value })}>
              <option value="">— Select branch —</option>
              {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Shift template</span>
            <select value={weekForm.templateId} onChange={(e) => handleWeekTemplateChange(e.target.value)}>
              <option value="">— Custom / none —</option>
              {(db.shiftTemplates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {!weekForm.templateId && <div className="two-col-form">
            <label className="field"><span>Start time</span><input type="time" value={weekForm.startTime} onChange={(e) => setWeekForm({ ...weekForm, startTime: e.target.value })} /></label>
            <label className="field"><span>End time</span><input type="time" value={weekForm.endTime} onChange={(e) => setWeekForm({ ...weekForm, endTime: e.target.value })} /></label>
          </div>}
          <label className="check-chip"><input type="checkbox" checked={weekForm.breakAllowed} onChange={(e)=>setWeekForm({...weekForm,breakAllowed:e.target.checked})} />Allow break</label>
          <button className="primary-btn" onClick={handleAssignWeek} disabled={weekForm.days.length === 0 || !weekForm.branchId}>
            Assign {weekForm.days.length} day{weekForm.days.length !== 1 ? 's' : ''}
          </button>
        </Modal>
      )}

      {recurModal && (
        <Modal title={`Recurring shifts — ${db.users[selectedUid]?.name}`} onClose={() => setRecurModal(false)}>
          <div className="two-col-form">
            <label className="field"><span>Start date</span>
              <input type="date" value={recurForm.startDate} onChange={(e) => setRecurForm({ ...recurForm, startDate: e.target.value })} />
            </label>
            <label className="field"><span>End date</span>
              <input type="date" value={recurForm.endDate} min={recurForm.startDate} onChange={(e) => setRecurForm({ ...recurForm, endDate: e.target.value })} />
            </label>
          </div>
          <div className="field"><span>Repeat on days</span>
            <div className="si-chips" style={{ marginTop: 6 }}>
              {[{v:1,l:'Mon'},{v:2,l:'Tue'},{v:3,l:'Wed'},{v:4,l:'Thu'},{v:5,l:'Fri'},{v:6,l:'Sat'},{v:0,l:'Sun'}].map(({v,l}) => (
                <button key={v} type="button"
                  className={`day-toggle${recurForm.days.includes(v) ? ' active' : ''}`}
                  onClick={() => toggleRecurDay(v)}>{l}</button>
              ))}
            </div>
          </div>
          <label className="field"><span>Branch</span>
            <select value={recurForm.branchId} onChange={(e) => setRecurForm({ ...recurForm, branchId: e.target.value })}>
              <option value="">— Select branch —</option>
              {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Shift template</span>
            <select value={recurForm.templateId} onChange={(e) => handleRecurTemplateChange(e.target.value)}>
              <option value="">— Custom / none —</option>
              {(db.shiftTemplates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {!recurForm.templateId && <div className="two-col-form">
            <label className="field"><span>Start time</span><input type="time" value={recurForm.startTime} onChange={(e) => setRecurForm({ ...recurForm, startTime: e.target.value })} /></label>
            <label className="field"><span>End time</span><input type="time" value={recurForm.endTime} onChange={(e) => setRecurForm({ ...recurForm, endTime: e.target.value })} /></label>
          </div>}
          <label className="check-chip"><input type="checkbox" checked={recurForm.breakAllowed} onChange={(e) => setRecurForm({ ...recurForm, breakAllowed: e.target.checked })} />Allow break</label>
          {recurDateCount > 0 && (
            <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
              Will assign {recurDateCount} shift{recurDateCount !== 1 ? 's' : ''} (existing dates will be overwritten)
            </div>
          )}
          <button className="primary-btn" onClick={handleAssignRecurring}
            disabled={recurAssigning || recurDateCount === 0 || !recurForm.branchId || recurForm.days.length === 0}>
            {recurAssigning ? `Assigning…` : `Assign ${recurDateCount} shift${recurDateCount !== 1 ? 's' : ''}`}
          </button>
        </Modal>
      )}
    </div>
  )
}

// ─── Leave Types ─────────────────────────────────────────────────────────────
function LeaveTypesPanel({ db, addLeaveType, saveLeaveType, deleteLeaveType }) {
  const [modal, setModal]     = useState(null)  // null | 'new' | id (edit)
  const [form, setForm]       = useState({ name: '', color: '#43a047', defaultDays: 0, requiresFile: false })
  const [editForm, setEditForm] = useState(null)
  const [error, setError]     = useState('')

  const COLORS = ['#43a047','#e53935','#d81b60','#8e24aa','#fb8c00','#f4511e','#6d4c41','#546e7a','#757575','#00acc1','#5b7fb8','#AB47BC']

  const handleCreate = async () => {
    setError('')
    if (!form.name.trim()) return setError('Name is required')
    try {
      await addLeaveType(form)
      setModal(null)
    } catch (err) {
      setError(err.message || 'Failed to create')
    }
  }

  const handleSave = async () => {
    setError('')
    try {
      await saveLeaveType(editForm.id, { color: editForm.color, defaultDays: editForm.defaultDays, requiresFile: editForm.requiresFile })
      setModal(null)
    } catch (err) {
      setError(err.message || 'Failed to save')
    }
  }

  const handleDelete = async (id) => {
    if (!confirm('Delete this leave type? This cannot be undone if leave records exist.')) return
    try {
      await deleteLeaveType(id)
    } catch (err) {
      alert(err.message)
    }
  }

  const ColorPicker = ({ value, onChange }) => (
    <div className="color-row">
      {COLORS.map((c) => (
        <button key={c} className={`color-dot${value === c ? ' selected' : ''}`} style={{ background: c }} onClick={() => onChange(c)} />
      ))}
    </div>
  )

  const leaveTypes = db.leaveTypes || []

  return (
    <div>
      <div className="section-header">
        <div className="section-title">Leave types</div>
        <button className="primary-btn" onClick={() => { setForm({ name: '', color: '#43a047', defaultDays: 0, requiresFile: false }); setError(''); setModal('new') }}>+ New type</button>
      </div>
      <div className="table-card">
        <table>
          <thead>
            <tr><th>Name</th><th>Colour</th><th>Default days</th><th>Requires doc</th><th>Action</th></tr>
          </thead>
          <tbody>
            {leaveTypes.length === 0
              ? <tr><td colSpan="5" className="empty-cell">No leave types configured</td></tr>
              : leaveTypes.map((lt) => (
                <tr key={lt.id}>
                  <td><span className="lt-swatch" style={{ background: lt.color }} />{lt.name}</td>
                  <td><span className="lt-color-hex">{lt.color}</span></td>
                  <td>{lt.defaultDays === 0 ? 'Unlimited / N/A' : `${lt.defaultDays} days`}</td>
                  <td>{lt.requiresFile ? <Badge tone="warn">Required</Badge> : <Badge>No</Badge>}</td>
                  <td>
                    <div className="stack-inline">
                      <button className="ghost-btn" onClick={() => { setEditForm({ ...lt }); setError(''); setModal(lt.id) }}>Edit</button>
                      <button className="ghost-btn danger-text" onClick={() => handleDelete(lt.id)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {modal === 'new' && (
        <Modal title="New leave type" onClose={() => setModal(null)}>
          <label className="field"><span>Name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Emergency Leave" autoFocus /></label>
          <label className="field"><span>Default days (0 = unlimited/unpaid)</span><input type="number" min={0} step={0.5} value={form.defaultDays} onChange={(e) => setForm({ ...form, defaultDays: Number(e.target.value) })} /></label>
          <div className="field"><span>Colour</span><ColorPicker value={form.color} onChange={(c) => setForm({ ...form, color: c })} /></div>
          <label className="check-chip" style={{ marginBottom: 14 }}>
            <input type="checkbox" checked={form.requiresFile} onChange={(e) => setForm({ ...form, requiresFile: e.target.checked })} />
            Requires supporting document
          </label>
          {error && <div className="error-box">{error}</div>}
          <button className="primary-btn" onClick={handleCreate}>Create leave type</button>
        </Modal>
      )}

      {modal && modal !== 'new' && editForm && (
        <Modal title={`Edit — ${editForm.name}`} onClose={() => setModal(null)}>
          <label className="field"><span>Default days</span><input type="number" min={0} step={0.5} value={editForm.defaultDays} onChange={(e) => setEditForm({ ...editForm, defaultDays: Number(e.target.value) })} /></label>
          <div className="field"><span>Colour</span><ColorPicker value={editForm.color} onChange={(c) => setEditForm({ ...editForm, color: c })} /></div>
          <label className="check-chip" style={{ marginBottom: 14 }}>
            <input type="checkbox" checked={editForm.requiresFile} onChange={(e) => setEditForm({ ...editForm, requiresFile: e.target.checked })} />
            Requires supporting document
          </label>
          {error && <div className="error-box">{error}</div>}
          <button className="primary-btn" onClick={handleSave}>Save changes</button>
        </Modal>
      )}
    </div>
  )
}

// ─── Main AdminPortal ─────────────────────────────────────────────────────────
export default function AdminPortal({ state }) {
  const {
    db, currentUserId, currentUser, helpers,
    actLeave, addUser, saveStaff, deleteUser, setBalance, resetPassword,
    addBranch, saveBranch, deleteBranch,
    addShiftTemplate, saveShiftTemplate, deleteShiftTemplate,
    assignShift, deleteShift,
    addCalendarEvent, deleteCalendarEvent,
    changePassword, logout,
    addLeaveType, saveLeaveType, deleteLeaveType,
    leaveTypes, loadData, refreshActiveSessions,
    newSetupPin, saveUsualWeek, correctClockIn, removeClockIn, addHolidayDay, answerSwap, swapsSeen,
  } = state

  const [activeTab, setActiveTab] = useState('today')
  const [subs, setSubs] = useState({ roster: 'week', reports: 'monthly', settings: 'branches' })
  const notifiedRef  = useRef(new Set())
  const [lateAlerts, setLateAlerts] = useState([])

  const todayBirthdays = useMemo(() => {
    if (!db) return []
    const today = new Date()
    const mmdd  = `${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    return Object.entries(db.users)
      .filter(([, u]) => u.birthday && String(u.birthday).slice(5, 10) === mmdd)
      .map(([uid, u]) => ({ uid, name: u.name }))
  }, [db])

  // Poll only active sessions every 30 seconds — much lighter than full loadData()
  useEffect(() => {
    const id = setInterval(refreshActiveSessions, 30000)
    return () => clearInterval(id)
  }, [refreshActiveSessions])

  // Detect staff who are ≥15 min late and fire dismissable alerts
  useEffect(() => {
    if (!db?.activeSessions) return
    const newAlerts = []
    Object.entries(db.activeSessions).forEach(([uid, session]) => {
      const user     = db.users[uid]
      const shift    = helpers.getTodayShift(uid)
      const expStart = shift?.source === 'clockin' ? '' : shift?.startTime || user?.expectedStart || ''
      if (!expStart || !session.startedAt) return
      const clockedAt = new Date(session.startedAt)
      const lateMin = Math.max(0, timeStrToMinutes(sgTime(clockedAt)) - timeStrToMinutes(expStart))
      if (lateMin >= 15) {
        const key = `${uid}-${session.startedAt}`
        if (!notifiedRef.current.has(key)) {
          notifiedRef.current.add(key)
          newAlerts.push({ uid, name: user?.name || uid, lateMin, key })
        }
      }
    })
    if (newAlerts.length > 0) setLateAlerts((prev) => [...prev, ...newAlerts])
  }, [db?.activeSessions]) // eslint-disable-line react-hooks/exhaustive-deps

  const dismissAlert = useCallback((key) => {
    setLateAlerts((prev) => prev.filter((a) => a.key !== key))
  }, [])

  const pendingCount  = Object.values(db.leaves).flat().filter((l) => l.status === 'pending').length
  const newSwaps = (db.swaps || []).filter((x) => x.status === 'accepted' && !x.seen).length
  const open = (tab) => { setActiveTab(tab); window.scrollTo(0, 0) }

  const TABS = [
    { id: 'today',    label: 'Today',    icon: 'home' },
    { id: 'roster',   label: 'Roster',   icon: 'calendar' },
    { id: 'requests', label: 'Requests', icon: 'document', count: pendingCount + newSwaps },
    { id: 'reports',  label: 'Reports',  icon: 'chart' },
    { id: 'team',     label: 'Team',     icon: 'people' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ]
  const SUBS = {
    roster:   [['week', 'Week by week'], ['usual', 'Usual week (repeats)'], ['person', 'By person'], ['calendar', 'Calendar']],
    reports:  [['monthly', 'Monthly report'], ['history', 'Attendance history'], ['breakages', 'Breakages']],
    settings: [['branches', 'Branches'], ['templates', 'Shift templates'], ['leave-types', 'Leave types']],
  }
  const sub = subs[activeTab]

  return (
    <AppShell user={currentUser} onLogout={logout} onChangePassword={changePassword} activeTab={activeTab} onTabChange={open} layout="admin" tabs={TABS}>

      {/* Birthday banners */}
      {todayBirthdays.length > 0 && (
        <div className="birthday-bar">
          {todayBirthdays.map(({ uid, name }) => (
            <div key={uid} className="birthday-item">
              🎂 Today is {name}'s birthday! 🎉
            </div>
          ))}
        </div>
      )}

      {/* Late-arrival alert banners */}
      {lateAlerts.length > 0 && (
        <div className="late-alert-bar">
          {lateAlerts.map((alert) => (
            <div key={alert.key} className="late-alert-item">
              <span>⚠ {alert.name} is {alert.lateMin} min late</span>
              <button className="late-alert-dismiss" onClick={() => dismissAlert(alert.key)}>✕</button>
            </div>
          ))}
        </div>
      )}

      {SUBS[activeTab] && (
        <>
          <h1 className="page-title">{TABS.find((t) => t.id === activeTab).label}</h1>
          <div className="sub-tabs">
            {SUBS[activeTab].map(([id, label]) => (
              <button key={id} type="button" className={`sub-tab${sub === id ? ' active' : ''}`} onClick={() => setSubs((p) => ({ ...p, [activeTab]: id }))}>{label}</button>
            ))}
          </div>
        </>
      )}

      {activeTab === 'today' && <Today db={db} helpers={helpers} onOpen={open}><AttendancePanel db={db} helpers={helpers} live /></Today>}
      {activeTab === 'requests' && <Requests db={db} helpers={helpers} actLeave={actLeave} answerSwap={answerSwap} swapsSeen={swapsSeen} />}
      {activeTab === 'team' && (
        <StaffPanel db={db} helpers={helpers} leaveTypes={leaveTypes}
          addUser={addUser} saveStaff={saveStaff} deleteUser={deleteUser}
          setBalance={setBalance} resetPassword={resetPassword} newSetupPin={newSetupPin}
          correctClockIn={correctClockIn} removeClockIn={removeClockIn} />
      )}

      {activeTab === 'roster' && sub === 'week'     && <WeekGrid db={db} helpers={helpers} assignShift={assignShift} deleteShift={deleteShift} />}
      {activeTab === 'roster' && sub === 'usual'    && <UsualWeek db={db} helpers={helpers} saveUsualWeek={saveUsualWeek} />}
      {activeTab === 'roster' && sub === 'person'   && <SchedulePanel db={db} helpers={helpers} assignShift={assignShift} deleteShift={deleteShift} currentUserId={currentUserId} loadData={loadData} />}
      {activeTab === 'roster' && sub === 'calendar' && (
        <CalendarView db={db} helpers={helpers}
          currentUserId={currentUserId} currentUser={currentUser}
          onAddEvent={addCalendarEvent} onDeleteEvent={deleteCalendarEvent} />
      )}

      {activeTab === 'reports' && sub === 'monthly'   && <MonthlyReport db={db} helpers={helpers} addHolidayDay={addHolidayDay} />}
      {activeTab === 'reports' && sub === 'history'   && <AttendancePanel db={db} helpers={helpers} />}
      {activeTab === 'reports' && sub === 'breakages' && <BreakagesPanel db={db} helpers={helpers} />}

      {activeTab === 'settings' && sub === 'branches'    && <BranchPanel db={db} helpers={helpers} addBranch={addBranch} saveBranch={saveBranch} deleteBranch={deleteBranch} />}
      {activeTab === 'settings' && sub === 'templates'   && <TemplatesPanel db={db} addShiftTemplate={addShiftTemplate} saveShiftTemplate={saveShiftTemplate} deleteShiftTemplate={deleteShiftTemplate} />}
      {activeTab === 'settings' && sub === 'leave-types' && <LeaveTypesPanel db={db} addLeaveType={addLeaveType} saveLeaveType={saveLeaveType} deleteLeaveType={deleteLeaveType} />}
    </AppShell>
  )
}
