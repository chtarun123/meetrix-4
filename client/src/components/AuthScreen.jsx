import { useState } from 'react';
import { AudioLines, LoaderCircle, Lock, ShieldCheck, Users } from 'lucide-react';
import { login, register } from '../lib/api';

export default function AuthScreen({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = mode === 'register'
        ? await register({ name, email, password, title })
        : await login({ email, password });
      onAuthenticated(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="auth-shell">
    <div className="auth-card">
      <div className="brand auth-brand">
        <div className="brand-icon"><AudioLines size={22}/></div>
        <div><b>Meetrix</b><small>MEETING INTELLIGENCE</small></div>
      </div>
      <h1>{mode === 'login' ? 'Sign in to your workspace' : 'Create your Meetrix account'}</h1>
      <p className="auth-sub">Every user gets a private meeting database, plus shared meeting groups with team roles and persistent cross-meeting context.</p>

      <div className="mode-tabs auth-tabs">
        <button type="button" className={mode === 'login' ? 'selected' : ''} onClick={() => { setMode('login'); setError(''); }}>Sign in</button>
        <button type="button" className={mode === 'register' ? 'selected' : ''} onClick={() => { setMode('register'); setError(''); }}>Create account</button>
      </div>

      <form onSubmit={handleSubmit} className="auth-form">
        {mode === 'register' && <>
          <label className="field-label">FULL NAME</label>
          <input className="text-input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Ananya Sharma" required/>
          <label className="field-label">ROLE / TITLE <span>OPTIONAL</span></label>
          <input className="text-input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Engineering Manager"/>
        </>}
        <label className="field-label">EMAIL</label>
        <input className="text-input" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@company.com" required/>
        <label className="field-label">PASSWORD</label>
        <input className="text-input" type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder={mode === 'register' ? 'At least 6 characters' : 'Your password'} minLength={mode === 'register' ? 6 : 1} required/>

        {error && <div className="alert">{error}</div>}
        <button type="submit" className="primary-button auth-submit" disabled={busy}>
          {busy ? <><LoaderCircle className="spin" size={16}/> Please wait...</> : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
      </form>

      <div className="auth-points">
        <span><Lock size={13}/> Private personal database</span>
        <span><Users size={13}/> Shared team groups</span>
        <span><ShieldCheck size={13}/> Role-based permissions</span>
      </div>
    </div>
  </div>;
}
