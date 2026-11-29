// Joining a portal, against a real server: by default a person who signs up is a consumer at once; a
// workspace that holds its new members for approval makes them ask — its form answered, a motivation —
// and wait, signed in with no right, until an administrator accepts them or not. A refused person asks
// again after the delay of the workspace, never while a request waits, or never at all; the people of
// the identity provider may come in as before. Only the administrators turn it on and review.
//
// Needs the docker stack (mise run up): an API is deployed, and the development identity provider
// (oidc.oto.tools:8090) signs people in.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'joining-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `joining-${RUN}`;
const OTHER = `joining-b-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const IDP = 'http://oidc.oto.tools:8090/default';
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@joining.test`;
const ids = {};
const tokens = { root: 'joining-test-token' };
const cookies = {};
let server;

async function as(who, method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(who, method, path, body) {
  const r = await as(who, method, path, body);
  if (r.status >= 300) throw new Error(`${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ws = (p = '') => `/workspaces/${WS}${p}`;
async function portal(who, method, path, body, slug = WS) {
  const res = await fetch(`${ROOT}/${slug}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function signup(who, extra = {}) {
  const r = await portal(who, 'POST', '/auth/signup', { email: email(who), name: who, password: PASSWORD, ...extra });
  if (r.cookie) cookies[who] = r.cookie;
  return r;
}
async function login(who, slug = WS) {
  const r = await portal(who, 'POST', '/auth/login', { email: email(who), password: PASSWORD }, slug);
  if (r.cookie) cookies[who] = r.cookie;
  return r;
}
async function tokenOf(who) {
  const res = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email(who), password: PASSWORD }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const t = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'joining test' }) });
  return (await t.json()).token;
}
const userId = async (who) => (await db`select id from users where email = ${email(who)}`)[0]?.id;
const setJoining = (joining, who = 'ada') => as(who, 'PUT', ws(), { portal: { joining } });
const requests = (who) => db`select * from membership_requests where workspace_id = ${ids.ws} and user_id = ${ids[who]} order by created_at`;
const noted = (kind, user) => db`select * from notifications where workspace_id = ${ids.ws} and kind = ${kind} and user_id = ${user}`;

// a sign-in through the development identity provider, as the browser would go: the portal sends to
// the provider, its form signs in as anyone, the provider sends back to the portal
async function viaIdp(who) {
  const start = await fetch(`${ROOT}/${WS}/front/api/auth/oidc/login?next=/apis`, { redirect: 'manual' });
  const authorize = start.headers.get('location');
  expect(authorize).toStartWith(IDP);
  const form = new URLSearchParams({ username: email(who), claims: JSON.stringify({ email: email(who), name: who }) });
  const signed = await fetch(authorize, { method: 'POST', body: form, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const back = signed.headers.get('location');
  expect(back).toContain('/front/api/auth/oidc/callback');
  const done = await fetch(back.replace(/^https?:\/\/[^/]+/, ROOT), { redirect: 'manual' });
  cookies[who] = done.headers.get('set-cookie')?.split(';')[0];
  return done.headers.get('location');
}

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('root', 'POST', '/workspaces', { name: `Joining ${RUN}`, slug: WS })).id;
  for (const [who, role] of [['ada', 'admin'], ['bob', 'producer']]) {
    await ok('root', 'POST', ws('/members'), { email: email(who), name: who, password: PASSWORD, role });
    ids[who] = await userId(who);
    tokens[who] = await tokenOf(who);
  }
  // an api for the people signed in, deployed: the ones who wait do not see it
  const api = await ok('root', 'POST', ws('/apis'), { name: 'Inner', version: '1.0.0', domain: `joining-${RUN}.oto.tools`, visibility: 'authenticated' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  await ok('root', 'PUT', ws(`/apis/${api.id}/draft`), { draft });
  await ok('root', 'POST', ws(`/apis/${api.id}/publish`), { comment: 'joining', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  // the portal of another workspace, its member signed in there
  await ok('root', 'POST', '/workspaces', { name: `Joining B ${RUN}`, slug: OTHER });
});

afterAll(async () => {
  try {
    await as('root', 'DELETE', ws(`/apis/${ids.api}`));
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await as('root', 'DELETE', ws());
    await as('root', 'DELETE', `/workspaces/${OTHER}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@joining.test`}`) await as('root', 'DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('by default', () => {
  test('a person who signs up is a consumer at once, as before', async () => {
    const r = await signup('carl');
    expect(r.status).toBe(200);
    expect(r.body.joining).toEqual({ status: 'member' });
    ids.carl = await userId('carl');
    expect((await portal('carl', 'GET', '/portal')).body.user.role).toBe('consumer');
    expect((await portal('carl', 'POST', '/applications', { name: 'Carl app' })).status).toBe(200);
    const [joined] = await db`select * from audit_events where workspace_id = ${ids.ws} and action = 'membership.join' and entity_id = ${ids.carl}`;
    expect(joined).toBeTruthy();
  });

  test('a member of another portal is known here, and has no right', async () => {
    await ok('root', 'POST', `/workspaces/${OTHER}/members`, { email: email('olga'), name: 'olga', password: PASSWORD, role: 'consumer' });
    ids.olga = await userId('olga');
    expect((await login('olga', OTHER)).status).toBe(200);
    const here = (await portal('olga', 'GET', '/portal')).body;
    expect(here.user.role).toBeNull();
    expect(here.joining.status).toBe('none');
    expect((await portal('olga', 'POST', '/applications', { name: 'Elsewhere' })).status).toBe(403);
    expect((await portal('olga', 'GET', '/teams')).status).toBe(403);
    // an api for the people signed in is not theirs to see
    expect((await portal('olga', 'GET', '/apis')).body.map((a) => a.id)).not.toContain(ids.api);
    expect((await portal('carl', 'GET', '/apis')).body.map((a) => a.id)).toContain(ids.api);
  });
});

describe('holding new members for approval', () => {
  test('only the administrators turn it on', async () => {
    expect((await setJoining({ approval: true }, 'bob')).status).toBe(403);
    expect((await setJoining({ approval: true, retryAfterDays: 0 })).status).toBe(400);
    const r = await setJoining({ approval: true, retryAfterDays: 3, motivation: { enabled: true, required: true, prompt: { en: 'What will you build?', fr: 'Que comptez-vous faire ?' } } });
    expect(r.status).toBe(200);
    expect(r.body.portal.joining).toEqual({ approval: true, identityProviderExempt: false, motivation: { enabled: true, required: true, prompt: { en: 'What will you build?', fr: 'Que comptez-vous faire ?' } }, retryAfterDays: 3 });
    // the questions: the member fields marked for the portal; the others are the administrators' own
    await ok('ada', 'PUT', ws('/metadata-fields'), {
      fields: [
        { scope: 'member', key: 'organisation', label: 'Organisation', type: 'string', required: true, portal: true, translations: { fr: { label: 'Organisme' } } },
        { scope: 'member', key: 'country', label: 'Country', type: 'enum', options: ['FR', 'DE', 'IT'], portal: true },
        { scope: 'member', key: 'segment', label: 'Segment', type: 'string' },
      ],
    });
  });

  test('the portal says what it asks, before any account', async () => {
    const j = (await portal('nobody', 'GET', '/join')).body;
    expect(j.approval).toBe(true);
    expect(j.fields.map((f) => f.key)).toEqual(['organisation', 'country']);
    expect(j.motivation).toEqual({ enabled: true, required: true, prompt: { en: 'What will you build?', fr: 'Que comptez-vous faire ?' } });
    expect(j.state).toBeNull();
  });

  test('a form not answered creates no account', async () => {
    const r = await signup('dana', { answers: { country: 'FR' }, motivation: 'a library' });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('Organisation is required');
    expect(await userId('dana')).toBeUndefined();
    expect((await signup('dana', { answers: { organisation: 'Acme', country: 'XX' }, motivation: 'x' })).status).toBe(400);
    expect((await signup('dana', { answers: { organisation: 'Acme' } })).body.error).toContain('motivation is required');
  });

  test('a person who signs up asks, and waits — signed in, with no right', async () => {
    const r = await signup('dana', { answers: { organisation: 'Acme', country: 'FR', segment: 'forged' }, motivation: 'A library for the books of Acme' });
    expect(r.status).toBe(200);
    expect(r.body.joining.status).toBe('pending');
    ids.dana = await userId('dana');
    const [req] = await requests('dana');
    // the declared questions only: nothing slips in beside them
    expect(req).toMatchObject({ status: 'pending', via: 'portal', answers: { organisation: 'Acme', country: 'FR' }, motivation: 'A library for the books of Acme' });
    ids.danaRequest = req.id;
    const p = (await portal('dana', 'GET', '/portal')).body;
    expect(p.user.role).toBeNull();
    expect(p.joining).toMatchObject({ status: 'pending', request: { id: req.id } });
    expect((await portal('dana', 'POST', '/applications', { name: 'Too soon' })).status).toBe(403);
    expect((await portal('dana', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan })).status).toBe(403);
    expect((await portal('dana', 'GET', '/apis')).body.map((a) => a.id)).not.toContain(ids.api);
    // no personal team until accepted
    expect(await db`select t.id from teams t join team_members m on m.team_id = t.id where t.workspace_id = ${ids.ws} and m.user_id = ${ids.dana}`).toHaveLength(0);
    expect((await portal('dana', 'GET', '/notifications')).status).toBe(200);
  });

  test('the administrators are told; not the producers', async () => {
    expect(await noted('membership.request', ids.ada)).toHaveLength(1);
    expect(await noted('membership.request', ids.bob)).toHaveLength(0);
    const [n] = await noted('membership.request', ids.ada);
    expect(n).toMatchObject({ face: 'console', link: `/settings/members?view=requests&request=${ids.danaRequest}` });
  });

  test('no second request while one waits', async () => {
    const again = await portal('dana', 'POST', '/join', { answers: { organisation: 'Acme again' }, motivation: 'again' });
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('pending');
    expect(await requests('dana')).toHaveLength(1);
  });

  test('the administrators review; the producers do not', async () => {
    expect((await as('bob', 'GET', ws('/membership-requests'))).status).toBe(403);
    const list = await ok('ada', 'GET', ws('/membership-requests?status=pending'));
    expect(list.pending).toBe(1);
    expect(list.items.map((x) => x.email)).toEqual([email('dana')]);
    expect((await ok('ada', 'GET', ws('/membership-requests?q=Acme'))).total).toBe(1);
    expect((await ok('ada', 'GET', ws('/membership-requests?q=nothing-like-it'))).total).toBe(0);
    expect((await as('bob', 'POST', ws(`/membership-requests/${ids.danaRequest}/accept`), {})).status).toBe(403);
  });

  test('refused: told why, and asks again after the delay only', async () => {
    const r = await ok('ada', 'POST', ws(`/membership-requests/${ids.danaRequest}/reject`), { message: 'Tell us which team of Acme' });
    expect(r).toMatchObject({ status: 'rejected', message: 'Tell us which team of Acme', blocked: false, decided_by: email('ada') });
    const days = (new Date(r.retry_at) - Date.now()) / 86400e3;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(3.1);
    const [n] = await noted('membership.reject', ids.dana);
    expect(n.face).toBe('portal');
    expect(n.body).toContain('Tell us which team of Acme');
    const p = (await portal('dana', 'GET', '/portal')).body;
    expect(p.joining).toMatchObject({ status: 'rejected', message: 'Tell us which team of Acme', blocked: false });
    const early = await portal('dana', 'POST', '/join', { answers: { organisation: 'Acme, books team' }, motivation: 'The books team' });
    expect(early.status).toBe(403);
    expect(early.body.error).toContain('you can ask again from');
    expect((await as('ada', 'POST', ws(`/membership-requests/${ids.danaRequest}/reject`), {})).status).toBe(400);
  });

  test('after the delay, a new request with new answers; the earlier one kept', async () => {
    await db`update membership_requests set retry_at = now() - interval '1 minute' where id = ${ids.danaRequest}`;
    const again = await portal('dana', 'POST', '/join', { answers: { organisation: 'Acme, books team', country: 'DE' }, motivation: 'The books team' });
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('pending');
    const all = await requests('dana');
    expect(all.map((x) => x.status)).toEqual(['rejected', 'pending']);
    ids.danaSecond = all[1].id;
    const detail = await ok('ada', 'GET', ws(`/membership-requests/${ids.danaSecond}`));
    expect(detail.answers).toEqual({ organisation: 'Acme, books team', country: 'DE' });
    expect(detail.history.map((x) => x.id)).toEqual([ids.danaRequest]);
    expect(detail.member).toBeNull();
    // by the email of the person: their latest request
    expect((await ok('ada', 'GET', ws(`/membership-requests/${encodeURIComponent(email('dana'))}`))).id).toBe(ids.danaSecond);
  });

  test('accepted: a consumer, the answers the metadata of the membership', async () => {
    const r = await ok('ada', 'POST', ws(`/membership-requests/${ids.danaSecond}/accept`), { message: 'Welcome, books team' });
    expect(r).toMatchObject({ status: 'accepted', member: 'consumer', message: 'Welcome, books team' });
    const member = (await ok('ada', 'GET', ws('/members'))).find((m) => m.id === ids.dana);
    expect(member).toMatchObject({ role: 'consumer', metadata: { organisation: 'Acme, books team', country: 'DE' } });
    expect((await portal('dana', 'GET', '/portal')).body).toMatchObject({ user: { role: 'consumer' }, joining: { status: 'member' } });
    expect((await portal('dana', 'POST', '/applications', { name: 'Dana app' })).status).toBe(200);
    expect((await portal('dana', 'GET', '/apis')).body.map((a) => a.id)).toContain(ids.api);
    expect(await noted('membership.accept', ids.dana)).toHaveLength(1);
    // the administrators fill the fields of their own; the producers read the members, not their answers
    expect((await ok('bob', 'GET', ws('/members'))).find((m) => m.id === ids.dana).metadata).toBeUndefined();
    expect((await as('bob', 'PUT', ws(`/members/${ids.dana}/metadata`), { segment: 'publishing' })).status).toBe(403);
    expect((await ok('ada', 'PUT', ws(`/members/${ids.dana}/metadata`), { ...member.metadata, segment: 'publishing' })).segment).toBe('publishing');
    const actions = (await db`select action from audit_events where workspace_id = ${ids.ws} and action like 'membership.%' and (entity_id = ${ids.danaRequest} or entity_id = ${ids.danaSecond}) order by at`).map((x) => x.action);
    expect(actions).toEqual(['membership.request', 'membership.reject', 'membership.request', 'membership.accept']);
  });

  test('refused for good: no new request — unless an administrator accepts it after all', async () => {
    const r = await signup('eve', { answers: { organisation: 'Evil corp' }, motivation: 'nothing good' });
    expect(r.body.joining.status).toBe('pending');
    ids.eve = await userId('eve');
    const [req] = await requests('eve');
    const rejected = await ok('ada', 'POST', ws(`/membership-requests/${req.id}/reject`), { message: 'No', retry: 'never' });
    expect(rejected).toMatchObject({ status: 'rejected', blocked: true, retry_at: null });
    expect((await noted('membership.reject', ids.eve))[0].body).toBe('No');
    expect((await portal('eve', 'GET', '/portal')).body.joining).toMatchObject({ status: 'rejected', blocked: true });
    const again = await portal('eve', 'POST', '/join', { answers: { organisation: 'Evil corp' }, motivation: 'please' });
    expect(again.status).toBe(403);
    expect(again.body.error).toContain('cannot be made again');
    expect((await as('ada', 'POST', ws(`/membership-requests/${req.id}/reject`), { retry: 'now' })).status).toBe(400);
    expect((await ok('ada', 'POST', ws(`/membership-requests/${req.id}/accept`), {})).member).toBe('consumer');
  });

  test('a person added by an administrator does not wait: their request is accepted with them', async () => {
    await signup('finn', { answers: { organisation: 'Finn & co' }, motivation: 'tools' });
    ids.finn = await userId('finn');
    await ok('ada', 'POST', ws('/members'), { user_id: ids.finn, role: 'consumer' });
    const [req] = await requests('finn');
    expect(req).toMatchObject({ status: 'accepted', decided_by: email('ada') });
    const member = (await ok('ada', 'GET', ws('/members'))).find((m) => m.id === ids.finn);
    expect(member.metadata).toEqual({ organisation: 'Finn & co' });
  });

  test('an account of the installation, not a member: signed in, then the form, then the wait', async () => {
    await ok('root', 'POST', '/users', { email: email('gus'), name: 'gus', password: PASSWORD });
    ids.gus = await userId('gus');
    const r = await login('gus');
    expect(r.status).toBe(200);
    expect(r.body.joining).toEqual({ status: 'none' });
    expect(await requests('gus')).toHaveLength(0);
    expect((await portal('gus', 'POST', '/join', { answers: {}, motivation: 'x' })).status).toBe(400);
    const asked = await portal('gus', 'POST', '/join', { answers: { organisation: 'Gus' }, motivation: 'tests' });
    expect(asked.body.status).toBe('pending');
    // signed in again, the request is what the portal shows
    expect((await login('gus')).body.joining.status).toBe('pending');
  });

  test('self signup off: an account that never asked is refused, a request is still shown', async () => {
    await ok('ada', 'PUT', ws(), { portal: { selfSignup: false } });
    await ok('root', 'POST', '/users', { email: email('hal'), name: 'hal', password: PASSWORD });
    expect((await login('hal')).status).toBe(403);
    expect((await login('gus')).body.joining.status).toBe('pending');
    expect((await portal('gus', 'POST', '/join', { answers: { organisation: 'Gus' }, motivation: 'tests' })).status).toBe(403);
    await ok('ada', 'PUT', ws(), { portal: { selfSignup: true } });
  });

  test('without a form, a person asks as they sign in', async () => {
    await ok('ada', 'PUT', ws('/metadata-fields'), { fields: [] });
    await setJoining({ approval: true, retryAfterDays: 3 });
    expect((await login('hal')).body.joining.status).toBe('pending');
    ids.hal = await userId('hal');
    expect((await requests('hal'))[0]).toMatchObject({ status: 'pending', answers: {}, motivation: '' });
  });
});

describe('the identity provider', () => {
  beforeAll(async () => {
    await ok('ada', 'PUT', ws(), { portal: { oidc: { enabled: true, label: 'Dev IdP', issuer: IDP, clientId: 'joining', clientSecret: 'joining-secret' } } });
    await ok('ada', 'PUT', ws('/metadata-fields'), { fields: [{ scope: 'member', key: 'organisation', label: 'Organisation', type: 'string', required: true, portal: true }] });
  });

  test('its people are held for approval too: the form first, then the wait', async () => {
    await setJoining({ approval: true, retryAfterDays: 3, identityProviderExempt: false });
    const to = await viaIdp('ivy');
    expect(to).toBe(`/${WS}/join?next=${encodeURIComponent('/apis')}`);
    ids.ivy = await userId('ivy');
    expect((await portal('ivy', 'GET', '/portal')).body.joining.status).toBe('none');
    const asked = await portal('ivy', 'POST', '/join', { answers: { organisation: 'Ivy league' } });
    expect(asked.body.status).toBe('pending');
    expect((await requests('ivy'))[0].via).toBe('oidc');
    // signed in again: the request waits, the portal shows it
    expect(await viaIdp('ivy')).toBe(`/${WS}/join?next=${encodeURIComponent('/apis')}`);
    expect(await requests('ivy')).toHaveLength(1);
  });

  test('exempt: they come in as before, without the form or the review', async () => {
    const r = await setJoining({ approval: true, retryAfterDays: 3, identityProviderExempt: true });
    expect(r.body.portal.joining.identityProviderExempt).toBe(true);
    expect(await viaIdp('jon')).toBe(`/${WS}/apis`);
    ids.jon = await userId('jon');
    expect((await portal('jon', 'GET', '/portal')).body.user.role).toBe('consumer');
    expect(await requests('jon')).toHaveLength(0);
    // a local account still waits, and cannot pass for one of the identity provider
    await signup('kim', { answers: { organisation: 'Kim' }, motivation: '' });
    ids.kim = await userId('kim');
    expect((await requests('kim'))[0]).toMatchObject({ status: 'pending', via: 'portal' });
    expect((await portal('kim', 'POST', '/join', { via: 'oidc', answers: { organisation: 'Kim' } })).body.status).toBe('pending');
    expect((await portal('kim', 'GET', '/portal')).body.user.role).toBeNull();
  });
});

describe('from the command line', () => {
  const cli = async (...args) => {
    const p = Bun.spawn(['bun', 'cli/apim.js', 'members', ...args], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, APIM_URL: ROOT, APIM_TOKEN: 'joining-test-token' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(err || out);
    return out;
  };

  test('the requests listed, one shown, accepted or rejected for good', async () => {
    await signup('lea', { answers: { organisation: 'Lea labs' } });
    await signup('max', { answers: { organisation: 'Max' } });
    const waiting = JSON.parse(await cli('requests', WS, '-o', 'json'));
    expect(waiting.items.map((x) => x.email)).toEqual(expect.arrayContaining([email('lea'), email('max')]));
    expect(await cli('requests', WS, '--q', 'Lea labs')).toContain(email('lea'));
    expect(JSON.parse(await cli('show', WS, email('lea'), '-o', 'json')).answers).toEqual({ organisation: 'Lea labs' });
    expect(await cli('accept', WS, email('lea'), '--message', 'welcome')).toContain(`${email('lea')}: accepted, consumer`);
    expect(await cli('reject', WS, email('max'), '--never')).toContain(`${email('max')}: rejected, may not ask again`);
    expect(await cli('list', WS, '--q', 'Lea labs')).toContain(email('lea'));
  });
});
