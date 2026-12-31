import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { holidayName, monthName, monthSummary, shortDay } from '../../attendance'
import { CREWS } from '../../crew'
import { todayStr } from '../../utils'
import CrewRows from './CrewRows'

const WORDS = { ontime: 'On time', late: 'Late', leave: 'Leave', missed: 'Missed', due: 'Due' }
const crewOrder = (r) => CREWS.findIndex((c) => c.id === r.crew)
const crewName = (id) => CREWS.find((c) => c.id === id).label
const COLS = [['shifts', 'Shifts'], ['onTime', 'On time'], ['late', 'Late'], ['lateMinutes', 'Minutes late'], ['missed', 'Missed'], ['leaveDays', 'Leave days'], ['holidays', 'PH worked']]

// Quotes stop commas splitting a cell; the apostrophe stops a spreadsheet running a name as a formula.
const csvCell = (v) => `"${String(v ?? '').replace(/^([=+\-@])/, "'$1").replaceAll('"', '""')}"`

export default function MonthlyReport({ db, helpers, addHolidayDay }) {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const [branch, setBranch] = useState('')
  const [crew, setCrew] = useState('')
  const [error, setError] = useState('')
  const rows = useMemo(() => Object.entries(db.users).filter(([, u]) => u.role !== 'admin' && (!crew || u.crew === crew))
    .map(([uid, u]) => ({ uid, name: u.name, crew: u.crew || '', ...monthSummary(db, uid, month, branch) }))
    .filter((r) => !branch || r.shifts || r.onTime || r.late || (db.users[r.uid].branchIds || []).includes(branch))
    .sort((a, b) => crewOrder(a) - crewOrder(b) || a.name.localeCompare(b.name)), [db, month, branch, crew])
  const total = (k) => rows.reduce((n, r) => n + r[k], 0)
  const current = todayStr().slice(0, 7)
  const state = month < current ? 'complete' : month === current ? 'so far' : 'not started'
  const where = `${branch ? helpers.getBranch(branch)?.name : 'All branches'}${crew ? ` · ${crewName(crew)}` : ''}`
  const uncredited = rows.flatMap((r) => r.days.filter((d) => d.record && d.holiday && !d.record.phCreditAdded).map((d) => ({ ...d, uid: r.uid, name: r.name })))

  const downloadCsv = () => {
    const lines = [['Staff', 'Crew', ...COLS.map(([, l]) => l)], ...rows.map((r) => [r.name, crewName(r.crew), ...COLS.map(([k]) => r[k])])]
    const url = URL.createObjectURL(new Blob([`\uFEFF${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url; a.download = `monthly-report-${month}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  // The browser's print window saves as PDF, and uses the page title as the file name.
  const downloadPdf = () => {
    const title = document.title
    document.title = `BG monthly report ${month}`
    window.addEventListener('afterprint', () => { document.title = title }, { once: true })
    window.print()
  }

  const table = (
    <table>
      <thead><tr><th>Staff</th>{COLS.map(([k, l]) => <th key={k} className="num">{l}</th>)}</tr></thead>
      <tbody>
        <CrewRows staff={rows.map((r) => [r.uid, r])} columns={1 + COLS.length}>{([, r]) => (
          <tr key={r.uid}><td><strong>{r.name}</strong></td>
            {COLS.map(([k]) => <td key={k} className={`num${r[k] && k === 'late' ? ' c-late' : r[k] && k === 'missed' ? ' c-bad' : ''}`}>{r[k]}</td>)}</tr>
        )}</CrewRows>
      </tbody>
    </table>
  )

  return (
    <>
      <div className="brush-row">
        <select className="pill-select" aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value="">All branches</option>
          {db.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select className="pill-select" aria-label="Crew" value={crew} onChange={(e) => setCrew(e.target.value)}>
          <option value="">Both crews</option>
          {CREWS.filter((c) => c.id).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <input type="month" aria-label="Month" className="pill-select" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <button type="button" className="outline-btn" onClick={downloadCsv}>Download CSV</button>
        <button type="button" className="primary-btn" onClick={downloadPdf}>Save as PDF</button>
      </div>
      <p className="muted-copy">{monthName(month)} · {state}</p>
      <div className="stat-grid">
        <div className="stat-card"><div className="stat-value">{total('shifts')}</div><div>Shifts rostered</div></div>
        <div className="stat-card"><div className="stat-value c-ok">{total('onTime')}</div><div>On time</div></div>
        <div className="stat-card"><div className="stat-value c-late">{total('late')}</div><div>Late</div></div>
        <div className="stat-card"><div className="stat-value c-bad">{total('missed')}</div><div>Missed</div></div>
      </div>
      <div className="table-card report-table">{table}</div>
      {uncredited.length > 0 && (
        <div className="panel list">
          <h2 className="card-title">Worked a public holiday, no day added yet</h2>
          {uncredited.map((d) => (
            <div key={d.uid + d.date} className="list-row">
              <div className="grow"><strong>{d.name}</strong><small>{d.holiday}, {shortDay(d.date)}</small></div>
              <button className="outline-btn" onClick={() => confirm(`Add 1 PH day for ${d.name}? Check it wasn't already added by hand.`) && addHolidayDay(d.uid, d.date).catch((err) => setError(err.message))}>Add 1 day</button>
            </div>
          ))}
          {error && <div className="error-box">{error}</div>}
        </div>
      )}
      <p className="hint">The PDF adds a page per person with every clock-in. Choose "Save as PDF" in the print window. Corrected times are marked *.</p>
      {createPortal(
        <div className="print-only">
          <h1>Breakfast Grill: monthly report</h1><p>{monthName(month)} ({state}) · {where}</p>{table}
          {rows.filter((r) => r.days.some((d) => WORDS[d.status])).map((r) => (
            <section key={r.uid} className="print-page">
              <h2>{r.name}</h2><p>{monthName(month)} · {where} · {r.onTime} on time, {r.late} late, {r.missed} missed, {r.leaveDays} leave days</p>
              <table><thead><tr><th>Date</th><th>Shift</th><th>Branch</th><th>Clocked in</th><th>Result</th></tr></thead>
                <tbody>{r.days.filter((d) => WORDS[d.status]).map((d) => (
                  <tr key={d.date}><td>{shortDay(d.date)}{holidayName(d.date) ? ' (PH)' : ''}</td><td>{d.shift?.startTime ? `${d.shift.startTime}–${d.shift.endTime}` : d.shift?.note || '—'}</td>
                    <td>{d.record?.branchName || helpers.getBranch(d.shift?.branchId)?.name || '—'}</td><td>{d.record ? `${d.record.in}${d.record.corrected ? '*' : ''}` : '—'}</td>
                    <td>{WORDS[d.status]}{d.record?.lateMinutes ? ` ${d.record.lateMinutes} min` : ''}{d.leave ? ` (${d.leave.type})` : ''}</td></tr>
                ))}</tbody></table>
              <p>* time corrected by a manager</p>
            </section>
          ))}
        </div>, document.body)}
    </>
  )
}
