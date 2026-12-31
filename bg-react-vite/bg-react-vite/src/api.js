const TOKEN_KEY = 'bg-jwt'

export const getToken   = ()  => localStorage.getItem(TOKEN_KEY)
export const setToken   = (t) => localStorage.setItem(TOKEN_KEY, t)
export const clearToken = ()  => localStorage.removeItem(TOKEN_KEY)

// Counts changes sent to the server, so a background refresh can tell its data is already out of date.
let writes = 0
let pending = 0
export const writeCount = () => writes
export const writePending = () => pending > 0

async function req(method, path, body) {
  if (method === 'GET') return send(method, path, body)
  writes++
  pending++
  try { return await send(method, path, body) } finally { pending-- }
}

async function send(method, path, body) {
  const token = getToken()
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  // A 401 without a token is just a wrong password on the sign-in page.
  if (res.status === 401 && token) {
    if (getToken() === token) clearToken()
    window.location.reload()
    return
  }

  // Skip if the user signed out or switched account while this was loading.
  const renewed = res.headers.get('X-Renewed-Token')
  if (renewed && getToken() === token) setToken(renewed)

  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

export const api = {
  // Auth
  login:          (username, password)              => req('POST', '/auth/login',            { username, password }),
  setupPassword:  (userId, password, pin)          => req('POST', '/auth/setup-password',   { userId, password, pin }),
  changePassword: (currentPassword, newPassword)   => req('POST', '/auth/change-password',  { currentPassword, newPassword }),
  me:             ()                               => req('GET',  '/auth/me'),

  // App data (single call returns everything)
  getAppData:        () => req('GET', '/app-data'),
  getActiveSessions: () => req('GET', '/app-data/active-sessions'),

  // Users
  createUser:    (data)                        => req('POST',   '/users',                  data),
  updateUser:    (id, data)                    => req('PUT',    `/users/${id}`,            data),
  deleteUser:    (id)                          => req('DELETE', `/users/${id}`),
  resetPassword: (id, newPassword)             => req('POST',   `/users/${id}/reset-password`, { newPassword }),
  newSetupPin:   (id)                          => req('POST',   `/users/${id}/setup-pin`),
  setBalance:    (uid, leaveType, field, value) => req('PUT',   `/users/${uid}/balance`,   { leaveType, field, value }),

  // Branches
  createBranch: (data) => req('POST',   '/branches',       data),
  updateBranch: (id, data) => req('PUT',    `/branches/${id}`, data),
  deleteBranch: (id)  => req('DELETE', `/branches/${id}`),

  // Attendance
  clockIn:      (branchId, place) => req('POST', '/attendance/clock-in',    { branchId, ...place }),
  breakStart:   ()                => req('POST', '/attendance/break-start'),
  breakEnd:     ()                => req('POST', '/attendance/break-end'),
  correctClockIn: (uid, date, data)   => req('PUT',    `/attendance/${uid}/${date}`, data),
  removeClockIn:  (uid, date, reason) => req('DELETE', `/attendance/${uid}/${date}`, { reason }),
  addHolidayDay:  (uid, date)         => req('POST',   `/attendance/${uid}/${date}/holiday`),
  setRoleOfDay: (role)            => req('POST', '/attendance/role-of-day', { role }),

  // Leaves
  submitLeave: (data) => req('POST',   '/leaves',            data),
  revokeLeave: (id)   => req('DELETE', `/leaves/${id}`),
  actLeave:    (id, status) => req('PUT', `/leaves/${id}/status`, { status }),

  // Shift templates
  createTemplate: (data)       => req('POST',   '/templates',       data),
  updateTemplate: (id, data)   => req('PUT',    `/templates/${id}`, data),
  deleteTemplate: (id)         => req('DELETE', `/templates/${id}`),

  // Schedules
  assignShift: (data) => req('POST',   '/schedules',       data),
  deleteShift: (id)   => req('DELETE', `/schedules/${id}`),
  saveUsualWeek: (uid, days, replace) => req('PUT', `/roster/usual/${uid}`, { days, replace }),

  // Shift swaps
  swapOptions: (shiftId)              => req('GET',  `/swaps/options/${shiftId}`),
  askSwap:     (shiftId, withShiftId) => req('POST', '/swaps', { shiftId, withShiftId }),
  answerSwap:  (id, answer)           => req('POST', `/swaps/${id}/${answer}`),
  swapsSeen:   ()                     => req('POST', '/swaps/seen'),

  // Calendar events
  createEvent: (data) => req('POST',   '/calendar',       data),
  deleteEvent: (id)   => req('DELETE', `/calendar/${id}`),

  // Leave types (admin CRUD)
  createLeaveType: (data)     => req('POST',   '/leave-types',      data),
  updateLeaveType: (id, data) => req('PUT',    `/leave-types/${id}`, data),
  deleteLeaveType: (id)       => req('DELETE', `/leave-types/${id}`),

  // Breakages
  submitBreakage: (data) => req('POST', '/breakages', data),
}
