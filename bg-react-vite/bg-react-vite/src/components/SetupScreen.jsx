import { useState } from 'react'

export default function SetupScreen({ userId, onSave, onBack }) {
  const [pin, setPin] = useState('')
  const [saving, setSaving] = useState(false)
  const [pw1, setPw1] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState('')

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (saving) return
    setError('')
    if (!/^\d{6}$/.test(pin.trim())) return setError('Enter the 6-digit PIN from your manager.')
    if (pw1.length < 6) return setError('Password must be at least 6 characters.')
    if (pw1 !== pw2) return setError('Passwords do not match.')
    setSaving(true)
    try { await onSave(userId, pw1, pin.trim()) } catch (err) { setError(err.message || 'Could not save. Please try again.'); setSaving(false) }
  }

  return (
    <div className="screen-shell center">
      <form className="auth-card" onSubmit={handleSubmit}>
        <div className="brand-stack">
          <img src="/bg-logo.png" alt="BG" className="brand-icon" />
          <div className="brand-name">Breakfast Grill</div>
        </div>
        <h2 className="setup-title">Welcome to the team!</h2>
        <p className="auth-sub">Enter the one-time PIN from your manager, then choose your own password.</p>
        <div className="info-panel">Signing in as <strong>{userId}</strong></div>
        <label className="field"><span>One-time PIN</span><input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} /></label>
        <label className="field"><span>New password</span><input type="password" value={pw1} onChange={(e) => setPw1(e.target.value)} /></label>
        <label className="field"><span>Confirm password</span><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
        {error && <div className="error-box">{error}</div>}
        <button className="primary-btn" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Set password & enter portal'}</button>
        <button className="ghost-btn" type="button" onClick={onBack}>Back to sign in</button>
      </form>
    </div>
  )
}
