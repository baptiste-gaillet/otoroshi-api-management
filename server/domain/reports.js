// Usage reports, for the people who analyse the business of the APIs and prepare their billing: the
// calls of a period grouped by API, plan, application, team or subscription, split by month, week or
// day, compared with the period before, with what the usage pricing of their plans counts. In the
// console, the admin api and the command line; as a spreadsheet (.xlsx) or CSV.
//
// Read from the computed path — the rollups, and the calls not rolled up yet —, which is exhaustive:
// the reports count what the usage billing counts. The periods are in UTC, as the rollups.
// Not an invoice: the payment provider makes those — these are the quantities and the prices they
// come from.

import { adb, db } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { normalizeDraft } from './model.js';
import { deployedSnapshot } from './deployments.js';
import { rolledUntil } from './retention.js';
import { xlsx } from '../http/xlsx.js';

export const GROUPS = ['api', 'plan', 'application', 'team', 'subscription'];
export const SPLITS = ['none', 'month', 'week', 'day'];
export const PERIODS = ['this-month', 'last-month', 'this-quarter', 'last-quarter', 'this-year', 'last-year', 'last-30-days'];
const DAY = 86400e3;
const MAX_DAYS = 3700;

const utc = (y, m, d = 1) => new Date(Date.UTC(y, m, d));

// a named period, from its first instant to the first instant after it, in UTC
export function period(name, now = new Date()) {
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()];
  const q = Math.floor(m / 3) * 3;
  switch (name) {
    case 'this-month':
      return { from: utc(y, m), to: utc(y, m + 1) };
    case 'last-month':
      return { from: utc(y, m - 1), to: utc(y, m) };
    case 'this-quarter':
      return { from: utc(y, q), to: utc(y, q + 3) };
    case 'last-quarter':
      return { from: utc(y, q - 3), to: utc(y, q) };
    case 'this-year':
      return { from: utc(y, 0), to: utc(y + 1, 0) };
    case 'last-year':
      return { from: utc(y - 1, 0), to: utc(y, 0) };
    case 'last-30-days': {
      const today = utc(y, m, now.getUTCDate());
      return { from: new Date(today.getTime() - 29 * DAY), to: new Date(today.getTime() + DAY) };
    }
    default:
      throw badRequest(`period: one of ${PERIODS.join(', ')}`);
  }
}

const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// what a report asks for: a named period, or from and to (a date is its whole day)
export function reportRange({ period: name, from, to }, now = new Date()) {
  if (name) return period(name, now);
  const start = from ? new Date(from) : null;
  // to, a date: the day it names is in the report
  const end = to ? new Date(isDay(to) ? new Date(to).getTime() + DAY : to) : null;
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw badRequest('a period (period=last-month…), or from and to');
  if (end <= start) throw badRequest('to comes after from');
  if (end - start > MAX_DAYS * DAY) throw badRequest(`a report covers ${MAX_DAYS} days at most`);
  return { from: start, to: end };
}

const label = (split, t) => {
  const d = new Date(t);
  return split === 'month' ? d.toISOString().slice(0, 7) : d.toISOString().slice(0, 10);
};

// the buckets of a period, in order, the empty ones too
function bucketsOf(split, from, to) {
  if (split === 'none') return [];
  const out = [];
  let t = new Date(from);
  t = split === 'month' ? utc(t.getUTCFullYear(), t.getUTCMonth()) : utc(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  // a week starts on Monday, as date_trunc says
  if (split === 'week') t = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * DAY);
  while (t < to) {
    out.push(label(split, t));
    t = split === 'month' ? utc(t.getUTCFullYear(), t.getUTCMonth() + 1) : new Date(t.getTime() + (split === 'week' ? 7 : 1) * DAY);
  }
  return out;
}

// the period before: as many whole months when the period is whole months — October against
// September, a quarter against the one before —, as many days otherwise
export function before({ from, to }) {
  const months = (d) => d.getUTCFullYear() * 12 + d.getUTCMonth();
  const whole = (d) => d.getUTCDate() === 1 && d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  if (whole(from) && whole(to)) {
    const n = months(to) - months(from);
    return { from: utc(from.getUTCFullYear(), from.getUTCMonth() - n), to: from };
  }
  return { from: new Date(from.getTime() - (to - from)), to: from };
}

async function aiRolledUntil() {
  const [row] = await adb`select last_id from rollup_state where name = 'ai_usage'`;
  return Number(row?.last_id || 0);
}

const bucketOf = (split) => (split === 'none' ? adb`null::timestamp` : adb`date_trunc(${split}, at at time zone 'UTC')`);

// the calls of a range, by subscription and plan (and bucket): the rollups, and the calls not rolled
// up yet. success: below 400, as the usage billing counts it; served: below 500 and not a 429
async function counts({ workspaceId, from, to, split, apiId, planId, applicationIds, subscriptionId }) {
  const rolled = await rolledUntil();
  const apps = applicationIds ? `{${applicationIds.join(',')}}` : null;
  const where = adb`workspace_id = ${workspaceId}
    and (${apiId || null}::text is null or api_id = ${apiId || null})
    and (${planId || null}::text is null or plan_id = ${planId || null})
    and (${subscriptionId || null}::text is null or subscription_id = ${subscriptionId || null})
    and (${apps}::text[] is null or application_id = any(${apps}::text[]))`;
  return adb`select ${bucketOf(split)} as bucket, api_id, plan_id, subscription_id, application_id,
      sum(calls)::float8 as calls,
      coalesce(sum(calls) filter (where status_class between 100 and 399), 0)::float8 as success,
      (coalesce(sum(calls) filter (where status_class between 100 and 499), 0) - coalesce(sum(rate_limited), 0))::float8 as served,
      coalesce(sum(calls) filter (where status_class = 400), 0)::float8 as client_errors,
      (coalesce(sum(calls) filter (where status_class >= 500), 0) + coalesce(sum(errors) filter (where status_class < 400), 0))::float8 as server_errors,
      sum(bytes_in)::float8 as bytes_in, sum(bytes_out)::float8 as bytes_out, sum(duration_sum)::float8 as duration_sum
    from (
      select hour as at, nullif(api_id, '') as api_id, nullif(plan_id, '') as plan_id, nullif(subscription_id, '') as subscription_id,
        nullif(application_id, '') as application_id, status_class, calls, errors, rate_limited, bytes_in, bytes_out, duration_sum
      from call_rollups where hour >= ${from} and hour < ${to} and ${where}
      union all
      select at, api_id, plan_id, subscription_id, application_id, coalesce(status / 100 * 100, 0), 1, (status >= 400 or err)::int, (status = 429)::int,
        coalesce(bytes_in, 0), coalesce(bytes_out, 0), coalesce(duration_ms, 0)
      from calls where id > ${rolled} and at >= ${from} and at < ${to} and ${where}
    ) u group by 1, 2, 3, 4, 5`;
}

// the AI usage of a range, by subscription (and bucket)
async function aiCounts({ workspaceId, from, to, split, apiId, subscriptionId }) {
  const rolled = await aiRolledUntil();
  const where = adb`workspace_id = ${workspaceId}
    and (${apiId || null}::text is null or api_id = ${apiId || null})
    and (${subscriptionId || null}::text is null or subscription_id = ${subscriptionId || null})`;
  return adb`select ${bucketOf(split)} as bucket, api_id, subscription_id, sum(events)::float8 as ai_events, sum(input_tokens)::float8 as input_tokens,
      sum(output_tokens)::float8 as output_tokens, sum(cost_micro_usd)::float8 as cost_micro_usd
    from (
      select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, events, input_tokens, output_tokens, cost_micro_usd
      from ai_rollups where hour >= ${from} and hour < ${to} and ${where}
      union all
      select at, api_id, subscription_id, 1, coalesce(input_tokens, 0), coalesce(output_tokens, 0), coalesce(cost_micro_usd, 0)
      from ai_usage where id > ${rolled} and at >= ${from} and at < ${to} and ${where}
    ) u group by 1, 2, 3`;
}

// the catalogue the rows name: the apis, the plans as they run (the deployed snapshot, else the
// draft), the applications and their teams, the subscriptions
async function catalogue(workspaceId) {
  const apis = await db`select id, name, version, draft from apis where workspace_id = ${workspaceId}`;
  const plans = new Map();
  for (const a of apis) {
    const snap = await deployedSnapshot(a.id).catch(() => null);
    for (const p of normalizeDraft(snap?.content?.draft || a.draft).plans) plans.set(`${a.id}|${p.id}`, p);
  }
  const apps = await db`select id, name, team_id from applications where workspace_id = ${workspaceId}`;
  const teams = await db`select id, name from teams where workspace_id = ${workspaceId}`;
  const subs = await db`select id, api_id, plan_id, application_id from subscriptions where workspace_id = ${workspaceId}`;
  return {
    api: new Map(apis.map((a) => [a.id, a])),
    plan: plans,
    app: new Map(apps.map((a) => [a.id, a])),
    team: new Map(teams.map((t) => [t.id, t])),
    sub: new Map(subs.map((s) => [s.id, s])),
  };
}

const NUMBERS = ['calls', 'success', 'served', 'client_errors', 'server_errors', 'bytes_in', 'bytes_out', 'duration_sum', 'billed', 'ai_events', 'input_tokens', 'output_tokens', 'cost_micro_usd'];
const zero = () => ({ ...Object.fromEntries(NUMBERS.map((k) => [k, 0])), amounts: {} });
const add = (into, row) => {
  for (const k of NUMBERS) into[k] += Number(row[k] || 0);
  for (const [cur, v] of Object.entries(row.amounts || {})) into.amounts[cur] = (into.amounts[cur] || 0) + v;
};
const round = (v, n = 6) => Math.round(v * 10 ** n) / 10 ** n;
const rounded = (amounts) => Object.fromEntries(Object.entries(amounts || {}).map(([c, v]) => [c, round(v)]));

// the group a row of counts belongs to, and what it is called
function groupOf(by, r, cat) {
  const sub = r.subscription_id ? cat.sub.get(r.subscription_id) : null;
  const appId = r.application_id || sub?.application_id || null;
  const app = appId ? cat.app.get(appId) : null;
  const api = r.api_id ? cat.api.get(r.api_id) : null;
  const apiName = api ? `${api.name} ${api.version}` : r.api_id || '(not an API of this workspace)';
  const plan = r.api_id && r.plan_id ? cat.plan.get(`${r.api_id}|${r.plan_id}`) : null;
  const planName = plan?.name || r.plan_id || '(no plan)';
  const team = app?.team_id ? cat.team.get(app.team_id) : null;
  switch (by) {
    case 'api':
      return { key: r.api_id || '', ids: { api: r.api_id }, names: { api: apiName } };
    case 'plan':
      return { key: `${r.api_id}|${r.plan_id}`, ids: { api: r.api_id, plan: r.plan_id }, names: { api: apiName, plan: planName }, plan };
    case 'application':
      return { key: appId || '', ids: { application: appId }, names: { application: app?.name || appId || '(no application)', team: team?.name || (app ? '(no team)' : '') } };
    case 'team':
      return { key: app?.team_id || '', ids: { team: app?.team_id || null }, names: { team: team?.name || '(no team)' } };
    case 'subscription':
      return {
        key: r.subscription_id || `|${r.api_id}|${r.plan_id}|${appId}`,
        ids: { subscription: r.subscription_id, api: r.api_id, plan: r.plan_id, application: appId },
        names: { application: app?.name || appId || '(no application)', team: team?.name || '', api: apiName, plan: planName },
        plan,
      };
  }
}

// what the usage price of a plan counts of a row, and its amount
function priced(r, plan) {
  const usage = plan?.pricing?.kind === 'paid' && plan.pricing.usage?.enabled ? plan.pricing.usage : null;
  if (!usage) return { billed: 0, amounts: {} };
  const billed = Number((usage.counts === 'served' ? r.served : r.success) || 0);
  return { billed, amounts: { [plan.pricing.currency || 'EUR']: billed * (Number(usage.unitAmount) || 0) } };
}

const priceOf = (plan) => {
  if (!plan) return null;
  const paid = plan.pricing.kind === 'paid';
  const usage = paid && plan.pricing.usage?.enabled;
  return {
    kind: plan.pricing.kind,
    currency: plan.pricing.currency,
    amount: paid ? Number(plan.pricing.amount) || 0 : 0,
    // a plan with a term is paid once for it: its price is the price of the term
    interval: plan.term?.length ? 'term' : plan.pricing.interval,
    term: plan.term?.length ? { length: plan.term.length, unit: plan.term.unit } : null,
    unit_amount: usage ? Number(plan.pricing.usage.unitAmount) || 0 : null,
    counts: usage ? plan.pricing.usage.counts : null,
  };
};

async function grouped(input, cat, { from, to, split, by }) {
  // the AI usage names an api and a subscription only: not filtered by plan nor by application
  const noAi = input.planId || input.applicationIds;
  const [calls, ai] = await Promise.all([counts({ ...input, from, to, split }), noAi ? [] : aiCounts({ ...input, from, to, split })]);
  const groups = new Map();
  const groupFor = (r) => {
    const g = groupOf(by, r, cat);
    if (!groups.has(g.key)) groups.set(g.key, { ...g, ...zero(), buckets: {} });
    return groups.get(g.key);
  };
  const into = (g, r) => {
    add(g, r);
    if (r.bucket) add((g.buckets[label(split, r.bucket)] ??= zero()), r);
  };
  for (const r of calls) {
    const plan = r.api_id && r.plan_id ? cat.plan.get(`${r.api_id}|${r.plan_id}`) : null;
    into(groupFor(r), { ...r, ...priced(r, plan) });
  }
  // the AI usage of a subscription: its plan and its application are the subscription's
  for (const r of ai) {
    const sub = r.subscription_id ? cat.sub.get(r.subscription_id) : null;
    into(groupFor({ ...r, plan_id: sub?.plan_id || null, application_id: sub?.application_id || null }), r);
  }
  return groups;
}

function finish(g, buckets) {
  const { key, plan, duration_sum, cost_micro_usd, buckets: byBucket, ...rest } = g;
  const errors = rest.client_errors + rest.server_errors;
  return {
    ...rest,
    errors,
    error_rate: rest.calls ? errors / rest.calls : 0,
    avg_ms: rest.calls ? round(duration_sum / rest.calls, 1) : null,
    cost_usd: round(cost_micro_usd / 1e6),
    amounts: rounded(rest.amounts),
    ...(plan ? { price: priceOf(plan) } : {}),
    ...(buckets.length
      ? { buckets: Object.fromEntries(buckets.map((b) => [b, { calls: byBucket?.[b]?.calls || 0, billed: byBucket?.[b]?.billed || 0, amounts: rounded(byBucket?.[b]?.amounts) }])) }
      : {}),
  };
}

// the report: its rows, the most called first, their totals, the period before when asked
export async function usageReport({ workspaceId, range, by = 'api', split = 'none', compare = false, apiId = null, planId = null, applicationId = null, teamId = null, subscriptionId = null }) {
  if (!GROUPS.includes(by)) throw badRequest(`by: one of ${GROUPS.join(', ')}`);
  if (!SPLITS.includes(split)) throw badRequest(`split: one of ${SPLITS.join(', ')}`);
  const { from, to } = range;
  const cat = await catalogue(workspaceId);
  let applicationIds = applicationId ? [applicationId] : null;
  if (teamId) {
    const ofTeam = [...cat.app.values()].filter((a) => a.team_id === teamId).map((a) => a.id);
    applicationIds = applicationIds ? applicationIds.filter((id) => ofTeam.includes(id)) : ofTeam;
    // a team without applications: no call is its
    if (!applicationIds.length) applicationIds = ['-'];
  }
  const input = { workspaceId, apiId, planId, applicationIds, subscriptionId };
  const buckets = bucketsOf(split, from, to);
  const groups = await grouped(input, cat, { from, to, split, by });
  const previousRange = compare ? before(range) : null;
  const previous = previousRange ? await grouped(input, cat, { ...previousRange, split: 'none', by }) : null;
  const rows = [...groups.values()].map((g) => finish(g, buckets));
  // the groups of the period before that had calls and have none now
  if (previous) for (const [key, p] of previous) if (!groups.has(key)) rows.push(finish({ ...p, ...zero(), buckets: {} }, buckets));
  if (previous)
    for (const row of rows) {
      const p = previous.get(groupOf(by, { api_id: row.ids.api, plan_id: row.ids.plan, application_id: row.ids.application, subscription_id: row.ids.subscription }, cat).key);
      row.previous = { calls: p?.calls || 0, billed: p?.billed || 0 };
      row.change = row.previous.calls ? (row.calls - row.previous.calls) / row.previous.calls : null;
    }
  rows.sort((a, b) => b.calls - a.calls || (b.previous?.calls || 0) - (a.previous?.calls || 0) || JSON.stringify(a.names).localeCompare(JSON.stringify(b.names)));
  const totals = zero();
  for (const r of rows) add(totals, { ...r, cost_micro_usd: r.cost_usd * 1e6 });
  const currencies = [...new Set(rows.flatMap((r) => Object.keys(r.amounts)))].sort();
  return {
    by,
    split,
    period: { from: from.toISOString(), to: to.toISOString() },
    previous: previousRange ? { from: previousRange.from.toISOString(), to: previousRange.to.toISOString() } : null,
    filters: { api: apiId, plan: planId, application: applicationId, team: teamId, subscription: subscriptionId },
    buckets,
    currencies,
    ai: rows.some((r) => r.ai_events),
    rows,
    totals: {
      calls: totals.calls,
      success: totals.success,
      served: totals.served,
      client_errors: totals.client_errors,
      server_errors: totals.server_errors,
      errors: totals.client_errors + totals.server_errors,
      billed: totals.billed,
      bytes_in: totals.bytes_in,
      bytes_out: totals.bytes_out,
      ai_events: totals.ai_events,
      input_tokens: totals.input_tokens,
      output_tokens: totals.output_tokens,
      cost_usd: round(totals.cost_micro_usd / 1e6),
      amounts: rounded(totals.amounts),
      ...(previous ? { previous_calls: rows.reduce((s, r) => s + r.previous.calls, 0), previous_billed: rows.reduce((s, r) => s + r.previous.billed, 0) } : {}),
      ...(buckets.length ? { buckets: Object.fromEntries(buckets.map((b) => [b, rows.reduce((s, r) => s + r.buckets[b].calls, 0)])) } : {}),
    },
  };
}

// ---------------------------------------------------------------- as a table: the spreadsheet, the csv

const DIMS = {
  api: [['api', 'API']],
  plan: [['api', 'API'], ['plan', 'Plan']],
  application: [['application', 'Application'], ['team', 'Team']],
  team: [['team', 'Team']],
  subscription: [['application', 'Application'], ['team', 'Team'], ['api', 'API'], ['plan', 'Plan']],
};

// the columns of a report and its rows, as cells; the last row is the total
export function table(report) {
  const priced = ['plan', 'subscription'].includes(report.by);
  const columns = [
    ...DIMS[report.by].map(([k, header]) => ({ header, width: 30, value: (r) => r.names[k] ?? '' })),
    ...(report.by === 'subscription' ? [{ header: 'Subscription', width: 34, value: (r) => r.ids.subscription || '' }] : []),
    { header: 'Calls', format: 'int', value: (r) => r.calls },
    ...(report.previous
      ? [
          { header: 'Calls, period before', format: 'int', value: (r) => r.previous.calls },
          { header: 'Change', format: 'percent', value: (r) => r.change },
        ]
      : []),
    { header: 'Successful (< 400)', format: 'int', value: (r) => r.success },
    { header: 'Served (< 500, not 429)', format: 'int', value: (r) => r.served },
    { header: 'Client errors (4xx)', format: 'int', value: (r) => r.client_errors },
    { header: 'Server errors (5xx)', format: 'int', value: (r) => r.server_errors },
    { header: 'Error rate', format: 'percent', value: (r) => r.error_rate },
    { header: 'Average time (ms)', format: 'decimal', value: (r) => r.avg_ms },
    { header: 'Data in (bytes)', format: 'int', value: (r) => r.bytes_in },
    { header: 'Data out (bytes)', format: 'int', value: (r) => r.bytes_out },
    ...(report.ai
      ? [
          { header: 'AI calls', format: 'int', value: (r) => r.ai_events },
          { header: 'Input tokens', format: 'int', value: (r) => r.input_tokens },
          { header: 'Output tokens', format: 'int', value: (r) => r.output_tokens },
          { header: 'AI cost (USD)', format: 'decimal', value: (r) => r.cost_usd },
        ]
      : []),
    ...(priced
      ? [
          { header: 'Plan price', format: 'decimal', value: (r) => (r.price?.kind === 'paid' ? r.price.amount : null) },
          { header: 'Per', value: (r) => (r.price?.kind === 'paid' ? (r.price.term ? `${r.price.term.length} ${r.price.term.unit}${r.price.term.length > 1 ? 's' : ''}, once` : r.price.interval) : r.price ? 'free' : '') },
          { header: 'Price per call', format: 'decimal', value: (r) => r.price?.unit_amount },
          { header: 'Calls billed', value: (r) => r.price?.counts || '' },
        ]
      : []),
    { header: 'Billed calls', format: 'int', value: (r) => r.billed },
    ...report.currencies.map((c) => ({ header: `Usage amount (${c})`, format: 'decimal', value: (r) => r.amounts[c] ?? 0 })),
  ];
  const t = report.totals;
  const total = {
    names: Object.fromEntries(DIMS[report.by].map(([k], i) => [k, i ? '' : 'Total'])),
    ids: {},
    ...t,
    previous: { calls: t.previous_calls },
    change: t.previous_calls ? (t.calls - t.previous_calls) / t.previous_calls : null,
    error_rate: t.calls ? t.errors / t.calls : 0,
    avg_ms: null,
    price: null,
  };
  return { columns, rows: [...report.rows, total].map((r) => columns.map((c) => c.value(r))) };
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  // a text a spreadsheet would read as a formula stays a text
  const s = /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v);
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function csv(report) {
  const { columns, rows } = table(report);
  return [columns.map((c) => csvCell(c.header)), ...rows.map((r) => r.map(csvCell))].map((r) => r.join(',')).join('\r\n') + '\r\n';
}

export function spreadsheet(report, { workspace, by: who }) {
  const { columns, rows } = table(report);
  const sheets = [{ name: 'Report', columns, rows }];
  if (report.split !== 'none') {
    const dims = DIMS[report.by].map(([k, header]) => ({ header, width: 30, value: (r) => r.names[k] ?? '' }));
    const pivot = (name, format, value) => ({
      name,
      columns: [...dims, ...report.buckets.map((b) => ({ header: b, format })), { header: 'Total', format }],
      rows: report.rows.map((r) => [...dims.map((d) => d.value(r)), ...report.buckets.map((b) => value(r.buckets[b])), report.buckets.reduce((s, b) => s + value(r.buckets[b]), 0)]),
    });
    sheets.push(pivot(`Calls by ${report.split}`, 'int', (b) => b.calls));
    if (report.totals.billed) sheets.push(pivot(`Billed calls by ${report.split}`, 'int', (b) => b.billed));
    for (const c of report.currencies) sheets.push(pivot(`Amount ${c} by ${report.split}`, 'decimal', (b) => b.amounts[c] || 0));
  }
  sheets.push({
    name: 'About',
    columns: [{ header: 'What', width: 28 }, { header: 'Value', width: 90 }],
    rows: [
      ['Workspace', workspace],
      ['From (UTC)', new Date(report.period.from)],
      ['To (UTC, excluded)', new Date(report.period.to)],
      ...(report.previous ? [['Compared with', `${report.previous.from.slice(0, 10)} to ${report.previous.to.slice(0, 10)} (excluded)`]] : []),
      ['Grouped by', report.by],
      ['Split by', report.split],
      ...Object.entries(report.filters)
        .filter(([, v]) => v)
        .map(([k, v]) => [`Only the ${k}`, v]),
      ['Made', new Date()],
      ...(who ? [['By', who]] : []),
      ['How it counts', 'every call of the computed path of the ingester, as the usage billing counts it. Successful: a status below 400. Served: below 500, not a 429. Billed calls: what the usage price of a paid plan counts.'],
      ['Not an invoice', 'a usage amount is the billed calls at the price per call of their plan. Subscription prices, taxes and invoices are the payment provider’s.'],
    ],
  });
  return xlsx(sheets);
}
