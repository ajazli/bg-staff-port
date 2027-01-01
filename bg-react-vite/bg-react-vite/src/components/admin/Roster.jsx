import { useMemo, useState } from 'react'
import { holidayName, leaveOn, mondayOf, shiftDate, shiftOn, shortDay } from '../../attendance'
import { todayStr } from '../../utils'
import CrewRows from './CrewRows'
import Modal from '../Modal'

const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']]
const staffOf = (db) => Object.entries(db.users).filter(([, u]) => u.role !== 'admin').sort((a, b) => a[1].name.localeCompare(b[1].name))

function ShiftCell({ s, helpers, extra }) {
  const tpl = helpers.getShiftTemplate(s.templateId)
  const color = tpl?.color || '#7986CB'
  return (
    <span className="shift-cell" title={s.startTime ? `${s.startTime}–${s.endTime}` : undefined} style={{ borderLeftColor: color, background: `${color}22` }}>
      <b>{tpl?.name || (s.source === 'clockin' ? 'Added at clock-in' : 'Custom')}</b><small>{helpers.getBranch(s.branchId)?.name || 'No branch'}</small>{extra}
    </span>
  )
}

function BranchPick({ db, value, onChange, all }) {
  return (
    <select className="pill-select" aria-label="Branch" value={value} onChange={(e) => onChange(e.target.value)}>
      {all && <option value="">All branches</option>}
      {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  )
}

// ─── Usual week: choose a shift, then click the days ─────────────────────────
export function UsualWeek({ db, helpers, saveUsualWeek }) {
  const templates = db.shiftTemplates || []
  const [brush, setBrush] = useState(templates[0]?.id || 'custom')
  const [branchId, setBranchId] = useState(db.branches[0]?.id || '')
  const [custom, setCustom] = useState({ startTime: '09:00', endTime: '18:00' })
  const [breakAllowed, setBreakAllowed] = useState(true)
  const [drafts, setDrafts] = useState({})
  const [replace, setReplace] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const staff = staffOf(db)
  const saved = (uid) => db.usualWeeks?.[uid] || []
  const week = (uid) => drafts[uid] || saved(uid)
  const changed = Object.keys(drafts)

  const paint = (uid, weekday) => {
    setMessage(null)
    const rest = week(uid).filter((d) => d.weekday !== weekday)
    if (brush === 'off') return setDrafts((p) => ({ ...p, [uid]: rest }))
    const tpl = templates.find((t) => t.id === brush)
    const { startTime, endTime } = tpl || custom
    setDrafts((p) => ({ ...p, [uid]: [...rest, { weekday, branchId, templateId: tpl?.id || null, startTime, endTime, breakAllowed, note: '' }] }))
  }

  // Start from the week that is already on the roster, for anyone without a usual week.
  const empty = staff.filter(([uid]) => !week(uid).length)
  const copyThisWeek = () => {
    const monday = mondayOf(todayStr())
    const next = {}
    empty.forEach(([uid]) => {
      const days = WEEK.flatMap(([weekday], i) => {
        const s = shiftOn(db, uid, shiftDate(monday, i))
        return s?.branchId && s.startTime && s.endTime ? [{ weekday, branchId: s.branchId, templateId: s.templateId, startTime: s.startTime, endTime: s.endTime, breakAllowed: s.breakAllowed, note: '' }] : []
      })
      if (days.length) next[uid] = days
    })
    setMessage(Object.keys(next).length ? null : { bad: true, text: 'No shifts found this week to copy.' })
    setDrafts((p) => ({ ...p, ...next }))
  }

  const undoEdits = (uid) => setDrafts((p) => { const n = { ...p }; delete n[uid]; return n })
  const clear = async (uid) => {
    const { name } = db.users[uid]
    if (!confirm(`Clear ${name}'s usual week? The shifts it added from tomorrow are removed too. Shifts you added by hand stay.`)) return
    setSaving(true); setMessage(null)
    try {
      await saveUsualWeek(uid, [], false)
      undoEdits(uid)
      setMessage({ text: `${name}'s usual week is cleared.` })
    } catch (err) { setMessage({ bad: true, text: err.message }) } finally { setSaving(false) }
  }

  const save = async () => {
    if (replace && !confirm('Replace every shift already added from tomorrow for the people you changed? They will only work the days shown here.')) return
    setSaving(true); setMessage(null)
    let done = 0
    try {
      for (const uid of changed) {
        await saveUsualWeek(uid, drafts[uid], replace)
        done++
        setDrafts((p) => { const n = { ...p }; delete n[uid]; return n })
      }
      setMessage({ text: `Saved for ${done} ${done === 1 ? 'person' : 'people'}. The roster is filled five weeks ahead and keeps going.` })
    } catch (err) {
      setMessage({ bad: true, text: `${done ? `Saved ${done}, then stopped. ` : ''}${err.message}` })
    } finally { setSaving(false) }
  }

  return (
    <>
      <p className="muted-copy">Set each person's usual week once. It repeats every week until you change or clear it.</p>
      <div className="brush-row">
        <span>Choose a shift, then click the days:</span>
        {templates.map((t) => <button key={t.id} type="button" className={`pill${brush === t.id ? ' active' : ''}`} onClick={() => setBrush(t.id)}>{t.name}</button>)}
        <button type="button" className={`pill${brush === 'custom' ? ' active' : ''}`} onClick={() => setBrush('custom')}>Custom</button>
        <button type="button" className={`pill${brush === 'off' ? ' active' : ''}`} onClick={() => setBrush('off')}>Off</button>
        <BranchPick db={db} value={branchId} onChange={setBranchId} />
        <label className="check-chip"><input type="checkbox" checked={breakAllowed} onChange={(e) => setBreakAllowed(e.target.checked)} />Allow break</label>
      </div>
      {brush === 'custom' && (
        <div className="brush-row">
          <input type="time" aria-label="Start time" className="pill-select" value={custom.startTime} onChange={(e) => setCustom({ ...custom, startTime: e.target.value })} />
          to <input type="time" aria-label="End time" className="pill-select" value={custom.endTime} onChange={(e) => setCustom({ ...custom, endTime: e.target.value })} />
        </div>
      )}
      {empty.length > 0 && <button type="button" className="outline-btn" style={{ marginBottom: 12 }} onClick={copyThisWeek}>Copy this week's roster for anyone without a usual week</button>}
      <div className="table-card roster-wrap">
        <table className="roster">
          <thead><tr><th>Staff</th>{WEEK.map(([v, l]) => <th key={v}>Every {l}</th>)}</tr></thead>
          <tbody>
            <CrewRows staff={staff} columns={8}>{([uid, u]) => (
              <tr key={uid} className={drafts[uid] ? 'row-dirty' : ''}>
                <th scope="row">{u.name}
                  {drafts[uid] ? <button type="button" className="link-btn row-undo" disabled={saving} onClick={() => undoEdits(uid)}>Discard</button>
                    : saved(uid).length > 0 && <button type="button" className="link-btn row-undo" disabled={saving} onClick={() => clear(uid)}>Clear</button>}</th>
                {WEEK.map(([v, l]) => {
                  const s = week(uid).find((d) => d.weekday === v)
                  return (
                    <td key={v}><button type="button" className={`roster-btn${s ? '' : ' empty'}`} aria-label={`${u.name}, every ${l}`} onClick={() => paint(uid, v)}>
                      {s ? <ShiftCell s={s} helpers={helpers} /> : 'Off'}
                    </button></td>
                  )
                })}
              </tr>
            )}</CrewRows>
          </tbody>
        </table>
      </div>
      {message && <div className={message.bad ? 'error-box' : 'success-box'}>{message.text}</div>}
      {changed.length > 0 && (
        <div className="save-bar unsaved">
          <label className="check-chip"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />Replace shifts already added by hand</label>
          <span className="grow" />
          <button type="button" className="outline-btn" onClick={() => setDrafts({})} disabled={saving}>Discard all</button>
          <button type="button" className="primary-btn" onClick={save} disabled={saving}>{saving ? 'Saving…' : `Save ${changed.length} ${changed.length === 1 ? 'person' : 'people'}`}</button>
        </div>
      )}
      <p className="hint">Today and past days never change. Swapped shifts always stay. Leave sits on top of the usual week.</p>
    </>
  )
}

// ─── One week at a time ──────────────────────────────────────────────────────
export function WeekGrid({ db, helpers, assignShift, deleteShift }) {
  const [monday, setMonday] = useState(mondayOf(todayStr()))
  const [branch, setBranch] = useState('')
  const [editing, setEditing] = useState(null)
  const today = todayStr()
  const dates = useMemo(() => WEEK.map((_, i) => shiftDate(monday, i)), [monday])
  // No shift tomorrow, and nothing says they're off: no usual week, or it's one of their usual days.
  const tomorrow = shiftDate(today, 1)
  const weekday = new Date(`${tomorrow}T00:00:00Z`).getUTCDay()
  const unsure = staffOf(db).filter(([uid]) => {
    const usual = db.usualWeeks?.[uid] || []
    return !shiftOn(db, uid, tomorrow) && !leaveOn(db, uid, tomorrow) && (!usual.length || usual.some((d) => d.weekday === weekday))
  })
  const staff = staffOf(db).filter(([uid, u]) => !branch || (u.branchIds || []).includes(branch) || dates.some((d) => shiftOn(db, uid, d)?.branchId === branch))
  return (
    <>
      <div className="brush-row">
        <button type="button" className="pill" onClick={() => setMonday(shiftDate(monday, -7))}>‹ Earlier</button>
        <strong>{shortDay(dates[0])} – {shortDay(dates[6])}</strong>
        <button type="button" className="pill" onClick={() => setMonday(shiftDate(monday, 7))}>Later ›</button>
        <BranchPick db={db} value={branch} onChange={setBranch} all />
      </div>
      {unsure.length > 0 && <div className="warn-box">No shift tomorrow, {shortDay(tomorrow)}: {unsure.map(([, u]) => u.name).join(', ')}. Anyone working needs a shift to clock in.</div>}
      <div className="table-card roster-wrap">
        <table className="roster">
          <thead><tr><th>Staff</th>{dates.map((d) => <th key={d} className={d === today ? 'is-today' : ''}>{shortDay(d)}{holidayName(d) && <small> PH</small>}</th>)}</tr></thead>
          <tbody>
            <CrewRows staff={staff} columns={8}>{([uid, u]) => (
              <tr key={uid}>
                <th scope="row">{u.name}</th>
                {dates.map((d) => {
                  const s = shiftOn(db, uid, d)
                  const leave = leaveOn(db, uid, d)
                  return (
                    <td key={d}><button type="button" className={`roster-btn${s ? '' : ' empty'}`} aria-label={`${u.name}, ${shortDay(d)}`} onClick={() => setEditing({ uid, date: d, shift: s })}>
                      {s ? <ShiftCell s={s} helpers={helpers} extra={(leave || s.source === 'swap') && <em>{leave ? 'On leave' : 'Swapped'}</em>} /> : leave ? <em>Leave</em> : 'Off'}
                    </button></td>
                  )
                })}
              </tr>
            )}</CrewRows>
          </tbody>
        </table>
      </div>
      <p className="hint">Days without a shift show as Off. Click any day to add, change or remove a shift for that day only.</p>
      {editing && <DayModal key={`${editing.uid}${editing.date}`} {...editing} db={db} helpers={helpers} assignShift={assignShift} deleteShift={deleteShift} onClose={() => setEditing(null)} />}
    </>
  )
}

function DayModal({ uid, date, shift, db, helpers, assignShift, deleteShift, onClose }) {
  const templates = db.shiftTemplates || []
  const first = shift ? null : templates[0]
  const [form, setForm] = useState({
    branchId: shift?.branchId || db.users[uid].branchIds?.[0] || db.branches[0]?.id || '',
    templateId: shift ? shift.templateId || '' : first?.id || '',
    startTime: shift?.startTime || first?.startTime || '09:00', endTime: shift?.endTime || first?.endTime || '18:00',
    note: shift?.note || '', breakAllowed: shift ? shift.breakAllowed : true,
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); onClose() } catch (err) { setError(err.message); setBusy(false) } }
  const pick = (templateId) => { const t = helpers.getShiftTemplate(templateId); setForm((f) => ({ ...f, templateId, ...(t ? { startTime: t.startTime, endTime: t.endTime } : {}) })) }
  const leave = leaveOn(db, uid, date)
  return (
    <Modal title={`${db.users[uid].name}, ${shortDay(date)}`} onClose={onClose}>
      {leave && <div className="warn-box">On approved leave this day ({leave.type}).</div>}
      <label className="field"><span>Shift</span>
        <select value={form.templateId} onChange={(e) => pick(e.target.value)}>
          <option value="">Custom</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      <label className="field"><span>Branch</span>
        <select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>{db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      {!form.templateId && <div className="two-col-form">
        <label className="field"><span>Start time</span><input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></label>
        <label className="field"><span>End time</span><input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></label>
      </div>}
      <label className="field"><span>Note (optional)</span><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
      <label className="check-chip"><input type="checkbox" checked={form.breakAllowed} onChange={(e) => setForm({ ...form, breakAllowed: e.target.checked })} />Allow break</label>
      {error && <div className="error-box">{error}</div>}
      <div className="btn-pair" style={{ marginTop: 14 }}>
        {shift && <button className="outline-btn danger" disabled={busy} onClick={() => run(() => deleteShift(uid, shift.id))}>Remove shift</button>}
        <button className="primary-btn" disabled={busy || !form.branchId} onClick={() => run(() => assignShift(uid, { ...form, date }))}>Save shift</button>
      </div>
    </Modal>
  )
}
