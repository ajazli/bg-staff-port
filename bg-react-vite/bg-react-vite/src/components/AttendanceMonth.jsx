import { dayStatus, monthSummary } from '../attendance'
import MonthCalendar from './MonthCalendar'

const WORDS = { ontime: 'On time', late: 'Late', leave: 'Leave', missed: 'Missed', due: 'Due', upcoming: 'Rostered', off: 'Off' }

export function MonthCounts({ db, uid, month }) {
  const s = monthSummary(db, uid, month)
  return (
    <div className="counts">
      <div><b className="c-ok">{s.onTime}</b><span>On time</span></div>
      <div><b className="c-late">{s.late}</b><span>Late</span></div>
      <div><b className="c-bad">{s.missed}</b><span>Missed</span></div>
    </div>
  )
}

export default function AttendanceMonth({ db, uid, month, onMonth, selected, onPick }) {
  return (
    <>
      <MonthCalendar month={month} onMonth={onMonth} onPick={onPick}
        cell={(date) => {
          const d = dayStatus(db, uid, date)
          const sub = d.record ? `${d.record.in || ''}${d.record.corrected ? '*' : ''}`
            : d.status === 'off' || d.status === 'upcoming' ? (d.holiday ? 'PH' : '') : WORDS[d.status]
          return { className: `st-${d.status}${date === selected ? ' is-picked' : ''}`, sub, pressed: date === selected, label: `${date}: ${WORDS[d.status]}${d.record ? `, ${d.record.in}` : ''}` }
        }} />
      <p className="hint">Green is on time, amber is late, red is missed. * means the time was corrected.</p>
    </>
  )
}
