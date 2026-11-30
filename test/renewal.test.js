// Renewing a subscription with a term, end to end: another term, the same keys — early, from its end,
// no day lost; once expired, from the renewal, its keys enabled again — from the portal within the
// window its plan opens and as many times as it allows, reviewed when the plan is, paid first when
// it is paid; a producer at once, whatever the window. And moving at the end: an expired trial moves
// to a plan paid once for its term, its key kept; a recurring price gives way to a term paid once.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'renewal-test-token';
config.publicUrl = `http://localhost:${config.port}`;
const provider = config.payments.provider;
config.payments.provider = 'fake';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { oto } = await import('../server/otoroshi/client.js');
const billing = await import('../server/payments/billing.js');
const { signPayload } = await import('../server/payments/stripe.js');
const { FAKE_SECRET } = await import('../server/payments/fake.js');
const { expirySweep } = await import('../server/domain/subscriptions.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `renew-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `renew-${RUN}.oto.tools`;
const P = { monthly: `plan_monthly_${RUN}`, trial: `plan_trial_${RUN}`, reviewed: `plan_reviewed_${RUN}`, annual: `plan_annual_${RUN}`, gold: `plan_gold_${RUN}` };
const email = `reader-${RUN}@renewal.test`;
const PASSWORD = `pw-${RUN}-secret`;
const DAY = 86400000;
let server;
const state = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api/workspaces/${WS}${path}`, { method, headers: { authorization: 'Bearer renewal-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// the consumer, on the portal
async function portal(method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { cookie: state.cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const sub = async (id) => (await db`select * from subscriptions where id = ${id}`)[0];
const near = (a, b, ms = 120000) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) < ms;
const plusMonths = (at, n) => {
  const d = new Date(at);
  const e = new Date(d);
  e.setUTCDate(1);
  e.setUTCMonth(e.getUTCMonth() + n);
  e.setUTCDate(Math.min(d.getUTCDate(), new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0)).getUTCDate()));
  return e.toISOString();
};
const app = async (name) => (await portal('POST', '/applications', { name })).body.id;
const subscribe = async (plan, application) => {
  const r = await portal('POST', '/subscriptions', { api_id: state.apiId, plan_id: plan, application_id: application });
  if (r.status >= 300) throw new Error(`subscribe ${plan}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
// what the portal says of the renewal of a subscription
const renewalOf = async (id) => {
  const s = await sub(id);
  return (await portal('GET', `/applications/${s.application_id}`)).body.subscriptions.find((x) => x.id === id).renewal;
};
const endsIn = (id, ms) => db`update subscriptions set dates = dates || ${{ ending_at: new Date(Date.now() + ms).toISOString() }} where id = ${id}`;
const pay = async (id, { silent = false } = {}) => {
  const r = await portal('POST', `/subscriptions/${id}/checkout`);
  if (r.status >= 300) throw new Error(`checkout: ${r.status} ${JSON.stringify(r.body)}`);
  const session = billing.paymentProvider().sessions.get(r.body.url.split('/').pop());
  if (silent) billing.paymentProvider().pay(session.id, { silent: true });
  else expect((await fetch(`${r.body.url}/pay`, { method: 'POST', redirect: 'manual' })).status).toBe(303);
  return session;
};
const told = (id, kind) => db`select * from notifications where kind = ${kind} and data->>'subscription_id' = ${id} order by created_at`;
async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) return;
}
const keyOf = async (id) => (await ok('GET', `/subscriptions/${id}`)).credentials.find((c) => c.status === 'active');

beforeAll(async () => {
  server = await start();
  await fetch(`${ROOT}/api/workspaces`, { method: 'POST', headers: { authorization: 'Bearer renewal-test-token', 'content-type': 'application/json' }, body: JSON.stringify({ name: `Renewal ${RUN}`, slug: WS }) });
  const team = await ok('POST', '/teams', { name: 'Almanac team' });
  const api = await ok('POST', '/apis', { name: 'Almanac', version: '1.0.0', team_id: team.id, domain: DOMAIN, contextPath: '/', withDefaultPlan: false });
  state.apiId = api.id;
  const renewal = (r) => ({ enabled: true, opensDays: 10, graceDays: 5, ...r });
  const draft = api.draft;
  draft.plans = [
    { id: P.monthly, name: 'Monthly', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', term: { length: 1, unit: 'month', renewal: renewal({ max: 2 }) } },
    { id: P.trial, name: 'Trial', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', term: { length: 15, unit: 'day' } },
    { id: P.reviewed, name: 'Reviewed', status: 'published', auth: { kind: 'apikey' }, validation: 'manual', term: { length: 1, unit: 'month', renewal: renewal() } },
    { id: P.annual, name: 'Annual', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', term: { length: 1, unit: 'year', renewal: renewal({ opensDays: 30, graceDays: 30 }) }, pricing: { kind: 'paid', amount: 120, currency: 'EUR' } },
    { id: P.gold, name: 'Gold', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', pricing: { kind: 'paid', amount: 49, currency: 'EUR', interval: 'month', graceDays: 7 } },
  ];
  await ok('PUT', `/apis/${api.id}/draft`, { draft });
  const { url } = await ok('POST', '/payments/connect');
  const authorize = await fetch(url, { redirect: 'manual' });
  await fetch(authorize.headers.get('location'), { redirect: 'manual' });
  state.account = (await ok('GET', '/payments')).account.id;
  await ok('POST', `/apis/${api.id}/publish`, { comment: 'renewals', deploy: true });
  await ok('POST', '/members', { email, name: 'Reader', password: PASSWORD, role: 'consumer' });
  const login = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  state.cookie = login.headers.get('set-cookie').split(';')[0];
});

afterAll(async () => {
  try {
    await call('DELETE', `/apis/${state.apiId}`);
    await db`delete from applications where workspace_id = (select id from workspaces where slug = ${WS})`;
    await db`delete from payment_events where account = ${state.account || ''}`;
    await fetch(`${ROOT}/api/workspaces/${WS}`, { method: 'DELETE', headers: { authorization: 'Bearer renewal-test-token' } });
    for (const u of await db`select id from users where email = ${email}`) {
      for (const t of ['sessions', 'team_members', 'workspace_members', 'notification_states', 'api_tokens']) await db.unsafe(`delete from ${t} where user_id = $1`, [u.id]);
      await db`delete from teams where personal = true and id not in (select team_id from team_members)`.catch(() => null);
      await db`delete from users where id = ${u.id}`.catch(() => null);
    }
  } catch (e) {
    console.error('cleanup', e.message);
  }
  config.payments.provider = provider;
  server?.stop(true);
});

describe('renewing from the portal', () => {
  test('the window its plan opens: not yet, a month ahead of its end', async () => {
    const plans = (await (await fetch(`${ROOT}/${WS}/front/api/apis/${state.apiId}`)).json()).plans;
    expect(plans.find((p) => p.id === P.monthly).term).toEqual({ length: 1, unit: 'month', renewable: true });
    expect(plans.find((p) => p.id === P.trial).term.renewable).toBe(false);
    const s = await subscribe(P.monthly, await app('Monthly app'));
    state.monthly = s.id;
    const r = await renewalOf(s.id);
    const ending = new Date(s.dates.ending_at).getTime();
    expect(r).toMatchObject({ renewable: true, can: false, count: 0, max: 2, opens_at: new Date(ending - 10 * DAY).toISOString(), closes_at: new Date(ending + 5 * DAY).toISOString() });
    expect(r.reason).toBe(`renewal opens on ${r.opens_at.slice(0, 10)}`);
    const refused = await portal('POST', `/subscriptions/${s.id}/renew`);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('renewal opens on');
  });

  test('early, within the window: the new term starts at its end — no day lost', async () => {
    await endsIn(state.monthly, 5 * DAY);
    const before = (await sub(state.monthly)).dates.ending_at;
    const r = await renewalOf(state.monthly);
    expect(r.can).toBe(true);
    expect(r.next_end).toBe(plusMonths(before, 1));
    const out = await portal('POST', `/subscriptions/${state.monthly}/renew`);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ status: 'active', pending_renewal: null, dates: { ending_at: plusMonths(before, 1), ending_from: 'term' } });
    expect(out.body.renewals).toHaveLength(1);
    expect(out.body.renewals[0]).toMatchObject({ via: 'consumer', by: email, from: before, to: plusMonths(before, 1), late: false, term: { length: 1, unit: 'month' } });
    expect((await told(state.monthly, 'subscription.renew'))[0].title).toBe(`Monthly app — Monthly: renewed until ${plusMonths(before, 1).slice(0, 10)}`);
    // the window closes behind it: the next one opens ten days before the new end
    expect((await renewalOf(state.monthly)).can).toBe(false);
  });

  test('once expired, within the grace: from the renewal, its keys working again', async () => {
    await drain();
    const cred = await keyOf(state.monthly);
    await endsIn(state.monthly, -2 * DAY);
    await expirySweep();
    await drain();
    expect((await sub(state.monthly)).status).toBe('expired');
    expect((await oto.getApikey(cred.client_id)).enabled).toBe(false);
    const r = await renewalOf(state.monthly);
    expect(r.can).toBe(true);
    const out = (await portal('POST', `/subscriptions/${state.monthly}/renew`)).body;
    expect(out.status).toBe('active');
    expect(near(out.dates.ending_at, plusMonths(new Date().toISOString(), 1))).toBe(true);
    expect(out.renewals[1]).toMatchObject({ late: true });
    await drain();
    expect((await oto.getApikey(cred.client_id)).enabled).toBe(true);
    expect((await keyOf(state.monthly)).client_id).toBe(cred.client_id);
  });

  test('as many times as its plan allows; a producer renews anyway, at once', async () => {
    await endsIn(state.monthly, 2 * DAY);
    const r = await renewalOf(state.monthly);
    expect(r).toMatchObject({ can: false, count: 2, reason: 'renewed 2 times already, the most its plan allows' });
    expect((await portal('POST', `/subscriptions/${state.monthly}/renew`)).status).toBe(400);
    const before = (await sub(state.monthly)).dates.ending_at;
    const out = await ok('POST', `/subscriptions/${state.monthly}/renew`);
    expect(out.renewals[2]).toMatchObject({ via: 'producer', to: plusMonths(before, 1) });
  });

  test('too late past the grace of its plan; a plan that is not renewable from the portal', async () => {
    const late = await subscribe(P.monthly, await app('Late app'));
    await endsIn(late.id, -6 * DAY);
    await expirySweep();
    expect((await renewalOf(late.id)).reason).toBe('too late to renew it: subscribe again');
    const trial = await subscribe(P.trial, await app('Trial app'));
    expect(await renewalOf(trial.id)).toMatchObject({ renewable: false, can: false, reason: 'its plan is not renewable' });
    expect((await portal('POST', `/subscriptions/${trial.id}/renew`)).status).toBe(400);
    // the producer renews it, for the term of its plan
    const out = await ok('POST', `/subscriptions/${trial.id}/renew`);
    expect(new Date(out.dates.ending_at).getTime() - new Date(trial.dates.ending_at).getTime()).toBe(15 * DAY);
  });

  test('a plan reviewed by hand: the renewal waits for a producer, declined or accepted, the consumer told', async () => {
    const s = await subscribe(P.reviewed, await app('Reviewed app'));
    await ok('POST', `/subscriptions/${s.id}/accept`, {});
    await endsIn(s.id, 3 * DAY);
    const asked = (await portal('POST', `/subscriptions/${s.id}/renew`)).body;
    expect(asked.pending_renewal).toMatchObject({ status: 'requested', by: email, plan_name: 'Reviewed', paid: false });
    expect((await told(s.id, 'subscription.renew.request'))[0]).toMatchObject({ face: 'console' });
    expect((await portal('POST', `/subscriptions/${s.id}/renew`)).body.error).toContain('a renewal is waiting');
    const declined = await ok('POST', `/subscriptions/${s.id}/renewal/decision`, { accept: false, message: 'Not this time' });
    expect(declined.pending_renewal).toBeNull();
    expect((await told(s.id, 'subscription.renew.decline'))[0].body).toBe('Not this time');
    await portal('POST', `/subscriptions/${s.id}/renew`);
    // dropped by the consumer, asked again, accepted
    expect((await portal('POST', `/subscriptions/${s.id}/renewal/drop`)).body.pending_renewal).toBeNull();
    await portal('POST', `/subscriptions/${s.id}/renew`);
    const before = (await sub(s.id)).dates.ending_at;
    const accepted = await ok('POST', `/subscriptions/${s.id}/renewal/decision`, { accept: true, message: 'Welcome back' });
    expect(accepted.dates.ending_at).toBe(plusMonths(before, 1));
    expect(accepted.renewals[0]).toMatchObject({ via: 'consumer', review: { decision: 'accepted', message: 'Welcome back' } });
  });
});

describe('a paid term, renewed', () => {
  test('paid first, once, through a Checkout: then the new term starts at its end', async () => {
    const s = await subscribe(P.annual, await app('Annual app'));
    await pay(s.id);
    expect((await sub(s.id)).status).toBe('active');
    state.annual = s.id;
    await endsIn(s.id, 10 * DAY);
    const before = (await sub(s.id)).dates.ending_at;
    const asked = (await portal('POST', `/subscriptions/${s.id}/renew`)).body;
    expect(asked.pending_renewal).toMatchObject({ status: 'awaiting_payment', paid: true });
    const session = await pay(s.id);
    expect(session.mode).toBe('payment');
    expect(session.metadata).toMatchObject({ apim_renewal: 'true', apim_subscription_id: s.id });
    expect(session.lineItems[0].price_data.unit_amount).toBe(12000);
    const renewed = await sub(s.id);
    expect(renewed.pending_renewal).toBeNull();
    expect(renewed.dates.ending_at).toBe(new Date(new Date(before).setUTCFullYear(new Date(before).getUTCFullYear() + 1)).toISOString());
    expect(renewed.renewals[0].payment).toMatchObject({ mode: 'payment', status: 'paid', amount_total: 12000 });
  });

  test('its event lost, the reconciliation reads the Checkout again', async () => {
    await endsIn(state.annual, 5 * DAY);
    await portal('POST', `/subscriptions/${state.annual}/renew`);
    await pay(state.annual, { silent: true });
    expect((await sub(state.annual)).pending_renewal.status).toBe('awaiting_payment');
    const out = await billing.reconcile({ workspaceId: (await sub(state.annual)).workspace_id });
    expect(out.changed).toContainEqual({ subscription: state.annual, outcome: 'subscription renewed' });
    expect((await sub(state.annual)).renewals).toHaveLength(2);
  });
});

describe('moving at the end', () => {
  test('an expired trial moves to the plan paid once for a year: its key kept, paid first', async () => {
    const s = await subscribe(P.trial, await app('Converted app'));
    await drain();
    const cred = await keyOf(s.id);
    await endsIn(s.id, -1000);
    await expirySweep();
    await drain();
    expect((await oto.getApikey(cred.client_id)).enabled).toBe(false);
    // the consumer asks, the producer applies: it waits for the payment
    expect((await portal('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.annual })).body.pending_transfer.status).toBe('requested');
    const applied = await ok('POST', `/subscriptions/${s.id}/transfer/decision`, { accept: true });
    expect(applied.pending_transfer.status).toBe('awaiting_payment');
    const session = await pay(s.id);
    expect(session.mode).toBe('payment');
    const moved = await sub(s.id);
    expect(moved).toMatchObject({ status: 'active', plan_id: P.annual, pending_transfer: null, dates: { ending_from: 'term' }, payment: { mode: 'payment', status: 'paid' } });
    expect(near(moved.dates.ending_at, new Date(new Date().setUTCFullYear(new Date().getUTCFullYear() + 1)))).toBe(true);
    await drain();
    expect((await keyOf(s.id)).client_id).toBe(cred.client_id);
    expect((await oto.getApikey(cred.client_id)).enabled).toBe(true);
  });

  test('from a recurring price to a term paid once: the subscription at Stripe stops, the term is paid', async () => {
    const s = await subscribe(P.gold, await app('Gold app'));
    await pay(s.id);
    const stripeSub = (await sub(s.id)).payment.provider_subscription;
    expect(stripeSub).toMatch(/^sub_fake_/);
    const proposed = await ok('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.annual });
    expect(proposed.pending_transfer.status).toBe('awaiting_consent');
    expect((await portal('POST', `/subscriptions/${s.id}/transfer/consent`, { accept: true })).body.pending_transfer.status).toBe('awaiting_payment');
    await pay(s.id);
    await drain();
    const moved = await sub(s.id);
    expect(moved.plan_id).toBe(P.annual);
    expect(moved.payment).toMatchObject({ mode: 'payment', status: 'paid', provider_subscription: null });
    expect(billing.paymentProvider().subscriptions.get(stripeSub).status).toBe('canceled');
    // Stripe tells of the end of its subscription: nothing of this one is closed
    const event = billing.paymentProvider().change(stripeSub, 'canceled');
    const body = JSON.stringify(event);
    await fetch(`${ROOT}/payments/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(FAKE_SECRET, body) }, body });
    expect((await sub(s.id)).status).toBe('active');
  });
});
