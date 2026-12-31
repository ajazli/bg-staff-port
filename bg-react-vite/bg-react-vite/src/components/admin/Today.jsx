import { dayStatus, sgTime } from '../../attendance'
import { byCrew } from '../../crew'
import { todayStr } from '../../utils'
import Badge from '../Badge'

export default function Today({ db, helpers, onOpen, children }) {
  const today = todayStr()
  const people = Object.entries(db.users).filter(([, u]) => u.role !== 'admin').map(([uid, u]) => {
    const day = dayStatus(db, uid, today)
    const session = db.activeSessions?.[uid]
    return { uid, name: u.name, crew: u.crew, ...day, session, here: !!(session || day.record) }
  })
  const rostered = people.filter((p) => p.shift && !p.leave)
  const waiting = rostered.filter((p) => !p.here)
  const lateNow = (p) => p.status === 'missed' || (p.shift?.startTime && p.shift.startTime < sgTime(Date.now()))
  const away = people.filter((p) => p.leave)
  const newSwaps = (db.swaps || []).filter((s) => s.status === 'accepted' && !s.seen).length
  const pending = Object.values(db.leaves).flat().filter((l) => l.status === 'pending').length
  const groups = (list) => byCrew(list.map((p) => [p.uid, p])).map((g) => ({ ...g, people: g.people.map(([, p]) => p) }))
  const split = (list) => groups(list).map((g) => `${g.id ? g.label.replace(' crew', '') : 'Not set'} ${g.people.length}`).join(' · ')
  const noPin = Object.entries(db.users).filter(([, u]) => u.mustSetPw && !u.hasPin)

  return (
    <>
      <h1 className="page-title">Today</h1>
      {(newSwaps > 0 || pending > 0) && (
        <button type="button" className="panel row-link" onClick={() => onOpen('requests')}>
          <span className="grow"><strong>{[pending && `${pending} leave request${pending > 1 ? 's' : ''} waiting`, newSwaps && `${newSwaps} new shift swap${newSwaps > 1 ? 's' : ''}`].filter(Boolean).join(' and ')}</strong></span>
          <span aria-hidden="true">›</span>
        </button>
      )}
      {noPin.length > 0 && (
        <button type="button" className="panel row-link" onClick={() => onOpen('team')}>
          <span className="grow"><strong>{noPin.length} account{noPin.length > 1 ? 's need' : ' needs'} a one-time PIN</strong>
            <small>{noPin.map(([, u]) => u.name).join(', ')} can't sign in until you give them one. Open Team, then View.</small></span>
          <span aria-hidden="true">›</span>
        </button>
      )}
      <div className="stat-grid">
        <div className="stat-card"><div className="stat-value">{rostered.length}</div><div>Rostered</div><small className="muted-copy">{split(rostered)}</small></div>
        <div className="stat-card"><div className="stat-value c-ok">{people.filter((p) => p.here).length}</div><div>Clocked in</div><small className="muted-copy">{split(people.filter((p) => p.here))}</small></div>
        <div className="stat-card"><div className="stat-value c-late">{waiting.length}</div><div>Not in yet</div><small className="muted-copy">{split(waiting)}</small></div>
        <div className="stat-card"><div className="stat-value">{away.length}</div><div>On leave</div><small className="muted-copy">{split(away)}</small></div>
      </div>
      {waiting.length > 0 && (
        <div className="panel list">
          <h2 className="card-title">Not in yet</h2>
          {groups(waiting.sort((a, b) => (a.shift.startTime || '').localeCompare(b.shift.startTime || ''))).map((g) => (
            <section key={g.id}>
              <h3 className="crew-title">{g.label} ({g.people.length})</h3>
              {g.people.map((p) => (
            <div key={p.uid} className="list-row">
              <div className="grow"><strong>{p.name}</strong><small>{helpers.getShiftTemplate(p.shift.templateId)?.name || 'Custom'} · {helpers.getBranch(p.shift.branchId)?.name || '—'}</small></div>
              <Badge tone={p.status === 'missed' ? 'danger' : lateNow(p) ? 'warn' : 'info'}>{p.status === 'missed' ? 'Missed' : lateNow(p) ? 'Late' : 'Due'}</Badge>
            </div>
              ))}
            </section>
          ))}
        </div>
      )}
      {away.length > 0 && <p className="hint">On leave: {away.map((p) => p.name).join(', ')}</p>}
      <h2 className="card-title">Clocked in now</h2>
      {children}
    </>
  )
}
