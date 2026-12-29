import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useLogin } from '../api/hooks';
import { Logo } from '../components/Layout';
import { ErrorNote } from '../components/ui';

export function Login() {
  const [email, setEmail] = useState('demo@driftline.dev');
  const [password, setPassword] = useState('driftline-demo');
  const login = useLogin();
  const navigate = useNavigate();
  return (
    <div className="login-page">
      <div className="login-panel">
        <Logo />
        <h1>Sign in</h1>
        <p className="muted">Real-time product analytics on Redis Streams and TimescaleDB.</p>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            login.mutate(
              { email, password },
              { onSuccess: (me) => navigate(me.projects[0] ? `/p/${me.projects[0].id}/overview` : '/', { replace: true }) },
            );
          }}
        >
          <label className="field">
            <span className="field-label">Email</span>
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <ErrorNote error={login.error} />
          <button type="submit" className="btn btn-primary btn-block" disabled={login.isPending}>
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <p className="login-hint">
          Demo account prefilled: <span className="mono">demo@driftline.dev</span> / <span className="mono">driftline-demo</span>
        </p>
      </div>
      <div className="login-art" aria-hidden="true">
        <svg viewBox="0 0 400 240" preserveAspectRatio="none">
          <path d="M0 180 C40 170 60 120 100 130 S160 190 200 150 S260 60 300 90 S360 140 400 70" fill="none" stroke="var(--series-1)" strokeWidth="2.5" />
          <path d="M0 180 C40 170 60 120 100 130 S160 190 200 150 S260 60 300 90 S360 140 400 70 V240 H0 Z" fill="var(--series-1)" opacity="0.1" />
        </svg>
      </div>
    </div>
  );
}
