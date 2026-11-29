// Subscriptions: (application x plan) -> state + credentials. The approval workflow belongs entirely
// to the product: Otoroshi only carries `validation` as a label. A subscription is projected once it
// is effective (active, or suspended: its keys disabled) — a pending one, waiting for a producer or a
// payment, is not on the gateway at all.

import { db, newId } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { CREDENTIAL_KINDS, DEFAULT_REMINDERS, normalizeDraft, plansAreEquivalent, termEnd, termMs, termOf } from './model.js';
import { enqueue, registerTaskHandler, PermanentError } from './tasks.js';
import { currentDeployment, deployedSnapshot } from './deployments.js';
import { aclAllows, isTeamMember, userAclTags } from './identity.js';
import { oto } from '../otoroshi/client.js';
import { buildOtoroshiSubscription } from '../otoroshi/projection.js';
import { checkValues } from './metadata.js';
import { notify, notifyApiTeam } from './notifications.js';
import { requireUnmanaged } from './applications.js';
import { config } from '../config.js';
import { open, seal } from './secrets.js';

// expired: its end date passed — its keys disabled on the gateway, kept, until it is renewed or closed
export const OPEN_STATUSES = ['pending', 'pending_payment', 'active', 'suspended', 'expired'];
// the statuses a subscription is on the gateway in: active, the others with their keys disabled
export const PROJECTED_STATUSES = ['active', 'suspended', 'expired'];

export async function listSubscriptions(workspaceId, { apiId, applicationId, status, userId, planId } = {}) {
  return db`select s.*, a.name as api_name, a.version as api_version, a.slug as api_slug, app.name as application_name,
      app.team_id as application_team_id, t.name as team_name, u.email as requested_by_email,
      (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'client_id', c.client_id, 'kind', c.kind, 'status', c.status, 'shared', c.shared)), '[]')
         from credentials c where (c.subscription_id = s.id and c.kind <> 'alias')
           or (s.shares_credential and c.shared and c.application_id = s.application_id and c.status = 'active' and s.status in ('active', 'suspended', 'expired'))) as credentials_summary
    from subscriptions s join apis a on a.id = s.api_id join applications app on app.id = s.application_id
      join teams t on t.id = app.team_id left join users u on u.id = s.requested_by
    where s.workspace_id = ${workspaceId}
      and (${apiId || null}::text is null or s.api_id = ${apiId || null})
      and (${applicationId || null}::text is null or s.application_id = ${applicationId || null})
      and (${planId || null}::text is null or s.plan_id = ${planId || null})
      and (${status || null}::text is null or s.status = ${status || null})
      and (${userId || null}::text is null or exists (select 1 from team_members tm where tm.team_id = app.team_id and tm.user_id = ${userId || null}))
    order by s.created_at desc`;
}

export async function getSubscription(workspaceId, id) {
  const rows = await db`select s.*, a.name as api_name, a.version as api_version, app.name as application_name, app.team_id as application_team_id
    from subscriptions s join apis a on a.id = s.api_id join applications app on app.id = s.application_id
    where s.workspace_id = ${workspaceId} and s.id = ${id}`;
  if (!rows[0]) throw notFound('subscription not found');
  return rows[0];
}

// the secret of a credential is sealed at rest
const openCredential = (c) => c && { ...c, client_secret: open(c.client_secret) };

// the plans whose subscriptions can share the credential of their application: one client id and one
// secret for every API, each subscription calling through an alias key of its own on the gateway
export const SHARED_CREDENTIAL_KINDS = ['apikey'];

// the credentials a consumer calls a subscription with: its own keys, or, while it is on the gateway,
// the credential of its application it shares. Never its alias, which has no secret
export async function credentialsOf(subscriptionId) {
  const rows = await db`select c.*, case when c.shared then (select count(*)::int from subscriptions o
        where o.application_id = c.application_id and o.shares_credential and o.status = any(${'{' + PROJECTED_STATUSES.join(',') + '}'}::text[])) end as shared_with
    from credentials c, subscriptions s
    where s.id = ${subscriptionId}
      and ((c.subscription_id = s.id and c.kind <> 'alias')
        or (s.shares_credential and c.shared and c.application_id = s.application_id and s.status = any(${'{' + PROJECTED_STATUSES.join(',') + '}'}::text[])))
    order by c.created_at`;
  return rows.map(openCredential);
}

// the key the gateway counts the calls of a credential on: the alias of the subscription for the
// credential of its application, the credential itself otherwise
export async function countedKeyOf(sub, cred) {
  if (!cred.shared) return cred.client_id;
  return (await db`select client_id from credentials where subscription_id = ${sub.id} and kind = 'alias' and status = 'active' order by created_at desc limit 1`)[0]?.client_id || null;
}

// the credential of an application, as the gateway holds it: one active at most, its secret sealed
export async function recordSharedCredential(applicationId, key) {
  const info = { enabled: key.enabled, sharedCredential: key.sharedCredential || null };
  await db`update credentials set status = 'revoked', revoked_at = now()
    where application_id = ${applicationId} and shared and status = 'active' and client_id <> ${key.clientId}`;
  const found = (await db`select id from credentials where application_id = ${applicationId} and shared and client_id = ${key.clientId}`)[0];
  if (found) await db`update credentials set client_secret = ${seal(key.clientSecret)}, status = 'active', otoroshi = ${info}, revoked_at = null where id = ${found.id}`;
  else
    await db`insert into credentials (id, subscription_id, application_id, kind, client_id, client_secret, otoroshi, shared)
      values (${newId('cred')}, ${null}, ${applicationId}, 'apikey', ${key.clientId}, ${seal(key.clientSecret)}, ${info}, true)`;
}

// the subscriptions of an application that share its credential on an api: one at most, the
// credential naming one alias per api
async function sharesOn(applicationId, apiId, exceptId = null) {
  return (await db`select id from subscriptions where application_id = ${applicationId} and api_id = ${apiId} and shares_credential
    and status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[]) and id <> ${exceptId || ''}`).length > 0;
}

// the plans a consumer can subscribe to are those of the snapshot running on the gateway
export async function subscribablePlans(api) {
  const snap = await deployedSnapshot(api.id);
  if (!snap) return { snapshot: null, plans: [] };
  const draft = normalizeDraft(snap.content.draft);
  return { snapshot: snap, plans: draft.plans };
}

export async function findPlan(api, planId) {
  const { snapshot, plans } = await subscribablePlans(api);
  if (!snapshot) throw badRequest('this api is not deployed: there is nothing to subscribe to');
  const plan = plans.find((p) => p.id === planId);
  if (!plan) throw badRequest('unknown plan for the deployed version of this api');
  return { plan, snapshot };
}

function now() {
  return new Date().toISOString();
}

const DAY = 86400000;

// the reminders already due when an end date is set are not sent: the consumer learns the date then
export function remindersFor(endingAt, reminders = DEFAULT_REMINDERS, at = Date.now()) {
  return { for: endingAt, days: (reminders || []).filter((d) => new Date(endingAt).getTime() - d * DAY <= at) };
}

// a subscription starts: the term its plan gave it, when it has one, ends it — unless a producer
// set its end by hand while it was waiting
export function startDates(sub, at = now()) {
  const term = sub.request?.term;
  if (!term || sub.dates?.ending_at) return { started_at: at };
  const ending = termEnd(at, term);
  return { started_at: at, ending_at: ending, ending_from: 'term', reminded: remindersFor(ending, term.reminders, new Date(at).getTime()) };
}

// the gateway serves one consumer per client id and plan: two applications cannot subscribe to a
// token or certificate plan with the same client id
export async function clientIdTaken(apiId, planId, clientId, applicationId) {
  if (!clientId) return false;
  const rows = await db`select s.id from subscriptions s join applications a on a.id = s.application_id
    where s.api_id = ${apiId} and s.plan_id = ${planId} and a.client_id = ${clientId} and a.id <> ${applicationId}
      and s.status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[])`;
  return rows.length > 0;
}

export async function requestSubscription(ctx, workspaceId, input) {
  const { api_id, plan_id, application_id } = input;
  const api = (await db`select * from apis where id = ${api_id} and workspace_id = ${workspaceId}`)[0];
  if (!api) throw notFound('api not found');
  if (['deprecated', 'archived'].includes(api.lifecycle)) throw badRequest(`this api is ${api.lifecycle}: new subscriptions are closed`);
  const app = (await db`select * from applications where id = ${application_id} and workspace_id = ${workspaceId}`)[0];
  if (!app) throw notFound('application not found');
  const privileged = ctx.user?.is_admin || ctx.role === 'admin' || ctx.role === 'producer';
  if (!privileged && !(await isTeamMember(app.team_id, ctx.user.id))) throw forbidden('you are not a member of the team owning this application');
  const { plan } = await findPlan(api, plan_id);
  if (plan.status !== 'published') throw badRequest(`plan ${plan.name} is ${plan.status}: it does not accept subscriptions`);
  // a non subscribable plan is out of self-service: only a producer can put a consumer on it (a contract)
  if (!plan.subscribable && !privileged) throw badRequest(`plan ${plan.name} is not open to self-service subscription`);
  const tags = await userAclTags(ctx.user, workspaceId);
  if (!privileged && !aclAllows(plan.visibility, plan.acl, tags)) throw forbidden('this plan is not visible to you');
  if (plan.usageStatement?.enabled && plan.usageStatement?.required && !(input.usage || '').trim())
    throw badRequest('this plan asks you to describe your intended usage');
  if (plan.terms?.enabled && !input.terms_accepted) throw badRequest('you must accept the terms of use of this plan');
  if (['oauth2-remote', 'jwt', 'mtls'].includes(plan.auth.kind) && !app.client_id)
    throw badRequest(`a ${plan.auth.kind} plan identifies the consumer by its client_id: declare the expected client_id on the application first`);
  if (['oauth2-remote', 'jwt', 'mtls'].includes(plan.auth.kind) && (await clientIdTaken(api.id, plan.id, app.client_id, app.id)))
    throw conflict(`another application subscribed to ${plan.name} with the client_id ${app.client_id}: the gateway serves one consumer per client id and plan`);
  const dup = await db`select id from subscriptions where application_id = ${app.id} and api_id = ${api.id} and plan_id = ${plan.id}
    and status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[])`;
  if (dup.length) throw conflict('this application already has an open subscription to this plan');

  // the request form of the plan: the subscription-scoped fields asked to the requester
  const metadata = await checkValues(workspaceId, 'subscription', input.metadata || {}, { only: (f) => f.portal });
  const paid = plan.pricing?.kind === 'paid';
  // a paid plan is sold through the Stripe account the workspace linked
  if (paid && (config.payments.provider === 'off' || !(await db`select payments from workspaces where id = ${workspaceId}`)[0]?.payments?.account?.id))
    throw badRequest(`${plan.name} is a paid plan, and this portal does not sell its plans yet: its administrators link a Stripe account first`);
  let status = plan.validation === 'manual' ? 'pending' : paid ? 'pending_payment' : 'active';
  // the application calls every api with its credential: this subscription shares it, unless another
  // one of the application already does on this api — it then gets a key of its own
  const shares = !!app.shared_credential && SHARED_CREDENTIAL_KINDS.includes(plan.auth.kind) && !(await sharesOn(app.id, api.id));
  const id = newId('sub');
  const request = {
    usage: input.usage || '',
    terms_accepted: !!input.terms_accepted,
    terms_url: plan.terms?.enabled ? plan.terms.url || plan.terms.pageSlug || '' : '',
    accepted_at: input.terms_accepted ? now() : null,
    plan_name: plan.name,
    // the term of the plan as it was asked for: a later publication does not change it
    term: termOf(plan),
  };
  const dates = { created_at: now(), ...(status === 'active' ? { processed_at: now(), ...startDates({ request }) } : {}) };
  const rows = await db`insert into subscriptions (id, workspace_id, api_id, plan_id, application_id, auth_kind, status, request, dates,
      payment, projection, requested_by, metadata, shares_credential)
    values (${id}, ${workspaceId}, ${api.id}, ${plan.id}, ${app.id}, ${plan.auth.kind}, ${status}, ${request}, ${dates},
      ${paid ? { status: 'awaiting_payment', provider: plan.pricing.provider } : {}}, ${{ status: status === 'active' ? 'pending' : 'none' }},
      ${ctx.user?.id || null}, ${metadata}, ${shares}) returning *`;
  await audit(ctx, {
    action: 'subscription.request',
    workspaceId,
    entityKind: 'subscription',
    entityId: id,
    summary: `${app.name} requested ${api.name} ${api.version} / ${plan.name} (${status})`,
  });
  if (status === 'active') await enqueue('sync_subscription', { subscription_id: id }, { dedupeKey: `sub:${id}` });
  const created = (await db`select * from subscriptions where id = ${id}`)[0];
  if (status === 'pending') await notifyProducers(created, { kind: 'subscription.request', title: `${app.name} asks for ${plan.name}`, body: input.usage || '' });
  return created;
}

async function setStatus(ctx, sub, status, { review, datesPatch = {}, action, summary, payment } = {}) {
  const dates = { ...sub.dates, ...datesPatch };
  const rows = await db`update subscriptions set status = ${status}, dates = ${dates}, review = ${review ?? sub.review},
      payment = ${payment ?? sub.payment}, projection = ${{ ...sub.projection, status: 'pending' }}, updated_at = now()
    where id = ${sub.id} returning *`;
  await audit(ctx, { action, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary });
  await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  await notifyConsumer(sub, { kind: action, title: `${sub.request?.plan_name || 'Subscription'}: ${status.replace('_', ' ')}`, body: review?.message || '' });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0] || rows[0];
}

// the team owning the application sees what happens to its subscriptions (systematic)
async function notifyConsumer(sub, { kind, title, body = '', data = {} }) {
  const app = (await db`select team_id, name from applications where id = ${sub.application_id}`)[0];
  if (!app) return;
  await notify({ workspaceId: sub.workspace_id, teamId: app.team_id, face: 'portal', kind, title: `${app.name} — ${title}`, body, link: `/apps/${sub.application_id}`, data: { subscription_id: sub.id, ...data } });
}

// the producers of the api see what they have to decide: its team, or the administrators of the
// workspace for an api of no team
async function notifyProducers(sub, { kind, title, body = '', data = {} }) {
  const api = (await db`select team_id, name, version from apis where id = ${sub.api_id}`)[0];
  if (!api) return;
  await notifyApiTeam(api.team_id, { workspaceId: sub.workspace_id, face: 'console', kind, title: `${api.name} ${api.version} — ${title}`, body, link: `/subscriptions?open=${sub.id}`, data: { subscription_id: sub.id, ...data } });
}

export async function acceptSubscription(ctx, sub, { message = '' } = {}) {
  if (sub.status !== 'pending') throw badRequest(`a ${sub.status} subscription cannot be accepted`);
  // an end date set while pending runs from the acceptance: past already, the subscription expires
  if (sub.dates?.ending_at && new Date(sub.dates.ending_at).getTime() <= Date.now()) throw badRequest('its end date has passed: move it before accepting');
  const api = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const { plan } = await findPlan(api, sub.plan_id);
  const paid = plan.pricing?.kind === 'paid';
  return setStatus(ctx, sub, paid ? 'pending_payment' : 'active', {
    review: { decision: 'accepted', by: ctx.user?.email, at: now(), message },
    datesPatch: { processed_at: now(), ...(paid ? {} : startDates(sub)) },
    action: 'subscription.accept',
    summary: `subscription ${sub.id} accepted${message ? `: ${message}` : ''}`,
  });
}

export async function rejectSubscription(ctx, sub, { message = '' } = {}) {
  if (sub.status !== 'pending') throw badRequest(`a ${sub.status} subscription cannot be rejected`);
  return setStatus(ctx, sub, 'rejected', {
    review: { decision: 'rejected', by: ctx.user?.email, at: now(), message },
    datesPatch: { processed_at: now() },
    action: 'subscription.reject',
    summary: `subscription ${sub.id} rejected${message ? `: ${message}` : ''}`,
  });
}

export async function suspendSubscription(ctx, sub, { message = '' } = {}) {
  if (sub.status !== 'active') throw badRequest(`a ${sub.status} subscription cannot be suspended`);
  return setStatus(ctx, sub, 'suspended', {
    review: { ...sub.review, suspended_by: ctx.user?.email, suspension_message: message },
    datesPatch: { suspended_at: now() },
    action: 'subscription.suspend',
    summary: `subscription ${sub.id} suspended`,
  });
}

export async function resumeSubscription(ctx, sub) {
  if (sub.status !== 'suspended') throw badRequest(`a ${sub.status} subscription cannot be resumed`);
  return setStatus(ctx, sub, 'active', { datesPatch: { resumed_at: now() }, action: 'subscription.resume', summary: `subscription ${sub.id} resumed` });
}

// the end of a subscription, at a date a producer sets: past it, the subscription expires (its keys
// disabled). Moving the date forward, or removing it, renews an expired subscription with its keys.
export async function setEnding(ctx, sub, { at = null } = {}) {
  requireUnmanaged(ctx, sub, 'subscription');
  if (!['pending', 'active', 'suspended', 'expired'].includes(sub.status)) throw badRequest(`a ${sub.status} subscription has no end date to set`);
  const api = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const { plan } = await findPlan(api, sub.plan_id).catch(() => ({ plan: null }));
  // a plan paid once for its term has nothing at the payment provider to follow: its end is the producer's
  if (sub.payment?.provider_subscription || (isPaid(plan) && !sub.request?.term))
    throw badRequest('a paid subscription ends with its subscription at the payment provider: cancel it there, or close it');
  const ending = at ? new Date(at) : null;
  if (ending && isNaN(ending.getTime())) throw badRequest('the end date is not a date');
  const datesPatch = ending
    ? { ending_at: ending.toISOString(), ending_from: 'producer', reminded: remindersFor(ending.toISOString(), sub.request?.term?.reminders) }
    : { ending_at: null, ending_from: null, reminded: null };
  const past = ending && ending.getTime() <= Date.now();
  if (past && ['active', 'suspended'].includes(sub.status))
    return setStatus(ctx, sub, 'expired', { datesPatch: { ...datesPatch, expired_at: now() }, action: 'subscription.expire', summary: `subscription ${sub.id} expired: it ended on ${ending.toISOString()}` });
  if (!past && sub.status === 'expired')
    return setStatus(ctx, sub, 'active', {
      datesPatch: { ...datesPatch, renewed_at: now() },
      action: 'subscription.renew',
      summary: `subscription ${sub.id} renewed ${ending ? `until ${ending.toISOString()}` : 'without an end date'}`,
    });
  await db`update subscriptions set dates = ${{ ...sub.dates, ...datesPatch }}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.ending', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `subscription ${sub.id} ${ending ? `ends on ${ending.toISOString()}` : 'has no end date any more'}` });
  await notifyConsumer(sub, { kind: 'subscription.ending', title: ending ? `${sub.request?.plan_name || 'Subscription'}: ends on ${ending.toISOString().slice(0, 10)}` : `${sub.request?.plan_name || 'Subscription'}: no end date any more` });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// the subscriptions whose end date passed expire: run by the workers, every minute
export async function expirySweep() {
  const due = await db`select * from subscriptions where status in ('active', 'suspended')
    and dates->>'ending_at' is not null and (dates->>'ending_at')::timestamptz <= now()`;
  for (const sub of due) {
    const ws = (await db`select * from workspaces where id = ${sub.workspace_id}`)[0];
    await setStatus({ user: null, via: 'expiry', role: 'admin', workspace: ws, managedBy: sub.managed_by || null }, sub, 'expired', {
      datesPatch: { expired_at: now() },
      action: 'subscription.expire',
      summary: `subscription ${sub.id} expired: it ended on ${sub.dates.ending_at}`,
    });
  }
  return due.length;
}

// the consumer is told before the end: the days of the term of its plan, or a week and a day before
// an end set by hand. Several due at once, the closest one only
export async function reminderSweep() {
  const subs = await db`select * from subscriptions where status in ('active', 'suspended')
    and dates->>'ending_at' is not null and (dates->>'ending_at')::timestamptz > now()
    and (dates->>'ending_at')::timestamptz <= now() + interval '366 days'`;
  let sent = 0;
  for (const sub of subs) {
    const ending = sub.dates.ending_at;
    const reminders = sub.request?.term?.reminders || DEFAULT_REMINDERS;
    // an end date older than the reminders: they count from now on
    if (sub.dates.reminded?.for !== ending) {
      await db`update subscriptions set dates = dates || ${{ reminded: remindersFor(ending, reminders) }} where id = ${sub.id} and dates->>'ending_at' = ${ending}`;
      continue;
    }
    const done = sub.dates.reminded.days || [];
    const due = reminders.filter((d) => !done.includes(d) && new Date(ending).getTime() - d * DAY <= Date.now());
    if (!due.length) continue;
    // the end date may have moved since it was read: the reminder belongs to the one it was read with
    const marked = await db`update subscriptions set dates = dates || ${{ reminded: { for: ending, days: [...done, ...due] } }}
      where id = ${sub.id} and dates->>'ending_at' = ${ending} and status in ('active', 'suspended') returning id`;
    if (!marked.length) continue;
    const days = Math.max(1, Math.ceil((new Date(ending).getTime() - Date.now()) / DAY));
    const plan = sub.request?.plan_name || 'Subscription';
    await notifyConsumer(sub, {
      kind: 'subscription.expiring',
      title: `${plan}: ends on ${ending.slice(0, 10)}`,
      body: `In ${days} day${days > 1 ? 's' : ''}, its keys stop working.`,
      data: { ending_at: ending, days },
    });
    sent++;
  }
  return sent;
}

export async function closeSubscription(ctx, sub) {
  requireUnmanaged(ctx, sub, 'subscription');
  if (!OPEN_STATUSES.includes(sub.status)) throw badRequest(`a ${sub.status} subscription cannot be closed`);
  const closed = await setStatus(ctx, sub, 'closed', { datesPatch: { closed_at: now() }, action: 'subscription.close', summary: `subscription ${sub.id} closed` });
  // the provider stops charging: asynchronous, replayed until the provider answers
  if (sub.payment?.provider_subscription && sub.payment.status !== 'canceled') await enqueue('payment_cancel', { subscription_id: sub.id }, { dedupeKey: `payment:${sub.id}` });
  return closed;
}

const isPaid = (plan) => plan?.pricing?.kind === 'paid';

// what the payment provider says moves the subscription: paid, unpaid past its grace, cancelled.
// The payment state is merged; a status change goes through the same path as every other
export async function applyPayment(ctx, sub, { status = sub.status, payment = {}, datesPatch = {}, review, action, summary }) {
  const merged = { ...(sub.payment || {}), ...payment };
  if (status === sub.status) {
    await db`update subscriptions set payment = ${merged}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  return setStatus(ctx, sub, status, { payment: merged, datesPatch, review, action, summary });
}

// transfer to an equivalent plan (same auth mechanism). The key does not change, the
// subscription keeps its identity and its history. Works across versions.
// how the target plan compares to the current one. A transfer that degrades the conditions —
// lower limits, a higher price, other terms, fewer resources — is a change of contract.
export const DEGRADATION_LABELS = {
  rate: 'a lower rate limit',
  daily_quota: 'a lower daily quota',
  monthly_quota: 'a lower monthly quota',
  price: 'a higher price',
  terms: 'different terms of use',
  resources_limited: 'access limited to some resources',
  fewer_resources: 'fewer resources',
  term: 'a shorter term',
};

export function degradationCodes(from, to) {
  const out = [];
  const rate = (p) => (p.rateLimit?.enabled ? (p.rateLimit.calls || 0) / ((p.rateLimit.windowMs || 1000) / 1000) : Infinity);
  if (rate(to) < rate(from)) out.push('rate');
  const q = (v) => v || Infinity;
  if (q(to.quota?.daily) < q(from.quota?.daily)) out.push('daily_quota');
  if (q(to.quota?.monthly) < q(from.quota?.monthly)) out.push('monthly_quota');
  const price = (p) => (p.pricing?.kind === 'paid' ? Number(p.pricing.amount) || 0 : 0);
  if (price(to) > price(from)) out.push('price');
  const terms = (p) => (p.terms?.enabled ? p.terms.url || p.terms.pageSlug || 'terms' : '');
  if (terms(to) && terms(to) !== terms(from)) out.push('terms');
  const all = (p) => p.resourceFilter?.mode !== 'only';
  if (all(from) && !all(to)) out.push('resources_limited');
  else if (!all(from) && !all(to) && to.resourceFilter.resources.length < from.resourceFilter.resources.length) out.push('fewer_resources');
  // a term where there was none, or a shorter one: it starts again at the move
  if (termMs(termOf(to)) < termMs(termOf(from))) out.push('term');
  return out;
}

export function degradations(from, to) {
  return degradationCodes(from, to).map((c) => DEGRADATION_LABELS[c]);
}

async function resolveTransfer(sub, { plan_id, api_id }) {
  if (!['active', 'suspended'].includes(sub.status)) throw badRequest(`a ${sub.status} subscription cannot be transferred`);
  const fromApi = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const toApi = (await db`select * from apis where id = ${api_id || sub.api_id} and workspace_id = ${sub.workspace_id}`)[0];
  if (!toApi) throw notFound('target api not found');
  const { plans: fromPlans } = await subscribablePlans(fromApi);
  const fromPlan = fromPlans.find((p) => p.id === sub.plan_id) || { auth: { kind: sub.auth_kind }, name: sub.plan_id };
  const { plan: toPlan } = await findPlan(toApi, plan_id);
  if (toApi.id === sub.api_id && toPlan.id === sub.plan_id) throw badRequest('the subscription is already on this plan');
  if (!plansAreEquivalent(fromPlan, toPlan))
    throw badRequest(`plans are not equivalent: ${fromPlan.auth.kind} -> ${toPlan.auth.kind}. Changing the auth mechanism changes the credential: that is a new subscription, not a transfer`);
  if (toPlan.status !== 'published') throw badRequest(`target plan is ${toPlan.status}`);
  // paid once for its term: nothing at the payment provider to move, prorate or stop
  for (const p of [fromPlan, toPlan])
    if (isPaid(p) && termOf(p)) throw badRequest(`${p.name} is paid once for its term: a subscription does not move to it or from it — subscribe to it instead`);
  // the credential of the application names one subscription per api
  if (sub.shares_credential && toApi.id !== sub.api_id && (await sharesOn(sub.application_id, toApi.id, sub.id)))
    throw conflict(`the application already calls ${toApi.name} ${toApi.version} with its key, through another subscription: close that one first`);
  // from a free plan to a paid one: the move waits for its payment, through a Checkout, on the plan it leaves
  const needsPayment = isPaid(toPlan) && !isPaid(fromPlan);
  if (needsPayment && (config.payments.provider === 'off' || !(await db`select payments from workspaces where id = ${sub.workspace_id}`)[0]?.payments?.account?.id))
    throw badRequest(`${toPlan.name} is a paid plan, and this portal does not sell its plans yet: its administrators link a Stripe account first`);
  return { fromApi, toApi, fromPlan, toPlan, needsPayment, reasons: degradations(fromPlan, toPlan), reason_codes: degradationCodes(fromPlan, toPlan) };
}

// what is agreed is applied — but a move to a paid plan waits for the consumer to pay it: the
// subscription stays on its plan meanwhile, its key working
async function proceed(ctx, sub, t, consent = null) {
  if (!t.needsPayment) return applyTransfer(ctx, sub, t);
  const pt = { ...pending(ctx, t, 'awaiting_payment'), consent: consent || sub.pending_transfer?.consent || null };
  await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.transfer.payment', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} agreed, waiting for its payment` });
  await notifyConsumer(sub, { kind: 'subscription.transfer.payment', title: `move to ${t.toPlan.name}: pay to complete it`, body: 'Your subscription stays on its plan until the payment is done.' });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// the payment of a move to a paid plan is done: the move is applied, the provider already charging the new price
export async function completePaidTransfer(ctx, sub) {
  const pt = sub.pending_transfer;
  if (pt?.status !== 'awaiting_payment') throw badRequest('no move waits for a payment');
  const t = await resolveTransfer(sub, { plan_id: pt.to.plan_id, api_id: pt.to.api_id });
  return applyTransfer(ctx, sub, t, { followPayment: false });
}

async function applyTransfer(ctx, sub, t, { followPayment = true } = {}) {
  const { fromApi, toApi, fromPlan, toPlan } = t;
  const history = [
    ...(sub.history || []),
    { at: now(), by: ctx.user?.email, from: { api_id: sub.api_id, plan_id: sub.plan_id, plan_name: fromPlan.name }, to: { api_id: toApi.id, plan_id: toPlan.id, plan_name: toPlan.name }, consent: sub.pending_transfer?.consent || null },
  ];
  // the term of the plan it moves to starts at the move; a move to a plan of no term lifts the end the
  // term gave — not one a producer set
  const term = termOf(toPlan);
  const ending = term ? termEnd(now(), term) : null;
  const dates = term
    ? { ...sub.dates, ending_at: ending, ending_from: 'term', reminded: remindersFor(ending, term.reminders) }
    : sub.dates?.ending_from === 'term'
      ? { ...sub.dates, ending_at: null, ending_from: null, reminded: null }
      : sub.dates;
  await db`update subscriptions set api_id = ${toApi.id}, plan_id = ${toPlan.id}, history = ${history}, pending_transfer = null,
      request = ${{ ...sub.request, plan_name: toPlan.name, term }}, dates = ${dates}, projection = ${{ ...sub.projection, status: 'pending' }}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, {
    action: 'subscription.transfer',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `subscription ${sub.id} transferred from ${fromApi.name} ${fromApi.version}/${fromPlan.name} to ${toApi.name} ${toApi.version}/${toPlan.name}`,
  });
  await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  // the provider follows: the price of a paid plan changes, prorated; a free plan ends the payment
  if (followPayment && sub.payment?.provider_subscription && sub.payment.status !== 'canceled') {
    if (isPaid(toPlan)) await enqueue('payment_change_price', { subscription_id: sub.id, price_ref: toPlan.pricing.priceRef }, { dedupeKey: `payment:${sub.id}` });
    else await enqueue('payment_cancel', { subscription_id: sub.id }, { dedupeKey: `payment:${sub.id}` });
  }
  await notifyConsumer(sub, { kind: 'subscription.transfer', title: `moved to ${toPlan.name}`, body: `Your key does not change. ${t.reasons.length ? `Accepted changes: ${t.reasons.join(', ')}.` : ''}` });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

function pending(ctx, t, status, extra = {}) {
  return {
    status, // awaiting_consent | requested
    to: { api_id: t.toApi.id, plan_id: t.toPlan.id, plan_name: t.toPlan.name, api_name: `${t.toApi.name} ${t.toApi.version}` },
    from: { plan_name: t.fromPlan.name },
    reasons: t.reasons,
    reason_codes: t.reason_codes,
    by: ctx.user?.email,
    at: now(),
    ...extra,
  };
}

// A producer transfers: applied at once when nothing degrades, otherwise it waits for the
// consumer's consent. A consumer asks: the producer decides, the request carries the consent.
export async function transferSubscription(ctx, sub, { plan_id, api_id }, { initiator = 'producer' } = {}) {
  requireUnmanaged(ctx, sub, 'subscription');
  const t = await resolveTransfer(sub, { plan_id, api_id });
  if (initiator === 'consumer') {
    const pt = pending(ctx, t, 'requested', { consent: { by: ctx.user?.email, at: now() } });
    await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.request', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} requested by the consumer` });
    await notifyProducers(sub, { kind: 'subscription.transfer.request', title: `asks to move from ${t.fromPlan.name} to ${t.toPlan.name}` });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  if (t.reasons.length) {
    const pt = pending(ctx, t, 'awaiting_consent');
    await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.propose', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} proposed, waiting for the consumer's consent (${t.reasons.join(', ')})` });
    await notifyConsumer(sub, { kind: 'subscription.transfer.consent', title: `move to ${t.toPlan.name} needs your agreement`, body: `The new plan brings ${t.reasons.join(', ')}.`, data: { reasons: t.reasons } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  return proceed(ctx, sub, t);
}

// the consumer answers a proposal, or the producer answers a request
export async function answerTransfer(ctx, sub, { accept }, { side }) {
  const pt = sub.pending_transfer;
  if (!pt) throw badRequest('no transfer is waiting');
  // a move waiting for its payment is paid through a Checkout; either side can drop it
  if (pt.status === 'awaiting_payment' && accept) throw badRequest('this move waits for its payment: pay it, or drop it');
  if (side === 'consumer' && !['awaiting_consent', 'awaiting_payment'].includes(pt.status)) throw badRequest('this transfer waits for the producer, not for you');
  if (side === 'producer' && !['requested', 'awaiting_payment'].includes(pt.status)) throw badRequest('this transfer waits for the consumer');
  if (!accept) {
    await db`update subscriptions set pending_transfer = null, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.decline', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${pt.to.plan_name} declined by the ${side}` });
    if (side === 'consumer') await notifyProducers(sub, { kind: 'subscription.transfer.decline', title: `move to ${pt.to.plan_name} declined by the consumer` });
    else await notifyConsumer(sub, { kind: 'subscription.transfer.decline', title: `move to ${pt.to.plan_name} declined` });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  const t = await resolveTransfer(sub, { plan_id: pt.to.plan_id, api_id: pt.to.api_id });
  const consent = side === 'consumer' ? { by: ctx.user?.email, at: now(), reasons: t.reasons } : pt.consent;
  return proceed(ctx, { ...sub, pending_transfer: { ...pt, consent } }, t, consent);
}

// a new secret for a key of the subscription, or for the credential of its application it shares:
// every api the application calls with it takes the new one
export async function rotateCredential(ctx, sub, credentialId) {
  const cred = (await credentialsOf(sub.id)).find((c) => c.id === credentialId);
  if (!cred) throw notFound('credential not found');
  const key = await oto.getApikey(cred.client_id);
  if (!key) throw badRequest('the key does not exist on the gateway yet');
  const secret = [...crypto.getRandomValues(new Uint8Array(40))].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
  await oto.updateApikey({ ...key, clientSecret: secret });
  await db`update credentials set client_secret = ${seal(secret)}, rotated_at = now() where id = ${cred.id}`;
  await audit(ctx, {
    action: 'credential.rotate',
    workspaceId: sub.workspace_id,
    entityKind: cred.shared ? 'application' : 'subscription',
    entityId: cred.shared ? sub.application_id : sub.id,
    summary: cred.shared ? `secret of ${cred.client_id}, the key of the application, rotated: every api it calls takes the new one` : `secret of ${cred.client_id} rotated`,
  });
  return openCredential((await db`select * from credentials where id = ${cred.id}`)[0]);
}

// ---------------------------------------------------------------- projection (idempotent)

// a subscription that shares a credential is served while the credential is one and its alias
// names it: deleting the credential deletes its aliases
async function sharingServes(existing) {
  const refs = existing.token_refs || [];
  const shared = refs.find((r) => r.shared && r.apikey);
  const alias = refs.find((r) => !r.shared && r.apikey);
  if (!shared || !alias) return false;
  const [credential, key] = [await oto.getApikey(shared.apikey), await oto.getApikey(alias.apikey)];
  return !!credential?.sharedCredential && key?.apiRef?.credential === shared.apikey;
}

// the credential of a deleted application: no subscription takes it with it, not even the last one
registerTaskHandler('delete_shared_credential', async ({ client_id, application_id }) => {
  const key = await oto.getApikey(client_id);
  if (!key) return { deleted: false };
  if (key.sharedCredential?.owner !== application_id) throw new PermanentError(`${client_id} is not the credential of ${application_id} on the gateway: left alone`);
  await oto.deleteApikey(client_id);
  return { deleted: true };
});

// Otoroshi revokes the keys of a subscription with it: deleted on apikey and oauth2-local plans,
// disabled on the others (the plan would mint them again at the next call)
async function removeFromGateway(sub, existing) {
  if (existing) await oto.deleteSubscription(sub.id);
  await db`update credentials set status = 'revoked', revoked_at = now() where subscription_id = ${sub.id} and status = 'active'`;
}

// a subscription adopted from the gateway keeps what it had there: its name, its description, its tags,
// its other metadata, its payment, the dates the product does not know
function adoptedSubscription(entity, existing, sub) {
  const known = { processed_at: sub.dates?.processed_at, started_at: sub.dates?.started_at, paused_at: sub.dates?.suspended_at, ending_at: sub.dates?.ending_at, closed_at: sub.dates?.closed_at };
  const dates = { ...entity.dates };
  for (const [k, v] of Object.entries(known)) if (!v && existing.dates?.[k]) dates[k] = existing.dates[k];
  const { updated_at, ...metadata } = existing.metadata || {};
  return { ...entity, name: existing.name, description: existing.description, tags: existing.tags || [], payment_ref: existing.payment_ref || {}, metadata: { ...metadata, ...entity.metadata }, dates };
}

registerTaskHandler('sync_subscription', async ({ subscription_id }) => {
  const sub = (await db`select * from subscriptions where id = ${subscription_id}`)[0];
  // gone from the product — its application deleted, its person deleted — before its closing was
  // projected: gone from the gateway too, or its key would keep calling. Its id is the product's own
  if (!sub) {
    const existing = await oto.getSubscription(subscription_id);
    if (existing) await oto.deleteSubscription(subscription_id);
    return { removed: !!existing, deleted: true };
  }
  // the client certificates of its application follow the subscriptions to mtls plans
  if (sub.auth_kind === 'mtls')
    await enqueue('sync_application_certificates', { application_id: sub.application_id, workspace_id: sub.workspace_id }, { dedupeKey: `appcerts:${sub.application_id}` });
  const app = (await db`select * from applications where id = ${sub.application_id}`)[0];
  const wanted = PROJECTED_STATUSES.includes(sub.status);
  const setProjection = (p) => db`update subscriptions set projection = ${p}, updated_at = now() where id = ${sub.id}`;
  try {
    const existing = await oto.getSubscription(sub.id);
    if (!wanted) {
      await removeFromGateway(sub, existing);
      await setProjection({ status: existing ? 'removed' : 'none', synced_at: now() });
      return { removed: !!existing };
    }
    const dep = await currentDeployment(sub.api_id);
    if (!dep) {
      await setProjection({ ...sub.projection, status: 'waiting', error: 'the api is not deployed yet: the subscription will be projected at deployment' });
      throw new Error('api not deployed');
    }
    const entity = buildOtoroshiSubscription(sub, { application: app });
    // a subscription that shares the credential of its application asks for it at its creation: the
    // gateway makes it with the first one, then names it, and mints the alias of the subscription
    const fresh = sub.shares_credential ? [{ shared: true }] : [];
    let written;
    if (!existing) {
      written = await oto.createSubscription({ ...entity, token_refs: fresh });
    } else if ((existing.client_id || null) !== (entity.client_id || null)) {
      // the client id of a subscription never changes on the gateway: it is made again, the key of
      // the previous client id left disabled
      await oto.deleteSubscription(sub.id);
      written = await oto.createSubscription({ ...entity, token_refs: fresh, dates: { ...entity.dates, created_at: existing.dates?.created_at || entity.dates.created_at } });
    } else if (sub.shares_credential && (existing.api_ref !== entity.api_ref || !(await sharingServes(existing)))) {
      // nor does the api of a subscription that shares a credential, moved to another version; an
      // alias gone with its credential is made again the same way: the consumer keeps calling with
      // the credential of its application
      await oto.deleteSubscription(sub.id);
      written = await oto.createSubscription({ ...entity, token_refs: fresh, dates: { ...entity.dates, created_at: existing.dates?.created_at || entity.dates.created_at } });
    } else {
      entity.token_refs = existing.token_refs || [];
      entity.dates.created_at = existing.dates?.created_at || entity.dates.created_at;
      written = await oto.updateSubscription(sub.request?.adopted ? adoptedSubscription(entity, existing, sub) : entity);
    }
    const tokenRefs = written?.token_refs || entity.token_refs || [];
    if (CREDENTIAL_KINDS.includes(sub.auth_kind)) {
      // a subscription made again on the gateway (missing there) has new keys: the previous ones are gone
      const live = tokenRefs.filter((r) => !r.shared).map((r) => r.apikey).filter(Boolean);
      await db`update credentials set status = 'revoked', revoked_at = now()
        where subscription_id = ${sub.id} and status = 'active' and not (client_id = any(${'{' + live.map((x) => `"${x}"`).join(',') + '}'}::text[]))`;
      for (const ref of tokenRefs) {
        if (!ref.apikey) continue;
        const key = await oto.getApikey(ref.apikey);
        if (!key) continue;
        // the credential of the application, the same for each of its subscriptions that share it
        if (ref.shared) {
          // the product never disables it: its aliases follow their subscriptions
          if (key.enabled === false) await oto.updateApikey({ ...key, enabled: true });
          await recordSharedCredential(sub.application_id, { ...key, enabled: true });
          continue;
        }
        // the alias the gateway identifies the calls of the credential as, on this api: no secret of its own
        const alias = !!key.apiRef?.credential;
        const found = (await db`select id from credentials where subscription_id = ${sub.id} and client_id = ${key.clientId}`)[0];
        const otoInfo = { enabled: key.enabled, apiRef: key.apiRef, authorizations: key.authorizations };
        const secret = alias ? null : seal(key.clientSecret);
        if (found) {
          await db`update credentials set client_secret = ${secret}, status = 'active', otoroshi = ${otoInfo}, revoked_at = null where id = ${found.id}`;
        } else {
          await db`insert into credentials (id, subscription_id, application_id, kind, client_id, client_secret, otoroshi)
            values (${newId('cred')}, ${sub.id}, ${sub.application_id}, ${alias ? 'alias' : sub.auth_kind === 'oauth2-local' ? 'client_credentials' : 'apikey'},
              ${key.clientId}, ${secret}, ${otoInfo})`;
        }
      }
    }
    await setProjection({ status: 'synced', otoroshi_subscription_id: sub.id, token_refs: tokenRefs, synced_at: now(), error: null });
    return { synced: true, token_refs: tokenRefs };
  } catch (e) {
    if (e.message !== 'api not deployed') await setProjection({ ...sub.projection, status: 'error', error: e.message, synced_at: now() });
    if (e.status >= 400 && e.status < 500) throw new PermanentError(e.message);
    throw e;
  }
});

export async function setSubscriptionMetadata(ctx, sub, values) {
  const metadata = await checkValues(sub.workspace_id, 'subscription', { ...sub.metadata, ...values });
  await db`update subscriptions set metadata = ${metadata}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.metadata', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `metadata of ${sub.id} updated` });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

export async function resync(ctx, sub) {
  return enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
}
