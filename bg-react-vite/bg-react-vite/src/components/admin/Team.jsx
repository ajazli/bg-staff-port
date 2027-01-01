import { useState } from 'react'
import { CREWS } from '../../crew'
import { daysLeft, okToLeave, todayStr } from '../../utils'
import Badge from '../Badge'
import Modal from '../Modal'
import { PinModal } from './Corrections'
import CrewRows from './CrewRows'
import Person from './Person'
import SetCrews from './SetCrews'

const EMPTY = { name: '', username: '', role: 'staff', crew: '', branchIds: [], reportsTo: '' }

function AddStaff({ db, helpers, addUser, onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })
  const toggleBranch = (id) => setForm({ ...form, branchIds: form.branchIds.includes(id) ? form.branchIds.filter((b) => b !== id) : [...form.branchIds, id] })
  const create = async () => {
    if (!form.name.trim() || !form.username.trim()) return setError('Enter a name and a username.')
    setError(''); setBusy(true)
    try {
      const { id, pin } = await addUser({ ...form, reportsTo: form.reportsTo || null })
      onCreated({ name: form.name, username: id, pin })
    } catch (err) { setError(err.message); setBusy(false) }
  }
  return (
    <Modal title="Add new team member" onClose={onClose}>
      <label className="field"><span>Full name</span><input value={form.name} onChange={set('name')} /></label>
      <label className="field"><span>Username</span><input value={form.username} onChange={set('username')} /></label>
      <label className="field"><span>Role</span>
        <select value={form.role} onChange={set('role')}><option value="staff">Staff</option><option value="team_lead">Team Lead</option></select>
      </label>
      <label className="field"><span>Crew</span>
        <select value={form.crew} onChange={set('crew')}>{CREWS.map((c) => <option key={c.id} value={c.id}>{c.id ? c.label : 'Not set'}</option>)}</select>
      </label>
      <label className="field"><span>Reports to</span>
        <select value={form.reportsTo} onChange={set('reportsTo')}>
          <option value="">— None —</option>
          {Object.entries(db.users).filter(([, u]) => u.role !== 'staff').map(([id, u]) => <option key={id} value={id}>{u.name} ({helpers.cap(u.role)})</option>)}
        </select>
      </label>
      <div className="field"><span>Branches</span>
        <div className="check-grid">
          {db.branches.map((b) => (
            <label className="check-chip" key={b.id}><input type="checkbox" checked={form.branchIds.includes(b.id)} onChange={() => toggleBranch(b.id)} />{b.name}</label>
          ))}
        </div>
      </div>
      {error && <div className="error-box">{error}</div>}
      <button className="primary-btn" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
    </Modal>
  )
}

function Performance({ db, staff }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const count = (n, className) => <td className={`num${n ? ` ${className}` : ''}`}>{n || '—'}</td>
  return (
    <section>
      <div className="title-row">
        <h2 className="card-title">Monthly performance</h2>
        <input type="month" aria-label="Performance month" className="pill-select" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      <div className="table-card">
        <table>
          <thead><tr><th>Staff</th><th className="num">Times late</th><th className="num">Minutes late</th><th className="num">Breakages</th><th className="num" title="Days the break went over the allowance">Long breaks</th></tr></thead>
          <tbody>
            <CrewRows staff={staff} columns={5}>{([uid, u]) => {
              const records = (db.attendance[uid] || []).filter((r) => r.date?.startsWith(month))
              const allowance = u.breakAllowanceMinutes || 0
              return (
                <tr key={uid}>
                  <td>{u.name}</td>
                  {count(records.filter((r) => r.isLate || r.lateMinutes > 0).length, 'c-bad')}
                  {count(records.reduce((n, r) => n + (r.lateMinutes || 0), 0), 'c-bad')}
                  {count((db.breakages?.[uid] || []).filter((b) => b.date?.startsWith(month)).length, 'c-late')}
                  {count(allowance ? records.filter((r) => (r.breakMinutes || 0) > allowance).length : 0, 'c-bad')}
                </tr>
              )
            }}</CrewRows>
          </tbody>
        </table>
      </div>
    </section>
  )
}

export default function Team(props) {
  const { db, helpers, leaveTypes, addUser, saveStaff } = props
  const [open, setOpen] = useState('')
  const [adding, setAdding] = useState(false)
  const [created, setCreated] = useState(null)
  const [search, setSearch] = useState('')
  const [crew, setCrew] = useState('all')
  const go = (uid) => { setOpen(uid); window.scrollTo(0, 0) }

  if (open && db.users[open]) return <Person key={open} uid={open} {...props} onBack={() => okToLeave() && go('')} onDeleted={() => go('')} />

  const staff = Object.entries(db.users).filter(([, u]) => u.role !== 'admin').sort((a, b) => a[1].name.localeCompare(b[1].name))
  const inCrew = (id) => staff.filter(([, u]) => (u.crew || '') === id)
  const find = search.trim().toLowerCase()
  const shown = (crew === 'all' ? staff : inCrew(crew)).filter(([uid, u]) => u.name.toLowerCase().includes(find) || uid.toLowerCase().includes(find))
  const kinds = [['AL', 'Annual Leave'], ['PH', 'PH Off-in-Lieu']].filter(([, id]) => leaveTypes.some((t) => t.id === id))

  return (
    <>
      <div className="title-row">
        <h1 className="page-title">Team</h1>
        <input type="search" className="pill-select" aria-label="Search by name or username" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="primary-btn" onClick={() => setAdding(true)}>+ Add staff</button>
      </div>
      <SetCrews users={db.users} setCrew={(uid, value) => saveStaff(uid, { crew: value })} />
      <div className="brush-row">
        <button type="button" className={`pill${crew === 'all' ? ' active' : ''}`} onClick={() => setCrew('all')}>Everyone {staff.length}</button>
        {CREWS.filter((c) => c.id).map((c) => (
          <button key={c.id} type="button" className={`pill${crew === c.id ? ' active' : ''}`} onClick={() => setCrew(c.id)}>{c.label.replace(' crew', '')} {inCrew(c.id).length}</button>
        ))}
      </div>
      <div className="table-card team-list">
        <table>
          <thead><tr><th>Name</th><th className="wide-only">Branch</th>{kinds.map(([short]) => <th key={short} className="num">{short} left</th>)}<th className="wide-only" /><th /></tr></thead>
          <tbody>
            {!shown.length && <tr><td colSpan={4 + kinds.length} className="empty-cell">No one found</td></tr>}
            <CrewRows staff={shown} columns={4 + kinds.length}>{([uid, u]) => {
              const status = u.mustSetPw && <Badge tone={u.hasPin ? 'info' : 'warn'}>{u.hasPin ? 'PIN not used yet' : 'Needs a PIN'}</Badge>
              return (
                <tr key={uid} className="row-open" onClick={() => go(uid)}>
                  <td><strong>{u.name}</strong>{u.role === 'team_lead' && <small className="muted-copy"> Team lead</small>}<div className="phone-only">{status}</div></td>
                  <td className="wide-only">{helpers.getUserBranches(uid).map((b) => b.name).join(', ') || '—'}</td>
                  {kinds.map(([short, id]) => {
                    const left = daysLeft(db.balances[uid]?.[id])
                    return <td key={short} className={`num${left < 0 ? ' c-bad' : ''}`}>{left}</td>
                  })}
                  <td className="wide-only">{status}</td>
                  <td className="num"><button type="button" className="link-btn" aria-label={`Open ${u.name}`}>Open ›</button></td>
                </tr>
              )
            }}</CrewRows>
          </tbody>
        </table>
      </div>
      <Performance db={db} staff={staff} />
      {adding && <AddStaff db={db} helpers={helpers} addUser={addUser} onClose={() => setAdding(false)} onCreated={(c) => { setAdding(false); setCreated(c) }} />}
      {created && <PinModal {...created} onClose={() => setCreated(null)} />}
    </>
  )
}
