// The term of a plan, end to end: a subscription to a plan with a term ends that long after it
// starts — at once, on acceptance, once paid —, the term frozen when it is asked for; the consumer is
// told before the end, then it expires, its key disabled and kept. A paid one is paid once for its
// term, through a Checkout in payment mode — followed by its events, read again when one is lost.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'term-test-token';
config.publicUrl = `http://localhost:${config.port}`;
const provider = config.payments.provider;
config.payments.provider = 'fake';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { oto } = await import('../server/otoroshi/client.js');
const billing = await import('../server/payments/billing.js');
const { signPayload } = await import('../server/payments/stripe.js');
const { FAKE_SECRET } = await import('../server/payments/fake.js');
const { expirySweep, reminderSweep } = await import('../server/domain/subscriptions.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `term-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `term-${RUN}.oto.tools`;
const P = { trial: `plan_trial_${RUN}`, reviewed: `plan_reviewed_${RUN}`, unlimited: `plan_unlimited_${RUN}`, annual: `plan_annual_${RUN}` };
const DAY = 86400000;
let server;
const state = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api/workspaces/${WS}${path}`, { method, headers: { authorization: 'Bearer term-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const sub = async (id) => (await db`select * from subscriptions where id = ${id}`)[0];
const near = (a, b, ms = 60000) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) < ms;
const app = async (name) => (await ok('POST', '/applications', { name, team_id: state.team })).id;
const subscribe = (plan, application) => ok('POST', '/subscriptions', { api_id: state.apiId, plan_id: plan, application_id: application });
const webhook = (event) => {
  const body = JSON.stringify(event);
  return fetch(`${ROOT}/payments/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(FAKE_SECRET, body) }, body });
};
// the consumer's Checkout, as the portal opens it
async function checkout(id) {
  const ws = (await db`select * from workspaces where slug = ${WS}`)[0];
  try {
    return { status: 200, ...(await billing.checkout({ user: null, via: 'portal', role: 'consumer', workspace: ws }, ws, await sub(id))) };
  } catch (e) {
    return { status: e.status || 500, error: e.message };
  }
}
const expiring = (id) => db`select * from notifications where kind = 'subscription.expiring' and data->>'subscription_id' = ${id} order by created_at`;

async function drain() {
  for (let i = 0; i < 20; i++) if (!(await workOnce())) return;
}

beforeAll(async () => {
  server = await start();
  await fetch(`${ROOT}/api/workspaces`, { method: 'POST', headers: { authorization: 'Bearer term-test-token', 'content-type': 'application/json' }, body: JSON.stringify({ name: `Term ${RUN}`, slug: WS }) });
  state.team = (await ok('POST', '/teams', { name: 'Readers' })).id;
  const api = await ok('POST', '/apis', { name: 'Almanac', version: '1.0.0', team_id: state.team, domain: DOMAIN, contextPath: '/', withDefaultPlan: false });
  state.apiId = api.id;
  const draft = api.draft;
  draft.plans = [
    { id: P.trial, name: 'Trial', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', term: { length: 15, unit: 'day' } },
    { id: P.reviewed, name: 'Reviewed', status: 'published', auth: { kind: 'apikey' }, validation: 'manual', term: { length: 1, unit: 'month', reminders: [3] } },
    { id: P.unlimited, name: 'Unlimited', status: 'published', auth: { kind: 'apikey' }, validation: 'auto' },
    { id: P.annual, name: 'Annual', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', term: { length: 1, unit: 'year' }, pricing: { kind: 'paid', amount: 120, currency: 'EUR' } },
  ];
  state.draft = draft;
  await ok('PUT', `/apis/${api.id}/draft`, { draft });
  // the paid plan is sold through the Stripe account of the workspace
  const { url } = await ok('POST', '/payments/connect');
  const authorize = await fetch(url, { redirect: 'manual' });
  await fetch(authorize.headers.get('location'), { redirect: 'manual' });
  state.account = (await ok('GET', '/payments')).account.id;
  await ok('POST', `/apis/${api.id}/publish`, { comment: 'terms', deploy: true });
});

afterAll(async () => {
  try {
    await call('DELETE', `/apis/${state.apiId}`);
    await db`delete from applications where workspace_id = (select id from workspaces where slug = ${WS})`;
    await db`delete from payment_events where account = ${state.account || ''}`;
    await fetch(`${ROOT}/api/workspaces/${WS}`, { method: 'DELETE', headers: { authorization: 'Bearer term-test-token' } });
  } catch (e) {
    console.error('cleanup', e.message);
  }
  config.payments.provider = provider;
  server?.stop(true);
});

describe('a plan with a term', () => {
  test('the portal shows it, with its price paid once', async () => {
    const plans = (await (await fetch(`${ROOT}/${WS}/front/api/apis/${state.apiId}`)).json()).plans;
    const by = Object.fromEntries(plans.map((p) => [p.id, p]));
    expect(by[P.trial].term).toEqual({ length: 15, unit: 'day', renewable: false });
    expect(by[P.unlimited].term).toBeNull();
    expect(by[P.annual]).toMatchObject({ term: { length: 1, unit: 'year', renewable: false }, pricing: { amount: 120, currency: 'EUR' } });
  });

  test('a subscription that is active at once ends 15 days later, the term of its plan kept on it', async () => {
    state.trialApp = await app('Trial app');
    const s = await subscribe(P.trial, state.trialApp);
    expect(s.status).toBe('active');
    expect(s.request.term).toEqual({ length: 15, unit: 'day', reminders: [7, 1] });
    expect(s.dates.ending_from).toBe('term');
    expect(new Date(s.dates.ending_at).getTime() - new Date(s.dates.started_at).getTime()).toBe(15 * DAY);
    expect(s.dates.reminded).toEqual({ for: s.dates.ending_at, days: [] });
    state.trial = s.id;
  });

  test('a reviewed one starts its term on acceptance', async () => {
    const s = await subscribe(P.reviewed, await app('Reviewed app'));
    expect(s.status).toBe('pending');
    expect(s.dates.ending_at).toBeUndefined();
    const accepted = await ok('POST', `/subscriptions/${s.id}/accept`, { message: 'welcome' });
    expect(accepted.status).toBe('active');
    expect(accepted.dates.ending_at.slice(0, 10)).toBe(new Date(new Date(accepted.dates.started_at).setUTCMonth(new Date(accepted.dates.started_at).getUTCMonth() + 1)).toISOString().slice(0, 10));
    // an end a producer set while it waited is kept
    const other = await subscribe(P.reviewed, await app('Reviewed by hand'));
    const at = new Date(Date.now() + 90 * DAY).toISOString();
    await ok('POST', `/subscriptions/${other.id}/ending`, { at });
    expect((await ok('POST', `/subscriptions/${other.id}/accept`, {})).dates).toMatchObject({ ending_at: at, ending_from: 'producer' });
  });

  test('the term is frozen when it is asked for: a new publication applies to the new subscriptions only', async () => {
    const draft = { ...state.draft, plans: state.draft.plans.map((p) => (p.id === P.trial ? { ...p, term: { length: 30, unit: 'day' } } : p)) };
    await ok('PUT', `/apis/${state.apiId}/draft`, { draft });
    await ok('POST', `/apis/${state.apiId}/publish`, { comment: 'a longer trial', deploy: true });
    const before = await sub(state.trial);
    expect(before.request.term.length).toBe(15);
    const after = await subscribe(P.trial, await app('Later app'));
    expect(after.request.term.length).toBe(30);
    expect(new Date(after.dates.ending_at).getTime() - new Date(after.dates.started_at).getTime()).toBe(30 * DAY);
  });

  test('the consumer is told before the end, once per reminder, the closest one only when several are due', async () => {
    const id = state.trial;
    const set = (ending, days) => db`update subscriptions set dates = dates || ${{ ending_at: ending, reminded: { for: ending, days } }} where id = ${id}`;
    // six days left: the reminder of a week before
    const six = new Date(Date.now() + 6 * DAY + 3600000).toISOString();
    await set(six, []);
    expect(await reminderSweep()).toBeGreaterThanOrEqual(1);
    let told = await expiring(id);
    expect(told.length).toBe(1);
    expect(told[0]).toMatchObject({ face: 'portal', team_id: state.team, title: `Trial app — Trial: ends on ${six.slice(0, 10)}` });
    expect(told[0].body).toBe('In 7 days, its keys stop working.');
    await reminderSweep();
    expect((await expiring(id)).length).toBe(1);
    // half a day left, nothing told yet: both are due, the closest one is sent
    const soon = new Date(Date.now() + DAY / 2).toISOString();
    await set(soon, []);
    await reminderSweep();
    told = await expiring(id);
    expect(told.length).toBe(2);
    expect(told[1].body).toBe('In 1 day, its keys stop working.');
    expect((await sub(id)).dates.reminded).toEqual({ for: soon, days: [7, 1] });
    // an end date the reminders do not know yet (moved by an older version): they count from now
    const moved = new Date(Date.now() + 2 * DAY).toISOString();
    await db`update subscriptions set dates = dates || ${{ ending_at: moved, reminded: null }} where id = ${id}`;
    await reminderSweep();
    expect((await expiring(id)).length).toBe(2);
    expect((await sub(id)).dates.reminded).toEqual({ for: moved, days: [7] });
  });

  test('at its end it expires: its key disabled on the gateway, kept', async () => {
    await drain();
    const cred = (await ok('GET', `/subscriptions/${state.trial}`)).credentials[0];
    await db`update subscriptions set dates = dates || ${{ ending_at: new Date(Date.now() - 1000).toISOString() }} where id = ${state.trial}`;
    expect(await expirySweep()).toBeGreaterThanOrEqual(1);
    expect((await sub(state.trial)).status).toBe('expired');
    await drain();
    const key = await oto.getApikey(cred.client_id);
    expect(key?.enabled).toBe(false);
  });
});

describe('moving between plans', () => {
  test('to a plan of no term, the end the term gave is lifted; to a plan with a term, it starts again — a change of contract', async () => {
    const s = await subscribe(P.trial, await app('Mover'));
    const moved = await ok('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.unlimited });
    expect(moved.plan_id).toBe(P.unlimited);
    expect(moved.dates.ending_at).toBeNull();
    expect(moved.request.term).toBeNull();
    const back = await ok('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.trial });
    expect(back.pending_transfer).toMatchObject({ status: 'awaiting_consent', reason_codes: ['term'] });
  });

  test('an end set by hand stays when the subscription moves to a plan of no term', async () => {
    const s = await subscribe(P.unlimited, await app('Handmade'));
    const at = new Date(Date.now() + 40 * DAY).toISOString();
    await ok('POST', `/subscriptions/${s.id}/ending`, { at });
    // the reviewed plan has a term: a change of contract, agreed by the consumer through the portal
    const r = await call('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.reviewed });
    expect(r.body.pending_transfer.reason_codes).toEqual(['term']);
    await db`update subscriptions set pending_transfer = null where id = ${s.id}`;
    const s2 = await subscribe(P.trial, await app('Handmade trial'));
    await ok('POST', `/subscriptions/${s2.id}/ending`, { at });
    const moved = await ok('POST', `/subscriptions/${s2.id}/transfer`, { plan_id: P.unlimited });
    expect(moved.dates).toMatchObject({ ending_at: at, ending_from: 'producer' });
  });

  test('a move to a plan paid once for its term changes the contract: agreed, then paid', async () => {
    const s = await subscribe(P.unlimited, await app('Paid move'));
    const r = await ok('POST', `/subscriptions/${s.id}/transfer`, { plan_id: P.annual });
    expect(r.pending_transfer).toMatchObject({ status: 'awaiting_consent', reason_codes: ['price', 'term'] });
  });
});

describe('a plan paid once for its term', () => {
  test('a Checkout in payment mode, at the price of the whole term; paid, the subscription runs a year', async () => {
    const s = await subscribe(P.annual, await app('Annual app'));
    expect(s.status).toBe('pending_payment');
    expect(s.dates.ending_at).toBeUndefined();
    const { url } = await checkout(s.id);
    const session = billing.paymentProvider().sessions.get(url.split('/').pop());
    expect(session.mode).toBe('payment');
    expect(session.lineItems).toEqual([{ price_data: { currency: 'eur', unit_amount: 12000, product_data: { name: 'Almanac 1.0.0 · Annual' } }, quantity: 1 }]);
    expect((await fetch(url)).status).toBe(200);
    expect((await fetch(`${url}/pay`, { method: 'POST', redirect: 'manual' })).status).toBe(303);
    const paid = await sub(s.id);
    expect(paid.status).toBe('active');
    expect(paid.payment).toMatchObject({ mode: 'payment', status: 'paid', amount_total: 12000, currency: 'eur', checkout_session: session.id });
    expect(paid.payment.payment_intent).toMatch(/^pi_fake_/);
    expect(paid.payment.provider_subscription).toBeUndefined();
    const started = new Date(paid.dates.started_at);
    expect(paid.dates.ending_at).toBe(new Date(Date.UTC(started.getUTCFullYear() + 1, started.getUTCMonth(), started.getUTCDate(), started.getUTCHours(), started.getUTCMinutes(), started.getUTCSeconds(), started.getUTCMilliseconds())).toISOString());
    // the event again changes nothing; its end is the producer's
    expect(await (await webhook(billing.paymentProvider().event(state.account, 'checkout.session.completed', { id: session.id, object: 'checkout.session', mode: 'payment', payment_status: 'paid', metadata: session.metadata }))).json()).toMatchObject({ received: true });
    expect((await sub(s.id)).status).toBe('active');
    const at = new Date(Date.now() + 400 * DAY).toISOString();
    expect((await ok('POST', `/subscriptions/${s.id}/ending`, { at })).dates.ending_at).toBe(at);
  });

  test('a lost event: the reconciliation reads its Checkout again', async () => {
    const s = await subscribe(P.annual, await app('Lost event app'));
    const { url } = await checkout(s.id);
    billing.paymentProvider().pay(url.split('/').pop(), { silent: true });
    expect((await sub(s.id)).status).toBe('pending_payment');
    const out = await billing.reconcile({ workspaceId: (await sub(s.id)).workspace_id });
    expect(out.changed).toContainEqual({ subscription: s.id, outcome: 'subscription active' });
    expect((await sub(s.id)).dates.ending_from).toBe('term');
  });

  test('a bank debit: processing, no second Checkout meanwhile; confirmed later, the subscription starts', async () => {
    const s = await subscribe(P.annual, await app('Debit app'));
    const { url } = await checkout(s.id);
    const session = billing.paymentProvider().sessions.get(url.split('/').pop());
    const object = (status) => ({ id: session.id, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: status, payment_intent: `pi_debit_${RUN}`, amount_total: 12000, currency: 'eur', metadata: session.metadata });
    await webhook(billing.paymentProvider().event(state.account, 'checkout.session.completed', object('unpaid')));
    expect((await sub(s.id))).toMatchObject({ status: 'pending_payment', payment: { status: 'processing', mode: 'payment' } });
    expect((await checkout(s.id)).status).toBe(409);
    await webhook(billing.paymentProvider().event(state.account, 'checkout.session.async_payment_succeeded', object('paid')));
    expect((await sub(s.id))).toMatchObject({ status: 'active', payment: { status: 'paid', payment_intent: `pi_debit_${RUN}` } });
  });

  test('a refused debit leaves it waiting, to be paid again', async () => {
    const s = await subscribe(P.annual, await app('Refused app'));
    const { url } = await checkout(s.id);
    const session = billing.paymentProvider().sessions.get(url.split('/').pop());
    await webhook(billing.paymentProvider().event(state.account, 'checkout.session.async_payment_failed', { id: session.id, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'unpaid', metadata: session.metadata }));
    expect((await sub(s.id))).toMatchObject({ status: 'pending_payment', payment: { status: 'failed' } });
    expect((await checkout(s.id)).status).toBe(200);
  });
});
