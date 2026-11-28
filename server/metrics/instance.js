// What this instance does, counted as it does it: the requests it serves, its calls to the gateway,
// the tasks it runs, the events it ingests, its background workers. Each instance has its own numbers:
// they are summed across instances. The state of the installation, which every instance reads the
// same, is in state.js.

import pkg from '../../package.json';
import { Counter, Gauge, Histogram } from './registry.js';

const STARTED = Date.now();
const seconds = (ms) => ms / 1000;

const info = new Gauge('apim_info', 'The version and the roles of this instance, always 1', ['version', 'roles']);
const processStart = new Gauge('process_start_time_seconds', 'When this instance started, in seconds since the epoch');
const processMemory = new Gauge('process_resident_memory_bytes', 'The resident memory of this instance');
const processCpu = new Counter('process_cpu_seconds_total', 'The CPU time this instance has spent, user and system');
const loopLag = new Gauge('apim_event_loop_lag_seconds', 'The longest delay of the event loop over the last 15 seconds: how long this instance answered nothing');

const httpRequests = new Counter('apim_http_requests_total', 'Requests answered by this instance', ['face', 'status']);
const httpDuration = new Histogram('apim_http_request_duration_seconds', 'Time to answer a request', ['face']);
const httpInFlight = new Gauge('apim_http_requests_in_flight', 'Requests being answered');

const gatewayRequests = new Counter('apim_gateway_requests_total', 'Calls of this instance to the admin api of Otoroshi', ['method', 'outcome']);
const gatewayDuration = new Histogram('apim_gateway_request_duration_seconds', 'Time the admin api of Otoroshi takes to answer', ['method']);

const taskRuns = new Counter('apim_task_runs_total', 'Runs of the tasks of the queue by this instance: done, retry (failed, to be tried again) or failed (given up)', ['kind', 'outcome']);
const taskDuration = new Histogram('apim_task_duration_seconds', 'Time a run of a task takes', ['kind']);

const ingestBatches = new Counter('apim_ingest_batches_total', 'Batches of events received on /ingest: stored, rejected (wrong token), invalid (unreadable) or error (not stored)', ['outcome']);
const ingestEvents = new Counter('apim_ingest_events_total', 'Events received in the batches stored, by what they are', ['type']);
const ingestUnattributed = new Counter('apim_ingest_unattributed_calls_total', 'Calls ingested that name no api the product knows');
const ingestDelay = new Histogram('apim_ingest_delay_seconds', 'Time between a call on the gateway and its ingestion', [], [1, 2.5, 5, 10, 30, 60, 300, 900, 3600]);

const deliveries = new Counter('apim_deliveries_total', 'What this instance sent out of the product: attempts of webhooks, emails, batches of the audit export', ['channel', 'outcome']);

const workerRuns = new Counter('apim_worker_runs_total', 'Runs of the background workers of this instance: ok, error, or skipped (another instance was running it)', ['worker', 'outcome']);
const workerInterval = new Gauge('apim_worker_interval_seconds', 'How often a background worker is due', ['worker']);
const workerLastSuccess = new Gauge('apim_worker_last_success_timestamp_seconds', 'When a background worker last ended without an error — when it was scheduled, until then', ['worker']);
const workerLastDuration = new Gauge('apim_worker_last_duration_seconds', 'How long the last run of a background worker took', ['worker']);
const workerRunning = new Gauge('apim_worker_running_seconds', 'For how long the current run of a background worker has been going on, 0 when none is', ['worker']);

export const instanceMetrics = [
  info, processStart, processMemory, processCpu, loopLag,
  httpRequests, httpDuration, httpInFlight,
  gatewayRequests, gatewayDuration,
  taskRuns, taskDuration,
  ingestBatches, ingestEvents, ingestUnattributed, ingestDelay,
  deliveries,
  workerRuns, workerInterval, workerLastSuccess, workerLastDuration, workerRunning,
];

const OK_ERROR = ['ok', 'error'];
deliveries.init(...['webhook', 'email', 'audit'].flatMap((channel) => OK_ERROR.map((outcome) => ({ channel, outcome }))));
gatewayRequests.init(...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].flatMap((method) => ['ok', 'refused', 'error', 'unreachable'].map((outcome) => ({ method, outcome }))));

// ---------------------------------------------------------------- http

// the face a path belongs to; the files of the interfaces and the calls of the try-it, whose time is
// the one of the api tried, are apart: they would hide the latency of the rest
export function faceOf(path) {
  if (path.startsWith('/ingest')) return 'ingest';
  if (path.startsWith('/api/')) return 'api';
  if (path.startsWith('/payments/')) return 'payments';
  if (path.startsWith('/backoffice/api/')) return 'console';
  if (/\/front\/api\/test(\/|$)/.test(path)) return 'try_it';
  if (path.includes('/front/api/')) return 'portal';
  return 'static';
}

export async function observeRequest(path, handle) {
  const face = faceOf(path);
  const started = performance.now();
  httpInFlight.add(1);
  let status = '5xx';
  try {
    const res = await handle();
    status = `${Math.floor((res?.status || 500) / 100)}xx`;
    return res;
  } finally {
    httpInFlight.add(-1);
    httpRequests.inc({ face, status });
    httpDuration.observe({ face }, seconds(performance.now() - started));
  }
}

// ---------------------------------------------------------------- the gateway

// the status it answered, 0 when it did not: refused is a 4xx — but 404, an entity that is not there —
export function observeGatewayCall(method, status, ms) {
  const outcome = !status ? 'unreachable' : status >= 500 ? 'error' : status >= 400 && status !== 404 ? 'refused' : 'ok';
  gatewayRequests.inc({ method, outcome });
  gatewayDuration.observe({ method }, seconds(ms));
}

// ---------------------------------------------------------------- tasks, ingestion, deliveries

export function knowTaskKind(kind) {
  taskRuns.init(...['done', 'retry', 'failed'].map((outcome) => ({ kind, outcome })));
}

export function observeTask(kind, outcome, ms) {
  taskRuns.inc({ kind, outcome });
  taskDuration.observe({ kind }, seconds(ms));
}

export const observeBatch = (outcome) => ingestBatches.inc({ outcome });

export function observeEvents({ received, calls, ai, security }, now = Date.now()) {
  const other = received - calls.length - ai.length - security.length;
  for (const [type, n] of [['call', calls.length], ['ai', ai.length], ['security', security.length], ['other', other]]) ingestEvents.inc({ type }, Math.max(n, 0));
  for (const c of calls) {
    if (!c.api_id) ingestUnattributed.inc();
    ingestDelay.observe(Math.max(0, seconds(now - new Date(c.at).getTime())));
  }
}

export const observeDelivery = (channel, ok) => deliveries.inc({ channel, outcome: ok ? 'ok' : 'error' });

// ---------------------------------------------------------------- background workers

const running = new Map();

// A background worker, every `everyMs`: its runs are counted, its errors logged — an error thrown, or
// the one `errorOf` reads in what it returns. A run that says `busy` found the previous one still
// going: it is none; `skipped`, that another instance was doing it.
export function worker(name, everyMs, fn, { firstMs = null, errorOf = (out) => out?.error } = {}) {
  workerRuns.init(...['ok', 'error', 'skipped'].map((outcome) => ({ worker: name, outcome })));
  workerInterval.set({ worker: name }, seconds(everyMs));
  workerLastSuccess.set({ worker: name }, seconds(Date.now()));
  const runs = new Set();
  running.set(name, runs);
  const run = async () => {
    const started = Date.now();
    runs.add(started);
    let out;
    let error = null;
    try {
      out = await fn();
      error = errorOf(out) || null;
    } catch (e) {
      error = e.message || String(e);
      console.error(`[apim] ${name} failed`, error);
    } finally {
      runs.delete(started);
    }
    if (out?.busy) return;
    workerRuns.inc({ worker: name, outcome: error ? 'error' : out?.skipped ? 'skipped' : 'ok' });
    workerLastDuration.set({ worker: name }, seconds(Date.now() - started));
    if (!error) workerLastSuccess.set({ worker: name }, seconds(Date.now()));
  };
  setInterval(run, everyMs);
  if (firstMs !== null) setTimeout(run, firstMs);
  return run;
}

// ---------------------------------------------------------------- the process

const LAG_TICK = 500;
const lags = [];
let lagTimer = null;

// from the start of the server: the ingester counts from 0, the loop is watched
export function watchInstance(roles) {
  info.set({ version: pkg.version, roles: roles.join(',') }, 1);
  processStart.set(seconds(STARTED));
  const faces = { ingester: ['ingest'], api: ['api', 'payments'], backoffice: ['console', 'static'], portal: ['portal', 'try_it', 'static'] };
  httpRequests.init(...[...new Set(roles.flatMap((r) => faces[r] || []))].flatMap((face) => ['2xx', '3xx', '4xx', '5xx'].map((status) => ({ face, status }))));
  if (roles.includes('ingester')) {
    ingestBatches.init(...['stored', 'rejected', 'invalid', 'error'].map((outcome) => ({ outcome })));
    ingestEvents.init(...['call', 'ai', 'security', 'other'].map((type) => ({ type })));
    ingestUnattributed.init({});
  }
  if (lagTimer) return;
  let expected = performance.now() + LAG_TICK;
  lagTimer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - expected));
    if (lags.length > 15000 / LAG_TICK) lags.shift();
    expected = now + LAG_TICK;
  }, LAG_TICK);
  lagTimer.unref?.();
}

let cpuSeen = 0;
// what is read when the metrics are
export function refreshInstance() {
  processMemory.set(process.memoryUsage.rss());
  const { user, system } = process.cpuUsage();
  const cpu = (user + system) / 1e6;
  processCpu.inc({}, Math.max(0, cpu - cpuSeen));
  cpuSeen = cpu;
  loopLag.set(seconds(lags.length ? Math.max(...lags) : 0));
  for (const [name, runs] of running) workerRunning.set({ worker: name }, runs.size ? seconds(Date.now() - Math.min(...runs)) : 0);
}
