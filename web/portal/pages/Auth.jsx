import React, { useState } from 'react';
import { Link, useQuery, useRouter } from '../../shared/router.jsx';
import { Callout, Field, Input, errorMessage } from '../../shared/ui.jsx';
import { api, runtime, usePortal } from '../context.jsx';
import { pickLang, useT } from '../i18n.jsx';
import { JoinQuestions, answered, safeNext, useJoinForm } from './Join.jsx';

// after signing in or up: a member goes on, a person who is not one goes to join the portal
const after = (r, next) => (r?.joining && r.joining.status !== 'member' ? `/join${next ? `?next=${encodeURIComponent(next)}` : ''}` : safeNext(next));

function AuthCard({ title, subtitle, children, footer }) {
  return (
    <div className="pt-container pt-auth">
      <div className="card pt-auth-card">
        <div className="card-body col gap-16">
          <div>
            <h1>{title}</h1>
            {subtitle && <p className="muted mt-8">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
      {footer && <p className="center muted small mt-16">{footer}</p>}
    </div>
  );
}

export function SignIn() {
  const t = useT();
  const { portal, design, reload } = usePortal();
  const { navigate } = useRouter();
  const [params] = useQuery();
  const next = params.get('next');
  const ssoError = params.get('error');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/auth/login', { email, password });
      await reload();
      navigate(after(r, next));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard
      title={t('auth.signin.title')}
      subtitle={t('auth.signin.subtitle', { portal: pickLang(design?.texts?.title, document.documentElement.lang, portal?.defaultLanguage) })}
      footer={
        portal?.selfSignup && portal?.localLogin !== false && (
          <>
            {t('auth.noaccount')}{' '}
            <Link to={`/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="link">
              {t('nav.signup')}
            </Link>
          </>
        )
      }
    >
      {next && <Callout kind="info">{t('auth.required')}</Callout>}
      {ssoError && <Callout kind="negative">{ssoError}</Callout>}
      {/* the workspace's own identity provider (one IdP per portal) */}
      {portal?.sso && (
        <>
          <a className="btn primary" href={`${runtime.base}/front/api/auth/oidc/login?next=${encodeURIComponent(safeNext(next))}`}>
            {t('auth.sso', { label: portal.sso.label })}
          </a>
          {portal?.localLogin !== false && <div className="center faint small">{t('auth.or')}</div>}
        </>
      )}
      {portal?.localLogin !== false && (
      <form className="col gap-16" onSubmit={submit}>
        <Field label={t('auth.email')}>
          <Input type="email" value={email} onChange={setEmail} autoComplete="email" required autoFocus aria-label={t('auth.email')} />
        </Field>
        <Field label={t('auth.password')}>
          <Input type="password" value={password} onChange={setPassword} autoComplete="current-password" required aria-label={t('auth.password')} />
        </Field>
        {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
        <button className={`btn ${portal?.sso ? '' : 'primary'}`} type="submit" disabled={busy}>
          {busy ? <span className="spinner" /> : t('auth.submit.signin')}
        </button>
      </form>
      )}
    </AuthCard>
  );
}

export function SignUp() {
  const t = useT();
  const { portal, design, reload } = usePortal();
  const { navigate } = useRouter();
  const [params] = useQuery();
  const next = params.get('next');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setForm({ ...form, [k]: v });
  // the questions of the workspace, asked with the account
  const join = useJoinForm().form;
  const [answers, setAnswers] = useState({});
  const [motivation, setMotivation] = useState('');
  if (!portal?.selfSignup)
    return (
      <AuthCard title={t('auth.signup.title')}>
        <Callout kind="info">{t('auth.signupDisabled')}</Callout>
        <Link to="/signin" className="btn">
          {t('nav.signin')}
        </Link>
      </AuthCard>
    );
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/auth/signup', { ...form, answers, motivation });
      await reload();
      navigate(after(r, next));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthCard
      title={t('auth.signup.title')}
      subtitle={t('auth.signup.subtitle', { portal: pickLang(design?.texts?.title, document.documentElement.lang, portal?.defaultLanguage) })}
      footer={
        <>
          {t('auth.hasaccount')}{' '}
          <Link to={`/signin${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="link">
            {t('nav.signin')}
          </Link>
        </>
      }
    >
      <form className="col gap-16" onSubmit={submit}>
        <Field label={t('auth.name')}>
          <Input value={form.name} onChange={set('name')} autoComplete="name" required autoFocus aria-label={t('auth.name')} />
        </Field>
        <Field label={t('auth.email')}>
          <Input type="email" value={form.email} onChange={set('email')} autoComplete="email" required aria-label={t('auth.email')} />
        </Field>
        <Field label={t('auth.password')} hint={t('auth.password.hint')}>
          <Input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={8} required aria-label={t('auth.password')} />
        </Field>
        <JoinQuestions form={join} answers={answers} setAnswers={setAnswers} motivation={motivation} setMotivation={setMotivation} />
        {join?.approval && <Callout kind="info">{t('auth.signup.approval')}</Callout>}
        {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
        <button className="btn primary" type="submit" disabled={busy || !join || !answered(join, answers, motivation)}>
          {busy ? <span className="spinner" /> : join?.approval ? t('auth.submit.ask') : t('auth.submit.signup')}
        </button>
      </form>
    </AuthCard>
  );
}
