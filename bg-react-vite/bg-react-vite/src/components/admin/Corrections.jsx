import { useState } from 'react'
import { dayStatus, sgTime, shortDay } from '../../attendance'
import { localDateToStr, todayStr } from '../../utils'
import AttendanceMonth, { MonthCounts } from '../AttendanceMonth'
import Modal from '../Modal'

export default function Corrections({ db, uid, helpers, correctClockIn, removeClockIn }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const [date, setDate] = useState('')
  const [form, setForm] = useState({ inTime: '', branchId: '', reason: '' })
  const [state, setState] = useState({})
  const day = date ? dayStatus(db, uid, date) : null
  const changes = (db.attendanceChanges?.[uid] || []).filter((c) => c.date.startsWith(month))

  const pick = (d) => {
    if (d > todayStr()) return
    const { record, shift } = dayStatus(db, uid, d)
    setDate(d); setState({})
    setForm({ inTime: record?.in || '', branchId: record?.branchId || shift?.branchId || db.users[uid].branchIds?.[0] || '', reason: '' })
  }
  const run = async (fn, done) => {
    setState({ busy: true })
    try { await fn(); setForm((f) => ({ ...f, reason: '' })); setState({ done }) } catch (err) { setState({ error: err.message }) }
  }

  return (
    <div className="correct-grid">
      <div className="panel"><MonthCounts db={db} uid={uid} month={month} /><AttendanceMonth db={db} uid={uid} month={month} onMonth={(m) => { setMonth(m); setDate('') }} selected={date} onPick={pick} /></div>
      <div>
        <div className="panel">
          {!day && <p className="muted-copy">Tap a day to correct or add a clock-in.</p>}
          {day && (
            <>
              <h2 className="card-title">{day.record ? 'Correct' : 'Add'} clock-in, {shortDay(date)}</h2>
              <small className="muted-copy">{day.shift?.startTime ? `Rostered ${day.shift.startTime}–${day.shift.endTime}` : day.shift ? 'Shift added at clock-in' : 'No shift rostered'}{day.leave ? `, on ${day.leave.type}` : ''}</small>
              <label className="field"><span>Correct time</span><input type="time" value={form.inTime} onChange={(e) => setForm({ ...form, inTime: e.target.value })} /></label>
              <label className="field"><span>Branch</span>
                <select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}><option value="">Choose</option>{db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <label className="field"><span>Reason</span><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Phone had no signal" /></label>
              {state.error && <div className="error-box">{state.error}</div>}
              {state.done && <div className="success-box">{state.done}</div>}
              <div className="btn-pair">
                {day.record && <button className="outline-btn danger" disabled={state.busy || !form.reason.trim()} onClick={() => confirm(`Remove this clock-in on ${shortDay(date)}?`) && run(() => removeClockIn(uid, date, form.reason), 'Clock-in removed.')}>Remove</button>}
                <button className="primary-btn" disabled={state.busy || !form.inTime || !form.reason.trim()} onClick={() => run(() => correctClockIn(uid, date, form), 'Saved.')}>Save correction</button>
              </div>
            </>
          )}
        </div>
        <div className="panel list">
          <h2 className="card-title">Change history</h2>
          {changes.length === 0 && <p className="muted-copy">No changes this month.</p>}
          {changes.map((c, i) => (
            <div key={i} className="list-row"><div className="grow">
              <strong>{shortDay(c.date)}: {c.from && c.to ? `${c.from} changed to ${c.to}` : c.to ? `${c.to} added` : `${c.from} removed`}</strong>
              <small>{c.reason}</small><small>By {db.users[c.by]?.name || 'a former admin'} · {helpers.fmtDate(localDateToStr(new Date(c.at)))}, {sgTime(c.at)}</small></div></div>
          ))}
          <p className="hint">The original time is always kept.</p>
        </div>
      </div>
    </div>
  )
}

export function PinModal({ name, username, pin, onClose }) {
  return (
    <Modal title="One-time PIN" onClose={onClose}>
      <p>Give this PIN to {name}. They sign in with the username <strong>{username}</strong>, leave the password empty, then enter the PIN and choose a password.</p>
      <div className="pin-show">{pin}</div>
      <div className="warn-box">It is shown only now and works once. You can make a new one at any time.</div>
      <button className="primary-btn" onClick={onClose}>Done</button>
    </Modal>
  )
}
