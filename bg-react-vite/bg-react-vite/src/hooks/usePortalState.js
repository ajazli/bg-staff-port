import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LEAVE_TYPES, WORKDAY_OPTIONS } from '../data/mockData'
import { daysLeft, todayStr } from '../utils'
import { api, clearToken, getToken, setToken, writeCount, writePending } from '../api'

const NO_SESSION = { active: false, startedAt: null, branchId: '', branchName: '', locOk: false, onBreak: false, breakStartedAt: null, totalBreakMinutes: 0, roleOfDay: '' }

const toClockSession = (session) => (session
  ? { active: true, startedAt: session.startedAt, branchId: session.branchId, branchName: session.branchName, locOk: session.locOk, onBreak: session.onBreak || false, breakStartedAt: session.breakStartedAt || null, totalBreakMinutes: session.totalBreakMinutes || 0, roleOfDay: session.roleOfDay || '' }
  : NO_SESSION)

const STALE_MS = 5 * 60 * 1000

// Moves a page that was left open onto the newest version, but never while someone is typing.
function reloadIfOutdated(version) {
  const running = document.querySelector('script[type="module"][src*="/assets/index-"]')?.src
  if (!version || !running || running.endsWith(version)) return
  if (document.querySelector('.modal-box, .unsaved') || document.activeElement?.matches('input, textarea, select')) return
  if (sessionStorage.getItem('bg-reloaded') === version) return
  sessionStorage.setItem('bg-reloaded', version)
  window.location.reload()
}

export function usePortalState() {
  const [db,             setDb]             = useState(null)
  const [currentUserId,  setCurrentUserId]  = useState(null)
  const [clockSession,   setClockSession]   = useState(NO_SESSION)
  const [loading,        setLoading]        = useState(true)
  const [loadFailed,     setLoadFailed]     = useState(false)
  const lastLoad = useRef({ at: 0, day: '' })

  // ─── load all app data from server ────────────────────────────────────────
  const loadData = useCallback(async () => {
    try {
      const data = await api.getAppData()
      setDb(data)
      lastLoad.current = { at: Date.now(), day: todayStr() }
      return data
    } catch (err) {
      console.error('Failed to load app data:', err)
      throw err
    }
  }, [])

  // If signed in, restore the session. A failed load never signs anyone out:
  // only the server rejecting the token does (see api.js).
  const restore = useCallback(async () => {
    if (!getToken()) { setLoading(false); return }
    setLoading(true)
    setLoadFailed(false)
    try {
      const [me, data] = await Promise.all([api.me(), loadData()])
      if (!me || !data) return
      setCurrentUserId(me.id)
      setClockSession(toClockSession(data.activeSessions?.[me.id]))
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [loadData])

  useEffect(() => { restore() }, [restore])

  const currentUser = db && currentUserId ? db.users[currentUserId] : null

  // Staff can leave the app open for days, so reload when they come back to it
  // and when the date changes. Otherwise yesterday's shift and clock-in would still show.
  const autoRefresh = !!currentUser
  const isAdmin = currentUser?.role === 'admin'
  useEffect(() => {
    if (!autoRefresh) return
    let busy = false
    let stopped = false
    const refresh = async (maxAge) => {
      if (busy || writePending() || document.visibilityState !== 'visible') return
      const { at, day } = lastLoad.current
      if (day === todayStr() && Date.now() - at < maxAge) return
      busy = true
      const writesBefore = writeCount()
      try {
        const data = await api.getAppData()
        // Drop it if the user signed out or changed something (e.g. clocked in) meanwhile.
        if (!data || stopped || writeCount() !== writesBefore) return
        lastLoad.current = { at: Date.now(), day: todayStr() }
        setDb(data)
        setClockSession(toClockSession(data.activeSessions?.[currentUserId]))
        reloadIfOutdated(data.appVersion)
      } catch { /* offline: keep what is on screen and try again later */ } finally { busy = false }
    }
    const onVisible = () => refresh(STALE_MS)
    const id = setInterval(() => refresh(isAdmin ? STALE_MS : Infinity), 60_000)
    document.addEventListener('visibilitychange', onVisible)
    return () => { stopped = true; clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [autoRefresh, isAdmin, currentUserId])

  // ─── helpers (memoised, same interface as before) ──────────────────────────
  const helpers = useMemo(() => {
    if (!db) return {}
    return {
      fmtDate: (d) => {
        if (!d) return '—'
        const [y, m, day] = String(d).slice(0, 10).split('-')
        const mn = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
        return `${day} ${mn[Number(m) - 1]} ${y}`
      },
      cap: (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : ''),
      getBranch:        (id) => db.branches.find((b) => b.id === id) || null,
      getUserBranches:  (uid) => (db.users[uid]?.branchIds || []).map((id) => db.branches.find((b) => b.id === id)).filter(Boolean),
      getBalanceRemaining: (uid, col) => {
        const bal = db.balances[uid]?.[col] || { total: 0, used: 0 }
        return daysLeft(bal)
      },
      getTimingBadges: (record) => {
        const badges = []
        if (record.expectedStart) badges.push(record.isLate ? `Late (${record.lateMinutes}m)` : 'On time')
        // Only older records, from when staff clocked out, have these.
        if (record.leftEarly)   badges.push(`Left early (${record.earlyLeaveMinutes}m)`)
        if (record.didOvertime) badges.push(`Overtime (${record.overtimeMinutes}m)`)
        if (record.corrected)   badges.push('Corrected')
        return badges
      },
      getUserWorkDays: (uid) => {
        const days = db.users[uid]?.workDays
        return Array.isArray(days) && days.length ? days.map(Number) : [1,2,3,4,5]
      },
      getDirectReports: (uid) =>
        Object.entries(db.users)
          .filter(([id, u]) => u.reportsTo === uid && id !== uid)
          .map(([id, u]) => ({ id, ...u })),
      getAllSubordinates: (uid) => {
        const result = []
        const queue  = [uid]
        while (queue.length) {
          const cur = queue.shift()
          Object.entries(db.users).forEach(([id, u]) => {
            if (u.reportsTo === cur && id !== uid) { result.push(id); queue.push(id) }
          })
        }
        return result
      },
      getLeaveType: (id) => (db.leaveTypes || LEAVE_TYPES).find((t) => t.id === id) || null,
      getShiftTemplate: (id)  => (db.shiftTemplates || []).find((t) => t.id === id) || null,
      getTodayShift: (uid) => {
        const today = todayStr()
        return (db.schedules?.[uid] || []).find((s) => s.date === today) || null
      },
    }
  }, [db])

  // ─── auth ──────────────────────────────────────────────────────────────────
  const login = async (username, password) => {
    try {
      const result = await api.login(username, password)
      if (!result.ok) return { ok: false, error: 'Incorrect username or password.' }
      if (result.setupRequired) return { ok: true, setupRequired: true, userId: result.userId }
      setToken(result.token)
      const data = await loadData()
      const uid  = username.trim().toLowerCase()
      setCurrentUserId(uid)
      setClockSession(toClockSession(data?.activeSessions?.[uid]))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err.message || 'Login failed.' }
    }
  }

  const setupPassword = async (userId, password, pin) => {
    const result = await api.setupPassword(userId, password, pin)
    setToken(result.token)
    const data = await loadData()
    setCurrentUserId(userId)
    setClockSession(toClockSession(data?.activeSessions?.[userId]))
  }

  const newSetupPin = async (uid) => {
    const { pin } = await api.newSetupPin(uid)
    await loadData()
    return pin
  }

  const changePassword = async (currentPassword, newPassword) => {
    const result = await api.changePassword(currentPassword, newPassword)
    if (result?.token) setToken(result.token)
  }

  const resetPassword = async (uid, newPassword) => {
    await api.resetPassword(uid, newPassword)
  }

  const logout = () => {
    clearToken()
    setLoadFailed(false)
    setCurrentUserId(null)
    setDb(null)
    setClockSession(NO_SESSION)
  }

  // ─── clock ─────────────────────────────────────────────────────────────────
  const clockIn = async (branchId, place) => {
    const result = await api.clockIn(branchId, place)
    if (!result) return null
    setClockSession({ ...NO_SESSION, active: true, startedAt: result.startedAt, branchId: result.branchId, branchName: result.branchName, locOk: result.locOk })
    // Clocked in whatever happens next, so a failed refresh isn't an error.
    loadData().then((data) => data && setClockSession(toClockSession(data.activeSessions?.[currentUserId]))).catch(() => {})
    return result
  }

  // Changes that affect several people or balances: save, then reload everything.
  const thenReload = (save) => async (...args) => {
    const result = await save(...args)
    await loadData()
    return result
  }
  const saveUsualWeek  = thenReload(api.saveUsualWeek)
  const correctClockIn = thenReload(api.correctClockIn)
  const removeClockIn  = thenReload(api.removeClockIn)
  const addHolidayDay  = thenReload(api.addHolidayDay)
  const askSwap        = thenReload(api.askSwap)
  const answerSwap     = thenReload(api.answerSwap)
  const swapsSeen      = thenReload(api.swapsSeen)

  const breakStart = async () => {
    const result = await api.breakStart()
    setClockSession((prev) => ({ ...prev, onBreak: true, breakStartedAt: result.breakStartedAt }))
    setDb((prev) => ({
      ...prev,
      activeSessions: {
        ...prev.activeSessions,
        [currentUserId]: { ...prev.activeSessions?.[currentUserId], onBreak: true, breakStartedAt: result.breakStartedAt },
      },
    }))
  }

  const breakEnd = async () => {
    const result = await api.breakEnd()
    setClockSession((prev) => ({
      ...prev,
      onBreak: false,
      breakStartedAt: null,
      totalBreakMinutes: (prev.totalBreakMinutes || 0) + (result.breakMinutes || 0),
    }))
    setDb((prev) => ({
      ...prev,
      activeSessions: {
        ...prev.activeSessions,
        [currentUserId]: { ...prev.activeSessions?.[currentUserId], onBreak: false, breakStartedAt: null },
      },
    }))
  }

  const setRoleOfDay = async (role) => {
    await api.setRoleOfDay(role)
    setClockSession((prev) => ({ ...prev, roleOfDay: role }))
    setDb((prev) => ({
      ...prev,
      activeSessions: {
        ...prev.activeSessions,
        [currentUserId]: { ...prev.activeSessions?.[currentUserId], roleOfDay: role },
      },
    }))
  }

  // ─── leave ─────────────────────────────────────────────────────────────────
  const submitLeave = async ({ type, start, end, reason, attachmentName = '', attachmentUrl = '' }) => {
    const row = await api.submitLeave({ type, start, end, reason, attachmentName, attachmentUrl })
    const newLeave = {
      id: row.id, type, start, end,
      days: Math.round((new Date(end) - new Date(start)) / 86400000) + 1,
      reason: reason || '—', attachmentName, attachmentUrl: row.attachmentUrl || '', status: 'pending',
    }
    setDb((prev) => ({
      ...prev,
      leaves: { ...prev.leaves, [currentUserId]: [newLeave, ...(prev.leaves[currentUserId] || [])] },
    }))
  }

  const revokeLeave = async (leaveId) => {
    await api.revokeLeave(leaveId)
    setDb((prev) => ({
      ...prev,
      leaves: { ...prev.leaves, [currentUserId]: (prev.leaves[currentUserId] || []).filter((l) => l.id !== leaveId) },
    }))
  }

  const actLeave = async (uid, leaveId, status) => {
    await api.actLeave(leaveId, status)
    // Reload to get updated balances
    await loadData()
  }

  // ─── staff CRUD ────────────────────────────────────────────────────────────
  const addUser = async ({ name, username, role, crew, branchIds, reportsTo }) => {
    const created = await api.createUser({ name, username, role, crew, branchIds, reportsTo })
    await loadData()
    return created
  }

  const saveStaff = async (uid, payload) => {
    await api.updateUser(uid, payload)
    setDb((prev) => ({
      ...prev,
      users: { ...prev.users, [uid]: { ...prev.users[uid], ...payload } },
    }))
  }

  const deleteUser = async (uid) => {
    await api.deleteUser(uid)
    setDb((prev) => {
      const next = { ...prev }
      const users = { ...next.users }; delete users[uid]
      const attendance = { ...next.attendance }; delete attendance[uid]
      const leaves     = { ...next.leaves };     delete leaves[uid]
      const balances   = { ...next.balances };   delete balances[uid]
      const schedules  = { ...next.schedules };  delete schedules[uid]
      const activeSessions = { ...next.activeSessions }; delete activeSessions[uid]
      Object.keys(users).forEach((id) => { if (users[id].reportsTo === uid) users[id] = { ...users[id], reportsTo: null } })
      return { ...next, users, attendance, leaves, balances, schedules, activeSessions }
    })
  }

  const setBalance = async (uid, leaveType, field, value) => {
    await api.setBalance(uid, leaveType, field, value)
    setDb((prev) => ({
      ...prev,
      balances: {
        ...prev.balances,
        [uid]: {
          ...prev.balances[uid],
          [leaveType]: { ...prev.balances[uid]?.[leaveType], [field]: Math.max(0, Number(value) || 0) },
        },
      },
    }))
  }

  // ─── branch CRUD ───────────────────────────────────────────────────────────
  const addBranch = async (data) => {
    const row = await api.createBranch(data)
    setDb((prev) => ({ ...prev, branches: [...prev.branches, { ...row, lat: row.lat ? Number(row.lat) : null, lng: row.lng ? Number(row.lng) : null }] }))
  }

  const saveBranch = async (id, data) => {
    const row = await api.updateBranch(id, data)
    setDb((prev) => ({ ...prev, branches: prev.branches.map((b) => b.id === id ? { ...row, lat: row.lat ? Number(row.lat) : null, lng: row.lng ? Number(row.lng) : null } : b) }))
  }

  const deleteBranch = async (id) => {
    await api.deleteBranch(id)
    setDb((prev) => ({
      ...prev,
      branches: prev.branches.filter((b) => b.id !== id),
      users: Object.fromEntries(
        Object.entries(prev.users).map(([uid, u]) => [uid, { ...u, branchIds: (u.branchIds || []).filter((bid) => bid !== id) }])
      ),
    }))
  }

  // ─── shift templates ───────────────────────────────────────────────────────
  const addShiftTemplate = async (data) => {
    const row = await api.createTemplate(data)
    setDb((prev) => ({ ...prev, shiftTemplates: [...(prev.shiftTemplates || []), { id: row.id, name: row.name, startTime: row.start_time, endTime: row.end_time, color: row.color }] }))
  }

  const saveShiftTemplate = async (id, data) => {
    const row = await api.updateTemplate(id, data)
    setDb((prev) => ({
      ...prev,
      shiftTemplates: (prev.shiftTemplates || []).map((t) =>
        t.id === id ? { id: row.id, name: row.name, startTime: row.start_time, endTime: row.end_time, color: row.color } : t
      ),
    }))
  }

  const deleteShiftTemplate = async (id) => {
    await api.deleteTemplate(id)
    setDb((prev) => ({ ...prev, shiftTemplates: (prev.shiftTemplates || []).filter((t) => t.id !== id) }))
  }

  // ─── schedules ─────────────────────────────────────────────────────────────
  const assignShift = async (uid, { date, branchId, templateId, startTime, endTime, note = '', breakAllowed = true }) => {
    const row = await api.assignShift({ userId: uid, date, branchId, templateId, startTime, endTime, note, breakAllowed })
    const newShift = { id: row.id, date: row.date?.slice?.(0, 10) || date, branchId: row.branch_id || branchId, templateId: row.template_id || templateId, startTime: row.start_time || startTime, endTime: row.end_time || endTime, note: row.note || note, breakAllowed: row.break_allowed !== false }
    setDb((prev) => ({
      ...prev,
      schedules: {
        ...prev.schedules,
        [uid]: [...(prev.schedules?.[uid] || []).filter((s) => s.date !== date), newShift],
      },
    }))
  }

  const deleteShift = async (uid, shiftId) => {
    await api.deleteShift(shiftId)
    setDb((prev) => ({
      ...prev,
      schedules: { ...prev.schedules, [uid]: (prev.schedules?.[uid] || []).filter((s) => s.id !== shiftId) },
    }))
  }

  // ─── breakages ─────────────────────────────────────────────────────────────
  const submitBreakage = async ({ date, time, reason, attachmentName = '', attachmentUrl = '' }) => {
    const row = await api.submitBreakage({ date, time, reason, attachmentName, attachmentUrl })
    const entry = {
      id: row.id, userId: currentUserId, date, time, reason,
      attachmentName, attachmentUrl: row.attachmentUrl || '', createdAt: row.created_at,
    }
    setDb((prev) => ({
      ...prev,
      breakages: {
        ...prev.breakages,
        [currentUserId]: [entry, ...(prev.breakages?.[currentUserId] || [])],
      },
    }))
  }

  // ─── leave type CRUD ───────────────────────────────────────────────────────
  const addLeaveType = async (data) => {
    const row = await api.createLeaveType(data)
    // Reload all data so newly seeded balance entries for every user are reflected
    await loadData()
    return { id: row.id, name: row.name, label: row.name, color: row.color, defaultDays: row.default_days, requiresFile: row.requires_file, sortOrder: row.sort_order }
  }

  const saveLeaveType = async (id, data) => {
    const row = await api.updateLeaveType(id, data)
    const lt = { id: row.id, name: row.name, label: row.name, color: row.color, defaultDays: row.default_days, requiresFile: row.requires_file, sortOrder: row.sort_order }
    setDb((prev) => ({ ...prev, leaveTypes: (prev.leaveTypes || []).map((t) => t.id === id ? lt : t) }))
  }

  const deleteLeaveType = async (id) => {
    await api.deleteLeaveType(id)
    setDb((prev) => ({ ...prev, leaveTypes: (prev.leaveTypes || []).filter((t) => t.id !== id) }))
  }

  // ─── calendar events ───────────────────────────────────────────────────────
  const addCalendarEvent = async ({ title, date, color }) => {
    const row = await api.createEvent({ title, date, color })
    setDb((prev) => ({
      ...prev,
      calendarEvents: [...(prev.calendarEvents || []), { id: row.id, title: row.title, date: String(row.date).slice(0, 10), color: row.color, createdBy: row.created_by }],
    }))
  }

  const deleteCalendarEvent = async (id) => {
    await api.deleteEvent(id)
    setDb((prev) => ({ ...prev, calendarEvents: (prev.calendarEvents || []).filter((e) => e.id !== id) }))
  }

  const refreshActiveSessions = useCallback(async () => {
    try {
      const sessions = await api.getActiveSessions()
      setDb((prev) => prev ? { ...prev, activeSessions: sessions } : prev)
    } catch { /* ignore */ }
  }, [])

  return {
    db,
    loading,
    loadFailed,
    retryLoad: restore,
    currentUserId,
    currentUser,
    clockSession,
    helpers,
    loadData,
    leaveTypes:     db?.leaveTypes?.length ? db.leaveTypes : LEAVE_TYPES,
    workdayOptions: WORKDAY_OPTIONS,
    // auth
    login,
    setupPassword,
    changePassword,
    resetPassword,
    logout,
    // clock
    clockIn,
    breakStart,
    breakEnd,
    setRoleOfDay,
    newSetupPin,
    saveUsualWeek, correctClockIn, removeClockIn, addHolidayDay, askSwap, answerSwap, swapsSeen,
    // leave
    submitLeave,
    revokeLeave,
    actLeave,
    // staff
    addUser,
    saveStaff,
    deleteUser,
    setBalance,
    // branches
    addBranch,
    saveBranch,
    deleteBranch,
    // shift templates
    addShiftTemplate,
    saveShiftTemplate,
    deleteShiftTemplate,
    // schedules
    assignShift,
    deleteShift,
    // calendar
    addCalendarEvent,
    deleteCalendarEvent,
    refreshActiveSessions,
    // breakages
    submitBreakage,
    // leave types
    addLeaveType,
    saveLeaveType,
    deleteLeaveType,
  }
}
