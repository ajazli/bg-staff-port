import { checkRequest } from '../../../server/days.js'
import { useEffect, useState } from 'react'
import { dateRange, dayMonth, shortDay } from '../../attendance'
import { todayStr } from '../../utils'
import Badge from '../Badge'
import { shiftLabel } from '../staff/Shifts'

const FILTERS = [['pending', 'Leave waiting'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']]
const TONE = { approved: 'success', rejected: 'danger', pending: 'info' }

function clash(db, helpers, l) {
  const shifts = (db.schedules?.[l.uid] || []).filter((s) => s.date >= l.start && s.date <= l.end)
  const others = Object.entries(db.leaves).flatMap(([uid, list]) => (uid === l.uid ? [] : list.filter((o) => o.status === 'approved' && o.start <= l.end && o.end >= l.start).map(() => db.users[uid]?.name)))
  const off = [...new Set(others)]
  const rostered = shifts.length ? `Rostered on ${shifts.slice(0, 4).map((s) => `${dayMonth(s.date)} (${helpers.getBranch(s.branchId)?.name || 'no branch'})`).join(', ')}${shifts.length > 4 ? ` and ${shifts.length - 4} more` : ''}. Approving leaves a gap.` : 'No roster clash.'
  return { ok: !shifts.length && !off.length, text: `${rostered} ${off.length ? `Also off: ${off.join(', ')}.` : 'Nobody else is off.'}` }
}

export default function Requests({ db, helpers, actLeave, answerSwap, swapsSeen }) {
  const [filter, setFilter] = useState('pending')
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const all = Object.entries(db.leaves).flatMap(([uid, list]) => list.map((l) => ({ ...l, uid }))).sort((a, b) => b.id - a.id)
  const waiting = all.filter((l) => l.status === 'pending').length
  const shown = filter === 'all' ? all : all.filter((l) => l.status === filter)
  const swaps = (db.swaps || []).filter((s) => ['accepted', 'undone', 'pending'].includes(s.status)).slice(0, 30)

  // Opening this page clears the "new swaps" notice.
  const unseen = (db.swaps || []).some((s) => s.status === 'accepted' && !s.seen)
  useEffect(() => { if (unseen) swapsSeen().catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key, fn) => { setBusy(key); setError(''); try { await fn() } catch (err) { setError(err.message) } finally { setBusy(null) } }

  return (
    <>
      <h1 className="page-title">Requests</h1>
      <p className="muted-copy">Approve leave here. Swaps are agreed between staff and listed for you to see.</p>
      <div className="brush-row">
        {FILTERS.map(([id, label]) => <button key={id} type="button" className={`pill${filter === id ? ' active' : ''}`} onClick={() => setFilter(id)}>{label}{id === 'pending' && waiting ? ` · ${waiting}` : ''}</button>)}
      </div>
      {error && <div className="error-box">{error}</div>}
      {shown.length === 0 && <div className="panel empty-cell">{filter === 'pending' ? 'No leave waiting for you' : 'No leave here'}</div>}
      {shown.slice(0, 100).map((l) => {
        const info = l.status === 'pending' ? clash(db, helpers, l) : null
        const after = checkRequest(db.balances[l.uid]?.[l.type], db.leaves[l.uid], l.type, l.start, l.end).after
        return (
          <div key={l.id} className="panel">
            <div className="req-head">
              <div className="grow"><strong>{db.users[l.uid]?.name}</strong>
                <small>{l.type} · {dateRange(l.start, l.end)} {l.end.slice(0, 4)} · {l.days} day{l.days > 1 ? 's' : ''}{l.status === 'pending' ? ` · ${after} will remain` : ''}</small></div>
              <Badge tone={TONE[l.status]}>{l.status === 'pending' ? 'Waiting' : helpers.cap(l.status)}</Badge>
            </div>
            {l.reason && l.reason !== '—' && <p className="req-reason">{l.reason}</p>}
            {l.attachmentUrl && <p><a className="link-btn" href={l.attachmentUrl} target="_blank" rel="noreferrer">Open document: {l.attachmentName || 'attachment'}</a></p>}
            {info && (
              <div className="req-foot">
                <div className={info.ok ? 'success-box' : 'warn-box'}>{info.text}</div>
                <button className="outline-btn danger" disabled={busy === l.id} onClick={() => run(l.id, () => actLeave(l.uid, l.id, 'rejected'))}>Reject</button>
                <button className="primary-btn" disabled={busy === l.id} onClick={() => run(l.id, () => actLeave(l.uid, l.id, 'approved'))}>Approve</button>
              </div>
            )}
          </div>
        )
      })}
      <div className="panel list">
        <h2 className="card-title">Shift swaps</h2>
        {swaps.length === 0 && <p className="empty-cell">No swaps yet</p>}
        {swaps.map((s) => {
          const [a, b] = [db.users[s.fromUser]?.name, db.users[s.toUser]?.name]
          const canUndo = s.status === 'accepted' && s.from.date > todayStr() && s.to.date > todayStr()
          return (
            <div key={s.id} className="list-row">
              <div className="grow"><strong>{a} and {b}</strong>
                <small>{s.status === 'pending' ? 'If accepted: ' : ''}{a} works {shortDay(s.to.date)} ({shiftLabel(helpers, s.to)}), {b} works {shortDay(s.from.date)} ({shiftLabel(helpers, s.from)})</small></div>
              <Badge tone={{ accepted: 'success', undone: 'warn', pending: 'info' }[s.status]}>{{ accepted: 'Swapped', undone: 'Undone', pending: `Waiting for ${b}` }[s.status]}</Badge>
              {canUndo && <button className="outline-btn" disabled={busy === `s${s.id}`} onClick={() => confirm(`Give ${a} and ${b} their original shifts back?`) && run(`s${s.id}`, () => answerSwap(s.id, 'undo'))}>Undo</button>}
            </div>
          )
        })}
      </div>
    </>
  )
}
