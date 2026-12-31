import { monthCells, monthName, shiftMonth } from '../attendance'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

// A month grid. cell(date) returns { className, sub, label, disabled } for each day.
export default function MonthCalendar({ month, onMonth, cell, onPick }) {
  return (
    <div>
      <div className="mc-head">
        <strong>{monthName(month)}</strong>
        <span>
          <button type="button" className="mc-nav" aria-label="Previous month" onClick={() => onMonth(shiftMonth(month, -1))}>‹</button>
          <button type="button" className="mc-nav" aria-label="Next month" onClick={() => onMonth(shiftMonth(month, 1))}>›</button>
        </span>
      </div>
      <div className="mc-grid">
        {DAYS.map((d) => <div key={d} className="mc-dow">{d}</div>)}
        {monthCells(month).map((date, i) => {
          if (!date) return <div key={`b${i}`} />
          const c = cell(date) || {}
          const body = <><span>{Number(date.slice(8))}</span>{c.sub && <small>{c.sub}</small>}</>
          return onPick
            ? <button key={date} type="button" className={`mc-day ${c.className || ''}`} aria-label={c.label || date} aria-pressed={!!c.pressed} onClick={() => onPick(date)}>{body}</button>
            : <div key={date} className={`mc-day ${c.className || ''}`} title={c.label}>{body}</div>
        })}
      </div>
    </div>
  )
}
