import { useState } from 'react'
import AdminPortal from './components/AdminPortal'
import LoginScreen from './components/LoginScreen'
import SetupScreen from './components/SetupScreen'
import StaffPortal from './components/StaffPortal'
import { usePortalState } from './hooks/usePortalState'

export default function App() {
  const state = usePortalState()
  const { loading, loadFailed, retryLoad, logout, currentUserId, currentUser, login, setupPassword } = state

  const [setupUserId, setSetupUserId] = useState(null)

  if (loading) {
    return (
      <div className="screen-shell center">
        <div className="loading-wrap">
          <img src="/bg-logo.png" alt="BG" className="brand-icon" style={{ marginBottom: 16 }} />
          <div className="loading-text">Loading…</div>
        </div>
      </div>
    )
  }

  if (loadFailed && !currentUser) {
    return (
      <div className="screen-shell center">
        <div className="auth-card">
          <div className="brand-stack">
            <img src="/bg-logo.png" alt="BG" className="brand-icon" />
            <div className="brand-name">Can't connect</div>
          </div>
          <p className="auth-sub">You're still signed in. Check your internet connection and try again.</p>
          <button className="primary-btn" type="button" onClick={retryLoad}>Try again</button>
          <button className="ghost-btn" type="button" onClick={logout}>Sign out</button>
        </div>
      </div>
    )
  }

  const handleLogin = async (username, password) => {
    const result = await login(username, password)
    if (result.setupRequired) setSetupUserId(result.userId)
    return result
  }

  if (setupUserId && !currentUserId) {
    return (
      <SetupScreen
        userId={setupUserId}
        onSave={async (uid, pw, pin) => { await setupPassword(uid, pw, pin); setSetupUserId(null) }}
        onBack={() => setSetupUserId(null)}
      />
    )
  }

  if (!currentUser) return <LoginScreen onLogin={handleLogin} />

  if (currentUser.role === 'admin') return <AdminPortal state={state} />
  return <StaffPortal state={state} />
}
