// Joining the portal: what the workspace asks the people who join — its member fields, a
// motivation —, the request that waits for an administrator, the answer once given.
import React, { useEffect, useState } from 'react';
import { Link, useQuery, useRouter } from '../../shared/router.jsx';
import { Callout, Field, Loading, TextArea, errorMessage } from '../../shared/ui.jsx';
import { MetadataForm, MetadataView } from '../../shared/metadata.jsx';
import { api, usePortal } from '../context.jsx';
import { pickLang, useI18n } from '../i18n.jsx';

export const safeNext = (next, fallback = '/apps') => (next && next.startsWith('/') && !next.startsWith('//') ? next : fallback);

// what the portal asks, read once: for the sign-up page too, before any account
export function useJoinForm() {
  const [form, setForm] = useState(null);
  const load = () =>
    api
      .get('/join')
      .then(setForm)
      .catch(() => setForm({ fields: [], motivation: { enabled: false }, approval: false, state: null }));
  useEffect(() => {
    load();
  }, []);
  return { form, reload: load };
}

// the questions of the workspace and the motivation, filled by the person who joins
export function JoinQuestions({ form, answers, setAnswers, motivation, setMotivation }) {
  const { t, lang } = useI18n();
  const { portal } = usePortal();
  if (!form) return null;
  const prompt = pickLang(form.motivation?.prompt, lang, portal?.defaultLanguage) || t('join.motivation.default');
  return (
    <>
      {form.fields.length > 0 && <MetadataForm fields={form.fields} values={answers} onChange={setAnswers} lang={lang} />}
      {form.motivation?.enabled && (
        <Field label={`${prompt}${form.motivation.required ? ' *' : ''}`}>
          <TextArea value={motivation} onChange={setMotivation} rows={4} maxLength={4000} aria-label={prompt} />
        </Field>
      )}
    </>
  );
}

// the required questions answered
export const answered = (form, answers, motivation) =>
  !!form && form.fields.every((f) => !f.required || (answers[f.key] !== undefined && answers[f.key] !== '')) && (!form.motivation?.required || !!String(motivation || '').trim());

const day = (d, lang) => (d ? new Date(d).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

export function Join() {
  const { t, lang } = useI18n();
  const { person, user, portal, design, reload } = usePortal();
  const { navigate } = useRouter();
  const [params] = useQuery();
  const next = params.get('next');
  const { form, reload: reloadForm } = useJoinForm();
  const [answers, setAnswers] = useState(null);
  const [motivation, setMotivation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (user) navigate(safeNext(next), { replace: true });
  }, [user]);
  const state = form?.state;
  // asking again: the earlier answers to start from
  const earlier = state?.request || {};
  const values = answers ?? earlier.answers ?? {};
  const text = motivation ?? earlier.motivation ?? '';
  const title = t('join.title', { portal: pickLang(design?.texts?.title, lang, portal?.defaultLanguage) });

  if (!person)
    return (
      <div className="pt-container pt-auth">
        <div className="card pt-auth-card">
          <div className="card-body col gap-16">
            <h1>{title}</h1>
            <p className="muted">{t('join.signin')}</p>
            <div className="row gap-6">
              <Link to={`/signin${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="btn primary">
                {t('nav.signin')}
              </Link>
              {portal?.selfSignup && (
                <Link to={`/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`} className="btn">
                  {t('nav.signup')}
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  if (!form || user) return <Loading />;

  const retryAt = state?.status === 'rejected' && !state.blocked && state.retry_at ? new Date(state.retry_at) : null;
  const canAsk = !state || state.status === 'none' || (state.status === 'rejected' && !state.blocked && (!retryAt || retryAt <= new Date()));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/join', { answers: values, motivation: text });
      await reload();
      if (r.status === 'member') navigate(safeNext(next));
      else {
        setAnswers(null);
        setMotivation(null);
        reloadForm();
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-container pt-auth">
      <div className="card pt-auth-card">
        <div className="card-body col gap-16">
          <div>
            <h1>{title}</h1>
            {canAsk && <p className="muted mt-8">{form.approval ? t('join.subtitle.approval') : t('join.subtitle')}</p>}
          </div>
          {state?.status === 'pending' && (
            <>
              <Callout kind="info" title={t('join.pending.title')}>
                {t('join.pending.text', { date: day(state.request?.created_at, lang) })}
              </Callout>
              <Answers form={form} request={state.request} />
              <Link to="/apis" className="btn">
                {t('home.browse')}
              </Link>
            </>
          )}
          {state?.status === 'rejected' && (
            <Callout kind={state.blocked ? 'negative' : 'warning'} title={t('join.rejected.title')}>
              {state.message && <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 6px' }}>{state.message}</p>}
              {state.blocked ? t('join.rejected.blocked') : canAsk ? t('join.rejected.again') : t('join.rejected.retry', { date: day(retryAt, lang) })}
            </Callout>
          )}
          {canAsk && (
            <form className="col gap-16" onSubmit={submit}>
              <JoinQuestions form={form} answers={values} setAnswers={setAnswers} motivation={text} setMotivation={setMotivation} />
              {error && <Callout kind="negative">{errorMessage(error)}</Callout>}
              <button className="btn primary" type="submit" disabled={busy || !answered(form, values, text)}>
                {busy ? <span className="spinner" /> : form.approval ? t('join.submit.ask') : t('join.submit')}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

// what was asked, as the reviewer reads it
function Answers({ form, request }) {
  const { t, lang } = useI18n();
  if (!request || (!Object.keys(request.answers || {}).length && !request.motivation)) return null;
  return (
    <div className="col gap-6">
      <div className="label">{t('join.answers')}</div>
      <MetadataView fields={form.fields} values={request.answers} lang={lang} />
      {request.motivation && <p className="muted" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{request.motivation}</p>}
    </div>
  );
}

// a person signed in who is not a member, told where they stand on every page
export function JoinBanner() {
  const { t } = useI18n();
  const { person, user, joining } = usePortal();
  const { path } = useRouter();
  if (!person || user || path === '/join') return null;
  const status = joining?.status || 'none';
  return (
    <div className={`pt-join-banner ${status}`} role="status">
      <div className="pt-container row gap-8">
        <span className="grow">{t(`join.banner.${status === 'pending' ? 'pending' : status === 'rejected' ? 'rejected' : 'none'}`)}</span>
        <Link to={`/join?next=${encodeURIComponent(path)}`} className="btn sm">
          {status === 'none' ? t('join.banner.action') : t('join.banner.see')}
        </Link>
      </div>
    </div>
  );
}
