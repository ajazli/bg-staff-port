import { useEffect, useRef, useState } from 'react'
import { CREWS } from '../../crew'
import { compressImage, daysLeft, todayStr } from '../../utils'
import Badge from '../Badge'
import Corrections, { PinModal } from './Corrections'

const DAYS = [[1, 'M'], [2, 'Tu'], [3, 'W'], [4, 'Th'], [5, 'F'], [6, 'Sa'], [0, 'Su']]
const MAIN_LEAVE = ['Annual Leave', 'PH Off-in-Lieu', 'Sick Leave']
// Leave that can have days left over from last year
const CARRIES = ['Annual Leave', 'PH Off-in-Lieu']
// Draft keys for leave look like 'total:Annual Leave' and 'carried:Annual Leave'
const isLeave = (key) => /^(total|carried):/.test(key)
const MAX_PHOTO = 5 * 1024 * 1024
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function More({ title, children }) {
  return <details className="panel more-panel"><summary>{title}</summary><div>{children}</div></details>
}

// Everything about one person. Edits are kept in `draft` until Save, which sends only what changed.
export default function Person({ uid, db, helpers, leaveTypes, saveStaff, setBalance, resetPassword, newSetupPin, correctClockIn, removeClockIn, deleteUser, onBack, onDeleted }) {
  const u = db.users[uid]
  const [draft, setDraft] = useState({})
  const [errors, setErrors] = useState({})
  const [status, setStatus] = useState('')
  const [allLeave, setAllLeave] = useState(false)
  const [pin, setPin] = useState('')
  const [password, setPassword] = useState(null)
  const [signIn, setSignIn] = useState({})
  const photo = useRef()
  const dirty = Object.keys(draft).length > 0

  useEffect(() => {
    if (!dirty) return undefined
    const warn = (e) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const types = [...leaveTypes].sort((a, b) => (MAIN_LEAVE.indexOf(a.id) + 1 || 99) - (MAIN_LEAVE.indexOf(b.id) + 1 || 99))
  const saved = {
    name: u.name || '', role: u.role || 'staff', crew: u.crew || '', branchIds: u.branchIds || [], workDays: u.workDays || [],
    reportsTo: u.reportsTo || '', expectedStart: u.expectedStart || '', expectedEnd: u.expectedEnd || '',
    breakAllowanceMinutes: u.breakAllowanceMinutes || 0, startDate: u.startDate || '', birthday: u.birthday || '',
    avatarUrl: u.avatarUrl || '', memo: u.memo || '',
    ...Object.fromEntries(types.flatMap((t) => [
      [`total:${t.id}`, db.balances[uid]?.[t.id]?.total ?? t.defaultDays ?? 0],
      [`carried:${t.id}`, db.balances[uid]?.[t.id]?.carried ?? 0],
    ])),
  }
  const value = { ...saved, ...draft }
  const set = (key, next) => {
    setStatus(''); setErrors((prev) => ({ ...prev, [key]: undefined, save: undefined, ...(isLeave(key) && { [key.replace(/^\w+:/, 'leave:')]: undefined }) }))
    setDraft(({ [key]: _, ...rest }) => (same(next, saved[key]) ? rest : { ...rest, [key]: next }))
  }
  // Keeps the saved order, so switching something off and on again isn't a change.
  const toggle = (key, item) => {
    const next = value[key].includes(item) ? value[key].filter((x) => x !== item) : [...value[key], item]
    const place = (x) => (saved[key].indexOf(x) + 1 || 99)
    set(key, next.sort((a, b) => place(a) - place(b)))
  }
  const field = (key) => ({ value: value[key], onChange: (e) => set(key, e.target.value) })
  const daysBox = (key, label) => (
    <input type="number" min={0} step={0.5} inputMode="decimal" aria-label={label} aria-invalid={!!errors[key]} value={value[key]}
      onChange={(e) => set(key, e.target.value === '' ? '' : Number(e.target.value))} />
  )
  const pills = (options, isOn, onPick) => (
    <div className="pill-row">{options.map(([id, label]) => <button key={id} type="button" className={`pill${isOn(id) ? ' active' : ''}`} aria-pressed={isOn(id)} onClick={() => onPick(id)}>{label}</button>)}</div>
  )

  const save = async () => {
    const wrong = {}
    if (!value.name.trim()) wrong.name = 'Enter a name.'
    for (const key of Object.keys(draft).filter(isLeave)) {
      if (draft[key] === '' || !(Number(draft[key]) >= 0)) {
        const type = key.slice(key.indexOf(':') + 1)
        wrong[key] = wrong[`leave:${type}`] = 'Enter a number, like 9.5'
        if (!MAIN_LEAVE.includes(type)) setAllLeave(true)
      }
    }
    setErrors(wrong)
    if (Object.keys(wrong).length) return setStatus('')
    setStatus('saving')
    const sent = { ...draft }
    // Takes what was saved out of the draft, unless it was changed again meanwhile.
    const settle = (keys) => setDraft((prev) => Object.fromEntries(Object.entries(prev).filter(([k, v]) => !(keys.includes(k) && same(v, sent[k])))))
    try {
      const details = Object.keys(sent).filter((k) => !isLeave(k))
      if (details.length) {
        const patch = Object.fromEntries(details.map((k) => [k, sent[k]]))
        for (const k of ['reportsTo', 'startDate', 'birthday', 'avatarUrl']) if (k in patch) patch[k] = patch[k] || null
        if ('breakAllowanceMinutes' in patch) patch.breakAllowanceMinutes = Number(patch.breakAllowanceMinutes) || 0
        await saveStaff(uid, patch)
        settle(details)
      }
      for (const key of Object.keys(sent).filter(isLeave)) {
        const [column, ...type] = key.split(':')
        await setBalance(uid, type.join(':'), column, Number(sent[key]))
        settle([key])
      }
      setStatus('saved')
    } catch (err) {
      setStatus(''); setErrors({ save: `Not saved: ${err instanceof TypeError ? 'no internet connection' : err.message.replace(/\.$/, '')}. Your changes are still here, so you can try again.` })
    }
  }

  const choosePhoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > MAX_PHOTO) return setErrors({ photo: 'Choose a photo under 5 MB.' })
    try { set('avatarUrl', await compressImage(file, 320, 0.85)) } catch { setErrors({ photo: 'That photo could not be opened. Try another one.' }) }
  }
  const givePin = async () => {
    if (!u.mustSetPw && !confirm(`Give ${u.name} a one-time PIN? Their old password stops working and they are signed out.`)) return
    setSignIn({})
    try { setPin(await newSetupPin(uid)) } catch (err) { setSignIn({ error: err.message }) }
  }
  const savePassword = async () => {
    if (password.next.length < 6) return setSignIn({ error: 'Use at least 6 characters.' })
    if (password.next !== password.confirm) return setSignIn({ error: 'The two passwords are different.' })
    try { await resetPassword(uid, password.next); setPassword(null); setSignIn({ done: 'Password changed.' }) } catch (err) { setSignIn({ error: err.message || 'Not changed. Please try again.' }) }
  }
  const remove = () => confirm(`Delete ${u.name}? This cannot be undone.`) && deleteUser(uid).then(onDeleted).catch((err) => setSignIn({ error: err.message }))

  const leaves = (db.leaves[uid] || []).slice(0, 15)
  const breakages = (db.breakages?.[uid] || []).slice(0, 15)
  const shownTypes = allLeave ? types : types.filter((t) => MAIN_LEAVE.includes(t.id))

  return (
    <>
      <button type="button" className="link-btn back-link" onClick={onBack}>‹ Team</button>
      <div className={`person-head${dirty ? ' unsaved' : ''}`}>
        {value.avatarUrl ? <img src={value.avatarUrl} alt="" className="avatar-lg" /> : <div className="avatar-lg-initials">{u.initials}</div>}
        <div className="grow"><h1>{u.name}</h1><small>{uid} · {helpers.cap(u.role)}</small></div>
        <span role="status" className={status === 'saved' && !dirty ? 'c-ok' : 'c-late'}>{status === 'saved' && !dirty ? '✓ Saved' : dirty && status !== 'saving' ? 'Not saved yet' : ''}</span>
        <button className="primary-btn" onClick={save} disabled={!dirty || status === 'saving'}>{status === 'saving' ? 'Saving…' : 'Save changes'}</button>
      </div>
      {errors.save && <div className="error-box" role="alert">{errors.save}</div>}
      {u.uniformQuantity > 0 && <div className="warn-box">{u.uniformQuantity} uniform piece{u.uniformQuantity > 1 ? 's' : ''} taken. Uniforms must be returned by the final shift, or a replacement fee is deducted from the final pay.</div>}

      <div className="person-grid">
        <div>
          <div className="panel">
            <h2 className="card-title">Work</h2>
            <label className="field"><span>Name</span><input {...field('name')} />{errors.name && <em className="field-error">{errors.name}</em>}</label>
            <div className="field"><span>Role</span>{pills([['staff', 'Staff'], ['team_lead', 'Team lead']], (id) => value.role === id, (id) => set('role', id))}</div>
            <div className="field"><span>Crew</span>{pills(CREWS.filter((c) => c.id).map((c) => [c.id, c.label.replace(' crew', '')]), (id) => value.crew === id, (id) => set('crew', id))}</div>
            <div className="field"><span>Branch</span>{pills(db.branches.map((b) => [b.id, b.name]), (id) => value.branchIds.includes(id), (id) => toggle('branchIds', id))}</div>
            <div className="field"><span>Work days</span>{pills(DAYS, (id) => value.workDays.includes(id), (id) => toggle('workDays', id))}</div>
          </div>
          <div className="panel">
            <h2 className="card-title">Sign-in</h2>
            <p className="muted-copy">{!u.mustSetPw ? 'Has a password.' : u.hasPin ? 'Has not used their one-time PIN yet.' : 'Has no password. Give them a one-time PIN so they can sign in.'}</p>
            <div className="pill-row">
              <button type="button" className="outline-btn" onClick={givePin}>Give a one-time PIN</button>
              <button type="button" className="outline-btn" onClick={() => { setPassword(password ? null : { next: '', confirm: '' }); setSignIn({}) }}>{password ? 'Cancel' : 'Set a password for them'}</button>
            </div>
            {password && (
              <div className="password-form">
                <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={password.next} onChange={(e) => setPassword({ ...password, next: e.target.value })} /></label>
                <label className="field"><span>Same password again</span><input type="password" autoComplete="new-password" value={password.confirm} onChange={(e) => setPassword({ ...password, confirm: e.target.value })} /></label>
                <button type="button" className="primary-btn" onClick={savePassword}>Change password</button>
              </div>
            )}
            {signIn.error && <div className="error-box" role="alert">{signIn.error}</div>}
            {signIn.done && <div className="success-box">{signIn.done}</div>}
            {pin && <PinModal name={u.name} username={uid} pin={pin} onClose={() => setPin('')} />}
          </div>
        </div>

        <div>
          <div className="panel">
            <h2 className="card-title">Leave</h2>
            <table className="leave-table">
              <thead><tr><th>Type</th><th className="num">From last year</th><th className="num">This year</th><th className="num">Taken</th><th className="num">Left</th></tr></thead>
              <tbody>
                {shownTypes.map((t) => {
                  const total = value[`total:${t.id}`], carried = value[`carried:${t.id}`], used = db.balances[uid]?.[t.id]?.used || 0
                  const left = total === '' || carried === '' ? '—' : daysLeft({ total, carried, used })
                  return (
                    <tr key={t.id}>
                      <td>{t.label || t.name}{errors[`leave:${t.id}`] && <em className="field-error">{errors[`leave:${t.id}`]}</em>}</td>
                      <td className="num">{CARRIES.includes(t.id) && daysBox(`carried:${t.id}`, `${t.name} from last year`)}</td>
                      <td className="num">{daysBox(`total:${t.id}`, `${t.name} this year`)}</td>
                      <td className="num">{used}</td>
                      <td className={`num${left < 0 ? ' c-bad' : ''}`}><strong>{left}</strong></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {types.length > MAIN_LEAVE.length && <button type="button" className="link-btn" onClick={() => setAllLeave(!allLeave)}>{allLeave ? 'Show fewer' : `Show ${types.length - shownTypes.length} more leave types`}</button>}
            <p className="hint">Left = from last year + this year − taken. Taken is approved leave in {todayStr().slice(0, 4)}.</p>
          </div>
          <More title="Hours and break">
            <div className="two-col-form">
              <label className="field"><span>Usual start</span><input type="time" {...field('expectedStart')} /></label>
              <label className="field"><span>Usual end</span><input type="time" {...field('expectedEnd')} /></label>
            </div>
            <label className="field"><span>Break allowance (minutes, 0 = no limit)</span><input type="number" min={0} step={5} value={value.breakAllowanceMinutes} onChange={(e) => set('breakAllowanceMinutes', e.target.value === '' ? '' : Number(e.target.value))} /></label>
          </More>
          <More title="Personal details">
            <div className="pill-row">
              <button type="button" className="outline-btn" onClick={() => photo.current.click()}>{value.avatarUrl ? 'Change photo' : 'Add a photo'}</button>
              {value.avatarUrl && <button type="button" className="outline-btn danger" onClick={() => set('avatarUrl', '')}>Remove photo</button>}
              <input ref={photo} type="file" accept="image/*" hidden onChange={choosePhoto} />
            </div>
            {errors.photo && <em className="field-error">{errors.photo}</em>}
            <label className="field"><span>Birthday</span><input type="date" {...field('birthday')} /></label>
            <label className="field"><span>Employment start date</span><input type="date" {...field('startDate')} /></label>
            <label className="field"><span>Reports to</span>
              <select {...field('reportsTo')}>
                <option value="">— None —</option>
                {Object.entries(db.users).filter(([id, x]) => id !== uid && (x.role !== 'staff' || id === saved.reportsTo)).map(([id, x]) => <option key={id} value={id}>{x.name}</option>)}
              </select>
            </label>
          </More>
          <More title={`Notes${u.memo ? '' : ' (none)'}`}>
            <textarea className="memo-textarea" aria-label="Notes" placeholder="Notes about this staff member…" {...field('memo')} />
          </More>
        </div>
      </div>

      <More title="Clock-ins and corrections"><Corrections db={db} uid={uid} helpers={helpers} correctClockIn={correctClockIn} removeClockIn={removeClockIn} /></More>
      <More title={`Leave history (${leaves.length})`}>
        {!leaves.length && <p className="muted-copy">No leave records.</p>}
        {leaves.map((l) => (
          <div key={l.id} className="list-row">
            <div className="grow"><strong>{l.type}, {l.days} day{l.days === 1 ? '' : 's'}</strong><small>{helpers.fmtDate(l.start)}{l.end !== l.start && ` – ${helpers.fmtDate(l.end)}`} · {l.reason}</small></div>
            <Badge tone={l.status === 'approved' ? 'success' : l.status === 'rejected' ? 'danger' : 'info'}>{helpers.cap(l.status)}</Badge>
          </div>
        ))}
      </More>
      <More title={`Breakages (${breakages.length})`}>
        {!breakages.length && <p className="muted-copy">No breakage records.</p>}
        {breakages.map((b) => (
          <div key={b.id} className="list-row">
            <div className="grow"><strong>{b.reason}</strong><small>{helpers.fmtDate(b.date)}{b.time && ` · ${b.time}`}</small></div>
            {b.attachmentUrl && <a href={b.attachmentUrl} target="_blank" rel="noopener noreferrer" className="link-btn">View photo</a>}
          </div>
        ))}
      </More>
      <button type="button" className="outline-btn danger" onClick={remove}>Delete staff member</button>
    </>
  )
}
