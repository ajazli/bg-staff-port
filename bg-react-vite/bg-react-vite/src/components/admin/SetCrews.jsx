import { useState } from 'react'
import { CREWS } from '../../crew'

// One tap each for anyone without a crew. Goes away once everyone has one.
export default function SetCrews({ users, setCrew }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const people = Object.entries(users).filter(([, u]) => u.role !== 'admin' && !u.crew)
  if (!people.length) return null
  const choose = async (uid, crew) => {
    setBusy(uid); setError('')
    try { await setCrew(uid, crew) } catch (err) { setError(err.message || 'Not saved. Please try again.') } finally { setBusy('') }
  }
  return (
    <div className="panel list set-crews">
      <h2 className="card-title">Kitchen or service? ({people.length} not set)</h2>
      {people.map(([uid, u]) => (
        <div key={uid} className="list-row">
          <div className="grow"><strong>{u.name}</strong></div>
          {CREWS.filter((c) => c.id).map((c) => (
            <button key={c.id} type="button" className="pill" disabled={!!busy} aria-label={`${u.name}: ${c.label}`}
              onClick={() => choose(uid, c.id)}>{c.label.replace(' crew', '')}</button>
          ))}
        </div>
      ))}
      {error && <div className="error-box">{error}</div>}
    </div>
  )
}
