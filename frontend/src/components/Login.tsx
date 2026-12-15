import { type FormEvent, useState } from 'react';
import { login } from '../lib/client';
import { Spinner } from './common';

export function Login() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true);
    setError('');
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={submit} noValidate>
        <img className="login-logo" src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={64} height={64} />
        <h1>Matrix Messenger</h1>
        <p className="muted">Melde dich mit deinem Benutzerkonto an.</p>
        {import.meta.env.MODE === 'demo' && (
          <p className="login-demo-hint">Demo: Beliebigen Benutzernamen und ein beliebiges Passwort eingeben – angemeldet wird „Max Mustermann“.</p>
        )}
        <label className="field">
          <span>Benutzername</span>
          <input
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="z. B. max.mustermann"
          />
        </label>
        <label className="field">
          <span>Passwort</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary btn-block" disabled={busy || !username.trim() || !password}>
          {busy ? <Spinner size={16} /> : 'Anmelden'}
        </button>
        <p className="login-hint">Firmenkonten (Active Directory) und lokale Konten werden unterstützt.</p>
      </form>
    </main>
  );
}
