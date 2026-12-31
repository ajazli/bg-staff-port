import { useEffect, useState } from 'react'
import { api } from '../../api'
import { dayMonth, shortDay } from '../../attendance'
import { parseLocalDate, todayStr } from '../../utils'
import Badge from '../Badge'
import Modal from '../Modal'

const STATUS = { pending: ['Waiting', 'info'], accepted: ['Swapped', 'success'], declined: ['Declined', 'danger'], cancelled: ['Cancelled', 'default'], undone: ['Undone by manager', 'warn'] }

export function shiftLabel(helpers, s) {
  return [helpers.getShiftTemplate(s.templateId)?.name || 'Custom', helpers.getBranch(s.branchId)?.name].filter(Boolean).join(' · ')
}

// Upcoming shifts only, with no shift times.
export function UpcomingShifts({ db, uid, helpers, askSwap }) {
  const today = todayStr()
  const [swapping, setSwapping] = useState(null)
  const shifts = (db.schedules?.[uid] || []).filter((s) => s.date >= today).sort((a, b) => a.date.localeCompare(b.date))
  const asked = new Set((db.swaps || []).filter((s) => s.status === 'pending' && s.fromUser === uid).map((s) => s.from.date))
  return (
    <>
      <h1 className="page-title">Upcoming shifts</h1>
      <div className="panel list">
        {shifts.length === 0 && <p className="empty-cell">No upcoming shifts</p>}
        {shifts.map((s) => {
          const d = parseLocalDate(s.date)
          return (
            <div key={s.id} className="list-row">
              <div className="date-block"><small>{d.toLocaleDateString('en-GB', { weekday: 'short' })}</small><b>{d.getDate()}</b><small>{d.toLocaleDateString('en-GB', { month: 'short' })}</small></div>
              <div className="grow"><strong>{helpers.getShiftTemplate(s.templateId)?.name || 'Custom'}</strong>
                <small>{helpers.getBranch(s.branchId)?.name || '—'}{s.note ? ` · ${s.note}` : ''}</small></div>
              {s.date === today ? <Badge tone="info">Today</Badge>
                : <button type="button" className="outline-btn" onClick={() => setSwapping(s)}>{asked.has(s.date) ? 'Swap (asked)' : 'Swap'}</button>}
            </div>
          )
        })}
      </div>
      {swapping && <SwapModal shift={swapping} helpers={helpers} askSwap={askSwap} onClose={() => setSwapping(null)} />}
    </>
  )
}

function SwapModal({ shift, helpers, askSwap, onClose }) {
  const [options, setOptions] = useState(null)
  const [person, setPerson] = useState('')
  const [other, setOther] = useState('')
  const [error, setError] = useState('')
  const [state, setState] = useState('')
  useEffect(() => {
    let live = true
    api.swapOptions(shift.id).then((o) => live && setOptions(o || [])).catch((err) => live && setError(err.message))
    return () => { live = false }
  }, [shift.id])
  const chosen = options?.find((o) => o.userId === person)

  const send = async () => {
    setError(''); setState('sending')
    try { await askSwap(shift.id, other); setState('sent') } catch (err) { setError(err.message); setState('') }
  }

  if (state === 'sent') {
    return (
      <Modal title="Request sent" onClose={onClose}>
        <p>{chosen?.name} can now accept or decline. If they accept, both schedules change straight away and your manager is told.</p>
        <button className="primary-btn" onClick={onClose}>Done</button>
      </Modal>
    )
  }
  return (
    <Modal title="Swap a shift" onClose={onClose}>
      <div className="field"><span>You give</span><div className="static-field">{shortDay(shift.date)} · {shiftLabel(helpers, shift)}</div></div>
      {options === null && !error && <p className="hint">Finding shifts you can swap…</p>}
      {options?.length === 0 && <div className="info-panel">No one has a shift that can be swapped with this one.</div>}
      {options?.length > 0 && (
        <>
          <label className="field"><span>Swap with</span>
            <select value={person} onChange={(e) => { setPerson(e.target.value); setOther('') }}>
              <option value="">Choose a colleague</option>
              {options.map((o) => <option key={o.userId} value={o.userId}>{o.name}</option>)}
            </select></label>
          <label className="field"><span>You work instead</span>
            <select value={other} onChange={(e) => setOther(e.target.value)} disabled={!person}>
              <option value="">Choose their shift</option>
              {chosen?.shifts.map((s) => <option key={s.id} value={s.id}>{shortDay(s.date)} · {shiftLabel(helpers, s)}</option>)}
            </select></label>
          <p className="hint">Only shifts that don't clash are listed.</p>
        </>
      )}
      {error && <div className="error-box">{error}</div>}
      <button className="primary-btn" onClick={send} disabled={!other || state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send request'}</button>
    </Modal>
  )
}

export function SwapRequests({ db, uid, helpers, answerSwap }) {
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const swaps = db.swaps || []
  const asks = swaps.filter((s) => s.status === 'pending' && s.toUser === uid)
  const rest = swaps.filter((s) => !asks.includes(s)).slice(0, 10)
  const answer = async (id, what) => {
    setError(''); setBusy(id)
    try { await answerSwap(id, what) } catch (err) { setError(err.message) } finally { setBusy(null) }
  }
  if (!swaps.length) return null
  return (
    <div id="swaps">
      {error && <div className="error-box">{error}</div>}
      {asks.map((s) => (
        <div key={s.id} className="panel">
          <strong>{db.users[s.fromUser]?.name} would like to swap with you</strong>
          <div className="swap-sides">
            <div><small>You give</small><b>{shortDay(s.to.date)}</b><span>{shiftLabel(helpers, s.to)}</span></div>
            <div><small>You work instead</small><b>{shortDay(s.from.date)}</b><span>{shiftLabel(helpers, s.from)}</span></div>
          </div>
          <div className="warn-box">If you accept, both shifts change straight away.</div>
          <div className="btn-pair">
            <button className="outline-btn danger" disabled={busy === s.id} onClick={() => answer(s.id, 'decline')}>Decline</button>
            <button className="primary-btn" disabled={busy === s.id} onClick={() => answer(s.id, 'accept')}>Accept</button>
          </div>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="panel list">
          <h2 className="card-title">My swaps</h2>
          {rest.map((s) => {
            const mine = s.fromUser === uid
            const [give, take] = mine ? [s.from, s.to] : [s.to, s.from]
            return (
              <div key={s.id} className="list-row">
                <div className="grow"><strong>With {db.users[mine ? s.toUser : s.fromUser]?.name}</strong><small>{dayMonth(give.date)} for {dayMonth(take.date)}</small></div>
                <Badge tone={STATUS[s.status][1]}>{STATUS[s.status][0]}</Badge>
                {s.status === 'pending' && mine && <button className="outline-btn" disabled={busy === s.id} onClick={() => answer(s.id, 'cancel')}>Cancel</button>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
