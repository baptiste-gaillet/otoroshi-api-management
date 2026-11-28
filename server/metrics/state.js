// The state of the installation, read from its databases and its gateway when the metrics are: the
// queue, the drift, the deployments, the ingestion, what leaves the product. Every instance reads the
// same, whatever its roles — the queue is still seen when the instances that run it are down —: these
// are compared across instances (max), never summed.
//
// It is read by parts, each on its own: a part that fails or does not answer in time says so
// (apim_state_up) and gives nothing, rather than a number that is no longer true.

import { adb, db } from '../db/index.js';
import { taskKinds } from '../domain/tasks.js';
import { gatewaySettings, oto } from '../otoroshi/client.js';
import { Gauge } from './registry.js';

// under the ten seconds a scraper waits by default
const TIMEOUT_MS = 4000;
const GATEWAY_MS = 3500;
const CACHE_MS = 10000;
const PENDING_CAP = 1000000;

const epoch = (v) => (v ? new Date(v).getTime() / 1000 : null);
const num = (v) => (v === null || v === undefined ? null : Number(v));
// one sample per known value, at 0 when the rows have none
const filled = (rows, known, label, value = (r) => r.n) => {
  const got = new Map(rows.map((r) => [r[label], Number(value(r))]));
  return [...new Set([...known, ...got.keys()])].map((k) => [{ [label]: k }, got.get(k) ?? 0]);
};

const DEFS = {
  apim_database_up: ['1 when the database answers', ['database']],
  apim_database_latency_seconds: ['Time the database takes to answer the simplest query', ['database']],
  apim_gateway_up: ['1 when the admin api of Otoroshi answers the product'],
  apim_gateway_latency_seconds: ['Time the admin api of Otoroshi takes to answer the probe'],
  apim_tasks: ['Tasks of the queue not done: pending (never run), retrying (failed, to be tried again), running, failed (given up: an operator retries or dismisses it)', ['kind', 'state']],
  apim_tasks_oldest_seconds: ['Age of the oldest task in this state', ['state']],
  apim_api_deployments: ['APIs by the status of their last deployment', ['status']],
  apim_subscription_projections: ['Effective subscriptions by their state on the gateway: synced, pending, waiting (their api is not deployed), error', ['status']],
  apim_drift_entities: ['What the last drift detection saw: in_sync, drifted, missing from the gateway, unmanaged (an Api of the gateway the product does not manage)', ['kind', 'status']],
  apim_drift_last_run_timestamp_seconds: ['When the drift was last detected'],
  apim_drift_last_run_duration_seconds: ['How long the last drift detection took'],
  apim_drift_last_run_errors: ['What the last drift detection could not compare'],
  apim_ingest_last_call_timestamp_seconds: ['When the last call ingested was made on the gateway'],
  apim_rollup_pending_calls: ['Calls ingested, not rolled up yet'],
  apim_rollup_oldest_pending_seconds: ['Age of the oldest call not rolled up yet, 0 when none is'],
  apim_retention_last_run_timestamp_seconds: ['When the rollups and the retention last ran'],
  apim_retention_last_run_duration_seconds: ['How long the last rollups and retention took'],
  apim_webhook_deliveries: ['Deliveries of webhooks kept: pending (waiting for their next attempt) or failed (attempts spent, kept 30 days)', ['status']],
  apim_webhook_overdue_seconds: ['For how long the oldest delivery due has been waiting to be sent, 0 when none is'],
  apim_webhook_endpoints: ['Webhooks: ok, failing, stopped (turned off by the product), off (turned off by hand)', ['state']],
  apim_emails_last_day: ['Emails of the last 24 hours', ['status']],
  apim_audit_exporter_up: ['1 when the last delivery of the audit exporter succeeded', ['exporter', 'name']],
  apim_audit_exporter_lag_events: ['Events of the audit trail the exporter has not read yet', ['exporter', 'name']],
  apim_catalogs: ['Remote catalogs by their last sync: ok, failed, never, off', ['state']],
  apim_catalogs_overdue: ['Remote catalogs on whose sync is late by more than three intervals'],
  apim_dictionaries: ['Dictionaries refreshed from a url, by their last refresh: ok, error, never', ['state']],
  apim_payment_events_unprocessed: ['Events of the payment provider received, not handled yet'],
  apim_payment_usage_reports: ['Usage to push to the payment provider: pending, or failed (given up: not billed)', ['status']],
  apim_payment_usage_oldest_pending_seconds: ['Age of the oldest usage report not pushed yet, 0 when none is'],
  apim_state_up: ['1 when this part of the state of the installation could be read; its metrics are absent otherwise', ['part']],
  apim_state_duration_seconds: ['Time the last reading of this part took', ['part']],
};

const timed = async (fn) => {
  const started = performance.now();
  await fn();
  return (performance.now() - started) / 1000;
};
const setting = async (key) => (await db`select value from settings where key = ${key}`)[0]?.value || null;

// each part gives [metric, labels, value] samples; a null value is left out
const PARTS = {
  async tasks() {
    const rows = await db`select kind, case when status = 'pending' and attempts > 0 then 'retrying' else status end as state,
        count(*)::int as n, extract(epoch from now() - min(created_at)) as oldest
      from tasks where status in ('pending', 'running', 'failed') group by 1, 2`;
    const states = ['pending', 'retrying', 'running', 'failed'];
    const kinds = new Set([...taskKinds(), ...rows.map((r) => r.kind)]);
    const of = (kind, state) => rows.find((r) => r.kind === kind && r.state === state)?.n || 0;
    return [
      ...[...kinds].flatMap((kind) => states.map((state) => ['apim_tasks', { kind, state }, of(kind, state)])),
      ...states.map((state) => ['apim_tasks_oldest_seconds', { state }, Math.max(0, ...rows.filter((r) => r.state === state).map((r) => Number(r.oldest)))]),
    ];
  },
  async projection() {
    const deployments = await db`select status, count(*)::int as n from
      (select distinct on (api_id) api_id, status from api_deployments order by api_id, requested_at desc) d group by status`;
    const subs = await db`select coalesce(projection->>'status', 'pending') as status, count(*)::int as n from subscriptions
      where status in ('active', 'suspended', 'expired') group by 1`;
    return [
      ...filled(deployments, ['deployed', 'pending', 'failed'], 'status').map(([l, v]) => ['apim_api_deployments', l, v]),
      ...filled(subs, ['synced', 'pending', 'waiting', 'error'], 'status').map(([l, v]) => ['apim_subscription_projections', l, v]),
    ];
  },
  async drift() {
    const rows = await db`select entity_kind as kind, status, count(*)::int as n from drift_reports group by 1, 2`;
    const known = [...['api', 'subscription'].flatMap((kind) => ['in_sync', 'drifted', 'missing'].map((status) => ({ kind, status }))), { kind: 'gateway', status: 'unmanaged' }];
    const all = [...known, ...rows.filter((r) => !known.some((k) => k.kind === r.kind && k.status === r.status))];
    const run = await setting('drift.last_run');
    return [
      ...all.map(({ kind, status }) => ['apim_drift_entities', { kind, status }, rows.find((r) => r.kind === kind && r.status === status)?.n || 0]),
      ['apim_drift_last_run_timestamp_seconds', {}, epoch(run?.at)],
      ['apim_drift_last_run_duration_seconds', {}, run ? num(run.durationMs) / 1000 : null],
      ['apim_drift_last_run_errors', {}, run ? (run.errors || []).length : null],
    ];
  },
  async ingestion() {
    const [{ last }] = await adb`select max(at) as last from calls`;
    const [state] = await adb`select last_id from rollup_state where name = 'calls'`;
    const until = Number(state?.last_id || 0);
    const [{ n }] = await adb`select count(*)::int as n from (select 1 from calls where id > ${until} limit ${PENDING_CAP}) p`;
    const [oldest] = await adb`select extract(epoch from now() - at) as age from calls where id > ${until} order by id limit 1`;
    const run = await setting('ingest.last_run');
    return [
      ['apim_ingest_last_call_timestamp_seconds', {}, epoch(last)],
      ['apim_rollup_pending_calls', {}, n],
      ['apim_rollup_oldest_pending_seconds', {}, Math.max(0, Number(oldest?.age || 0))],
      ['apim_retention_last_run_timestamp_seconds', {}, epoch(run?.at)],
      ['apim_retention_last_run_duration_seconds', {}, run ? num(run.ms) / 1000 : null],
    ];
  },
  async deliveries() {
    const hooks = await db`select status, count(*)::int as n from webhook_deliveries where status in ('pending', 'failed') group by 1`;
    const [{ overdue }] = await db`select extract(epoch from now() - min(d.next_at)) as overdue from webhook_deliveries d
      join webhook_endpoints e on e.id = d.endpoint_id where d.status = 'pending' and d.next_at <= now() and e.enabled`;
    const endpoints = await db`select case when enabled and failing_since is null then 'ok' when enabled then 'failing'
        when coalesce(disabled_reason, 'turned off') = 'turned off' then 'off' else 'stopped' end as state, count(*)::int as n from webhook_endpoints group by 1`;
    const emails = await db`select status, count(*)::int as n from email_deliveries where created_at > now() - interval '1 day' group by 1`;
    const exporters = await db`select id, name, last_error, greatest(coalesce((select max(id) from audit_events), 0) - cursor, 0) as lag from audit_exporters where enabled`;
    return [
      ...filled(hooks, ['pending', 'failed'], 'status').map(([l, v]) => ['apim_webhook_deliveries', l, v]),
      ['apim_webhook_overdue_seconds', {}, Math.max(0, Number(overdue || 0))],
      ...filled(endpoints, ['ok', 'failing', 'stopped', 'off'], 'state').map(([l, v]) => ['apim_webhook_endpoints', l, v]),
      ...filled(emails, ['sent', 'failed'], 'status').map(([l, v]) => ['apim_emails_last_day', l, v]),
      ...exporters.flatMap((e) => [
        ['apim_audit_exporter_up', { exporter: e.id, name: e.name }, e.last_error ? 0 : 1],
        ['apim_audit_exporter_lag_events', { exporter: e.id, name: e.name }, Number(e.lag)],
      ]),
    ];
  },
  async sources() {
    const catalogs = await db`select case when not enabled then 'off' when last_sync is null then 'never' when (last_sync->>'ok')::boolean then 'ok' else 'failed' end as state,
      count(*)::int as n from remote_catalogs group by 1`;
    const [{ late }] = await db`select count(*)::int as late from remote_catalogs
      where enabled and coalesce(last_sync_at, created_at) < now() - make_interval(secs => 3 * interval_seconds)`;
    const dictionaries = await db`select coalesce(refreshed->>'status', 'never') as state, count(*)::int as n from dictionaries where source->>'kind' = 'url' group by 1`;
    return [
      ...filled(catalogs, ['ok', 'failed', 'never', 'off'], 'state').map(([l, v]) => ['apim_catalogs', l, v]),
      ['apim_catalogs_overdue', {}, late],
      ...filled(dictionaries, ['ok', 'error', 'never'], 'state').map(([l, v]) => ['apim_dictionaries', l, v]),
    ];
  },
  async payments() {
    const [{ n }] = await db`select count(*)::int as n from payment_events where processed_at is null`;
    const reports = await db`select status, count(*)::int as n from usage_reports where status in ('pending', 'failed') group by 1`;
    const [{ age }] = await db`select extract(epoch from now() - min(created_at)) as age from usage_reports where status = 'pending'`;
    return [
      ['apim_payment_events_unprocessed', {}, n],
      ...filled(reports, ['pending', 'failed'], 'status').map(([l, v]) => ['apim_payment_usage_reports', l, v]),
      ['apim_payment_usage_oldest_pending_seconds', {}, Math.max(0, Number(age || 0))],
    ];
  },
};

// the probes: what does not answer is down, which is what they say
const database = (name, client) => async () => [
  ['apim_database_latency_seconds', { database: name }, await timed(() => client`select 1`)],
  ['apim_database_up', { database: name }, 1],
];
const PROBES = {
  database_app: { read: database('app', db), down: [['apim_database_up', { database: 'app' }, 0]] },
  database_analytics: { read: database('analytics', adb), down: [['apim_database_up', { database: 'analytics' }, 0]] },
  // its settings are in the database: without them the gateway is unknown, not down
  gateway: {
    read: async () => {
      await gatewaySettings();
      const h = await Promise.race([oto.health(), Bun.sleep(GATEWAY_MS).then(() => ({ ok: false }))]);
      return [['apim_gateway_up', {}, h.ok ? 1 : 0], ['apim_gateway_latency_seconds', {}, h.ok ? h.latencyMs / 1000 : null]];
    },
    timeoutMs: GATEWAY_MS + 500,
    down: [],
  },
};

const pending = new Set();

// one part: its samples, or none when it fails or is late. A reading still going on is not started
// again: a database that hangs is asked once
async function read(part, fn, { timeoutMs = TIMEOUT_MS, down = [] } = {}) {
  const started = performance.now();
  const took = () => ['apim_state_duration_seconds', { part }, (performance.now() - started) / 1000];
  const failed = () => [...down, ['apim_state_up', { part }, 0], took()];
  if (pending.has(part)) return failed();
  pending.add(part);
  const reading = Promise.resolve().then(fn);
  reading.catch(() => null).finally(() => pending.delete(part));
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)));
  try {
    return [...(await Promise.race([reading, late])), ['apim_state_up', { part }, 1], took()];
  } catch (e) {
    return failed();
  } finally {
    clearTimeout(timer);
  }
}

let cached = null;

// the families of the state, read at most every ten seconds whatever the scrapers
export async function stateMetrics({ maxAgeMs = CACHE_MS } = {}) {
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.metrics;
  const metrics = (async () => {
    const samples = (
      await Promise.all([...Object.entries(PROBES).map(([part, p]) => read(part, p.read, p)), ...Object.entries(PARTS).map(([part, fn]) => read(part, fn))])
    ).flat();
    const families = Object.entries(DEFS).map(([name, [help, labels]]) => [name, new Gauge(name, help, labels || [])]);
    const byName = new Map(families);
    for (const [name, labels, value] of samples) if (value !== null && Number.isFinite(value)) byName.get(name).set(labels, value);
    return [...byName.values()];
  })();
  cached = { at: Date.now(), metrics };
  return metrics;
}

export const stateLabels = Object.fromEntries(Object.entries(DEFS).map(([name, [, labels]]) => [name, labels || []]));
export const stateParts = [...Object.keys(PROBES), ...Object.keys(PARTS)];
