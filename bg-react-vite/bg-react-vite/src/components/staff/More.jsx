import { useState } from 'react'
import { holidayName, shortDay } from '../../attendance'
import { todayStr } from '../../utils'
import AttendanceMonth, { MonthCounts } from '../AttendanceMonth'
import Badge from '../Badge'
import Icon from '../Icon'

const ITEMS = [
  ['breakage',   'cup',      'Report a breakage', 'With photo, and your past reports'],
  ['calendar',   'calendar', 'Calendar',          'Your shifts, leave, events and birthdays'],
  ['attendance', 'chart',    'My attendance',     'Month by month'],
  ['holidays',   'document', 'PH days earned',    'See which holidays you worked'],
  ['settings',   'person',   'Profile',           'Photo, birthday, uniform and password'],
]

export default function More({ page, onPage, onLogout, children }) {
  if (page) {
    return (
      <>
        <button type="button" className="back-btn" onClick={() => onPage('')}>‹ More</button>
        {children}
      </>
    )
  }
  return (
    <>
      <h1 className="page-title">More</h1>
      <div className="panel list">
        {ITEMS.map(([id, icon, title, sub]) => (
          <button key={id} type="button" className="list-row as-btn" onClick={() => onPage(id)}>
            <Icon name={icon} /><span className="grow"><strong>{title}</strong><small>{sub}</small></span><span aria-hidden="true">›</span>
          </button>
        ))}
      </div>
      <button type="button" className="outline-btn wide" onClick={onLogout}>Sign out</button>
    </>
  )
}

export function MyAttendance({ db, uid }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  return (
    <>
      <h1 className="page-title">My attendance</h1>
      <div className="panel"><MonthCounts db={db} uid={uid} month={month} /></div>
      <div className="panel"><AttendanceMonth db={db} uid={uid} month={month} onMonth={setMonth} /></div>
    </>
  )
}

export function HolidaysEarned({ db, uid, helpers }) {
  const worked = (db.attendance[uid] || []).filter((r) => r.phCreditAdded || holidayName(r.date))
  return (
    <>
      <h1 className="page-title">PH days earned</h1>
      <div className="panel"><div className="counts"><div><b>{helpers.getBalanceRemaining(uid, 'PH Off-in-Lieu')}</b><span>Days left to use</span></div></div></div>
      <div className="panel list">
        <h2 className="card-title">Holidays you worked</h2>
        {worked.length === 0 && <p className="empty-cell">None yet. A day is added when you clock in on a public holiday.</p>}
        {worked.map((r) => (
          <div key={r.date} className="list-row">
            <div className="grow"><strong>{r.phName || holidayName(r.date)}</strong><small>{shortDay(r.date)} {r.date.slice(0, 4)}</small></div>
            {r.phCreditAdded ? <Badge tone="success">1 day added</Badge> : <Badge tone="warn">Check with manager</Badge>}
          </div>
        ))}
      </div>
    </>
  )
}
