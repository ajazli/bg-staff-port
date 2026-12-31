import { useState } from 'react'
import { MonthCounts } from '../AttendanceMonth'
import Icon from '../Icon'
import { monthName, nowMinutes } from '../../attendance'
import { todayStr } from '../../utils'

export function Greeting({ name }) {
  const h = nowMinutes() / 60
  return <h1 className="page-title">Good {h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}, {name.split(' ')[0]}</h1>
}

export function HomeExtras({ db, uid, onOpenSwaps }) {
  const month = todayStr().slice(0, 7)
  const asks = (db.swaps || []).filter((s) => s.status === 'pending' && s.toUser === uid)
  return (
    <>
      {asks.length > 0 && (
        <button type="button" className="panel row-link" onClick={onOpenSwaps}>
          <Icon name="swap" />
          <span className="grow"><strong>{asks.length} swap request{asks.length > 1 ? 's' : ''}</strong>
            <small>{db.users[asks[0].fromUser]?.name} would like to swap a shift</small></span>
          <span aria-hidden="true">›</span>
        </button>
      )}
      <div className="panel">
        <h2 className="card-title">My {monthName(month).split(' ')[0]}</h2>
        <MonthCounts db={db} uid={uid} month={month} />
      </div>
    </>
  )
}

// Asks the phone where it is. The server decides whether that is close enough.
export function useClockIn(onClockIn) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [holiday, setHoliday] = useState('')

  const clockIn = async (branch) => {
    if (busy || !branch) return
    setError('')
    try {
      let place
      if (branch.lat !== null && branch.lng !== null) {
        setBusy('Checking location…')
        place = await locate()
      }
      setBusy('Clocking in…')
      const result = await onClockIn(branch.id, place)
      if (result?.holiday) setHoliday(result.holiday)
    } catch (err) {
      setError(err.message || 'Clock-in failed. Please try again.')
    } finally {
      setBusy('')
    }
  }
  return { busy, error, holiday, clockIn }
}

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser can\'t share your location, so you can\'t clock in from it.'))
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      (err) => reject(new Error(err.code === 1
        ? 'Location is turned off for this site. Allow it in your browser settings, then try again.'
        : 'We couldn\'t find your location. Step near a window or door, then try again.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    )
  })
}
