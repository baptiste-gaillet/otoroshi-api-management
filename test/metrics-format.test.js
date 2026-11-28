// The metrics, without infrastructure: their text format, the face of a request, the background
// workers, and what is written about them — the documentation, the alerts and the dashboard name
// metrics and labels that exist, and every metric is documented.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { Counter, Gauge, Histogram, render } from '../server/metrics/registry.js';
import { faceOf, instanceMetrics, worker } from '../server/metrics/instance.js';
import { stateLabels } from '../server/metrics/state.js';

const read = (p) => readFileSync(join(import.meta.dir, '..', p), 'utf8');
const FILES = 'deploy/helm/otoroshi-api-management/files';

// name -> its labels, a histogram under its three series
const KNOWN = new Map(Object.entries(stateLabels));
for (const m of instanceMetrics) {
  if (m.type !== 'histogram') KNOWN.set(m.name, m.labelNames);
  else for (const [suffix, more] of [['_bucket', ['le']], ['_sum', []], ['_count', []]]) KNOWN.set(m.name + suffix, [...m.labelNames, ...more]);
}
const FAMILIES = [...instanceMetrics.map((m) => m.name), ...Object.keys(stateLabels)];
// the labels Prometheus and Kubernetes set on a target
const TARGET = ['namespace', 'instance', 'pod', 'job'];

describe('the text format', () => {
  test('families with their help and type, labels escaped, histograms cumulated', () => {
    const c = new Counter('a_total', 'A count\nof "things"', ['kind']).init({ kind: 'none' });
    c.inc({ kind: 'say "hi"\\\n' }, 2);
    const g = new Gauge('b', 'B');
    g.set(1.5);
    const h = new Histogram('c_seconds', 'C', ['face'], [0.1, 1]);
    for (const v of [0.05, 0.1, 0.5, 3]) h.observe({ face: 'api' }, v);
    expect(render([c, g, h, new Gauge('silent', 'no series, nothing said')])).toBe(
      [
        '# HELP a_total A count\\nof "things"',
        '# TYPE a_total counter',
        'a_total{kind="none"} 0',
        'a_total{kind="say \\"hi\\"\\\\\\n"} 2',
        '# HELP b B',
        '# TYPE b gauge',
        'b 1.5',
        '# HELP c_seconds C',
        '# TYPE c_seconds histogram',
        'c_seconds_bucket{face="api",le="0.1"} 2',
        'c_seconds_bucket{face="api",le="1"} 3',
        'c_seconds_bucket{face="api",le="+Inf"} 4',
        'c_seconds_sum{face="api"} 3.65',
        'c_seconds_count{face="api"} 4',
        '',
      ].join('\n')
    );
  });

  test('a series takes the labels of its family, all of them and no other', () => {
    const c = new Counter('d_total', 'D', ['kind']);
    expect(() => c.inc({})).toThrow('takes the labels');
    expect(() => c.inc({ kind: 'a', workspace: 'b' })).toThrow('takes the labels');
  });

  test('names as Prometheus wants them, no label it sets itself on a target', () => {
    for (const m of instanceMetrics) if (m.type === 'counter') expect(m.name).toEndWith('_total');
    for (const name of FAMILIES) expect(name).toMatch(/^(apim|process)_[a-z_]+$/);
    for (const [name, labels] of KNOWN) for (const l of labels) expect([name, l, TARGET.includes(l)]).toEqual([name, l, false]);
  });
});

describe('the face of a request', () => {
  test.each([
    ['/ingest', 'ingest'],
    ['/api/workspaces', 'api'],
    ['/payments/stripe/webhook', 'payments'],
    ['/backoffice/api/me', 'console'],
    ['/backoffice/assets/index.js', 'static'],
    ['/default/front/api/apis', 'portal'],
    ['/front/api/apis', 'portal'],
    ['/default/front/api/test', 'try_it'],
    ['/default/', 'static'],
  ])('%s is %s', (path, face) => expect(faceOf(path)).toBe(face));
});

describe('a background worker', () => {
  const runs = instanceMetrics.find((m) => m.name === 'apim_worker_runs_total');
  const last = instanceMetrics.find((m) => m.name === 'apim_worker_last_success_timestamp_seconds');
  const count = (name, outcome) => runs.entry({ worker: name, outcome }, () => ({ value: 0 })).value;

  test('its runs are counted by outcome; only a success moves its last success', async () => {
    let next;
    const run = worker('test', 3600000, () => next());
    const success = () => last.entry({ worker: 'test' }, () => ({ value: 0 })).value;
    expect(['ok', 'error', 'skipped'].map((o) => count('test', o))).toEqual([0, 0, 0]);
    const scheduled = success();
    await Bun.sleep(5);
    next = async () => ({ error: 'the database is down' });
    await run();
    next = async () => {
      throw new Error('broken');
    };
    const log = console.error;
    console.error = () => {};
    await run().finally(() => (console.error = log));
    // the previous run still going: not a run
    next = async () => ({ busy: true });
    await run();
    expect([['ok', 'error', 'skipped'].map((o) => count('test', o)), success()]).toEqual([[0, 2, 0], scheduled]);
    next = async () => ({ skipped: 'another runner holds the lock' });
    await run();
    next = async () => 3;
    await run();
    expect(['ok', 'error', 'skipped'].map((o) => count('test', o))).toEqual([1, 2, 1]);
    expect(success()).toBeGreaterThan(scheduled);
  });
});

// the selectors of a query: name -> the labels it filters on; and the labels it groups by
function selectors(expr) {
  const out = [...expr.matchAll(/\b((?:apim|process)_[a-z_]+)(?:\{([^}]*)\})?/g)].map((m) => [m[1], [...(m[2] || '').matchAll(/([a-z_]+)\s*(?:=~|!~|!=|=)/g)].map((l) => l[1])]);
  const grouped = [...expr.matchAll(/\b(?:by|on)\s*\(([^)]*)\)/g)].flatMap((m) => m[1].split(',').map((l) => l.trim()));
  return { out, grouped };
}

function check(where, expr) {
  const { out, grouped } = selectors(expr);
  expect([where, out.length > 0]).toEqual([where, true]);
  for (const [name, labels] of out) {
    expect([where, name, KNOWN.has(name)]).toEqual([where, name, true]);
    for (const l of labels) expect([where, name, l, [...KNOWN.get(name), ...TARGET].includes(l)]).toEqual([where, name, l, true]);
  }
  const all = [...out.flatMap(([name]) => KNOWN.get(name)), ...TARGET];
  for (const l of grouped) expect([where, l, all.includes(l)]).toEqual([where, l, true]);
  for (const [open, close] of ['()', '{}', '[]']) expect([where, expr.split(open).length]).toEqual([where, expr.split(close).length]);
  // the state of the installation is the same from every instance: never summed across them
  for (const m of expr.matchAll(/\bsum(?: by \([^)]*\))? \((apim_[a-z_]+)/g)) expect([where, m[1], m[1] in stateLabels]).toEqual([where, m[1], false]);
  for (const m of expr.matchAll(/\bsum(?: by \([^)]*\) )?\((apim_[a-z_]+)/g)) expect([where, m[1], m[1] in stateLabels]).toEqual([where, m[1], false]);
}

describe('the alerts', () => {
  const rules = YAML.parse(read(`${FILES}/alerts.yaml`)).groups.flatMap((g) => g.rules);

  test('each one queries metrics and labels that exist, and says what it is and what to do', () => {
    expect(rules.length).toBeGreaterThan(20);
    expect(new Set(rules.map((r) => r.alert)).size).toBe(rules.length);
    for (const r of rules) {
      check(r.alert, r.expr);
      expect([r.alert, ['critical', 'warning'].includes(r.labels.severity), !!r.for, !!r.annotations.summary, !!r.annotations.description]).toEqual([r.alert, true, true, true, true]);
      // a label an annotation shows is one the query keeps
      const { out, grouped } = selectors(r.expr);
      const kept = grouped.length ? grouped : out.flatMap(([name]) => KNOWN.get(name));
      for (const m of JSON.stringify(r.annotations).matchAll(/\$labels\.([a-z_]+)/g)) expect([r.alert, m[1], kept.includes(m[1])]).toEqual([r.alert, m[1], true]);
    }
  });

  test('the documentation lists them all', () => {
    const doc = read('documentation/docs/monitoring.mdx');
    for (const r of rules) expect([r.alert, doc.includes(`\`${r.alert}\` | ${r.labels.severity} |`)]).toEqual([r.alert, true]);
  });
});

describe('the dashboard', () => {
  const dashboard = JSON.parse(read(`${FILES}/dashboard.json`));

  test('its panels query metrics and labels that exist, none over another', () => {
    const panels = dashboard.panels.filter((p) => p.type !== 'row');
    expect(panels.length).toBeGreaterThan(30);
    expect(new Set(dashboard.panels.map((p) => p.id)).size).toBe(dashboard.panels.length);
    for (const p of panels) for (const t of p.targets) check(p.title, t.expr);
    const cells = new Set();
    for (const { title, gridPos: g } of dashboard.panels)
      for (let x = g.x; x < g.x + g.w; x++)
        for (let y = g.y; y < g.y + g.h; y++) {
          expect([title, x < 24, cells.has(`${x},${y}`)]).toEqual([title, true, false]);
          cells.add(`${x},${y}`);
        }
  });

  test('every metric of the product is on it, or in an alert', () => {
    const used = `${read(`${FILES}/dashboard.json`)}${read(`${FILES}/alerts.yaml`)}${read('documentation/docs/monitoring.mdx')}`;
    for (const name of FAMILIES) expect([name, used.includes(name)]).toEqual([name, true]);
  });
});

describe('the documentation of the metrics', () => {
  const doc = read('documentation/docs/monitoring.mdx');

  test('every metric has its line, with its labels', () => {
    for (const [name, labels] of [...instanceMetrics.map((m) => [m.name, m.labelNames]), ...Object.entries(stateLabels)]) {
      const line = doc.split('\n').find((l) => l.startsWith(`| \`${name}\` |`));
      expect([name, !!line]).toEqual([name, true]);
      for (const l of labels) expect([name, l, line.includes(`\`${l}\``)]).toEqual([name, l, true]);
    }
  });

  test('it names no metric that does not exist', () => {
    for (const m of doc.matchAll(/\b(apim_[a-z_]+)\b/g)) expect([m[1], KNOWN.has(m[1]) || FAMILIES.includes(m[1])]).toEqual([m[1], true]);
  });
});
