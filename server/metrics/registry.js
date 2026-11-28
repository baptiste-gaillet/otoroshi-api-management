// A small metrics registry and its Prometheus text exposition (version 0.0.4, which the OpenTelemetry
// collector scrapes too). Labels take bounded values only: a kind, a state, an outcome — never an id
// of the catalogue, a person or a path.

const escapeLabel = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const escapeHelp = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const number = (v) => (v === Infinity ? '+Inf' : v === -Infinity ? '-Inf' : Number.isNaN(v) ? 'NaN' : String(v));
const series = (name, labels) => {
  const pairs = Object.entries(labels || {}).map(([k, v]) => `${k}="${escapeLabel(v ?? '')}"`);
  return pairs.length ? `${name}{${pairs.join(',')}}` : name;
};

export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

class Metric {
  constructor(type, name, help, labelNames = []) {
    Object.assign(this, { type, name, help, labelNames, values: new Map() });
  }
  entry(labels, init) {
    const given = Object.keys(labels);
    if (given.length !== this.labelNames.length || !this.labelNames.every((l) => l in labels)) throw new Error(`${this.name} takes the labels [${this.labelNames}], not [${given}]`);
    const key = this.labelNames.map((l) => String(labels[l])).join('\u0000');
    let e = this.values.get(key);
    if (!e) this.values.set(key, (e = { labels: Object.fromEntries(this.labelNames.map((l) => [l, labels[l]])), ...init() }));
    return e;
  }
  header() {
    return [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} ${this.type}`];
  }
  lines() {
    return [...this.values.values()].map((e) => `${series(this.name, e.labels)} ${number(e.value)}`);
  }
}

export class Counter extends Metric {
  constructor(name, help, labelNames) {
    super('counter', name, help, labelNames);
  }
  inc(labels = {}, by = 1) {
    this.entry(labels, () => ({ value: 0 })).value += by;
  }
  // a series exists from the start, at 0: the first error is an increase, not a new series
  init(...combinations) {
    for (const labels of combinations) this.inc(labels, 0);
    return this;
  }
}

export class Gauge extends Metric {
  constructor(name, help, labelNames) {
    super('gauge', name, help, labelNames);
  }
  set(labels, value) {
    if (typeof labels === 'number') [labels, value] = [{}, labels];
    this.entry(labels, () => ({ value: 0 })).value = value;
  }
  add(labels, by) {
    if (typeof labels === 'number') [labels, by] = [{}, labels];
    this.entry(labels, () => ({ value: 0 })).value += by;
  }
}

export class Histogram extends Metric {
  constructor(name, help, labelNames, buckets = DURATION_BUCKETS) {
    super('histogram', name, help, labelNames);
    this.buckets = buckets;
  }
  observe(labels, value) {
    if (typeof labels === 'number') [labels, value] = [{}, labels];
    const e = this.entry(labels, () => ({ counts: new Array(this.buckets.length).fill(0), sum: 0, count: 0 }));
    const i = this.buckets.findIndex((b) => value <= b);
    if (i >= 0) e.counts[i]++;
    e.sum += value;
    e.count++;
  }
  lines() {
    return [...this.values.values()].flatMap((e) => {
      let cumulated = 0;
      return [
        ...this.buckets.map((b, i) => `${series(`${this.name}_bucket`, { ...e.labels, le: number(b) })} ${(cumulated += e.counts[i])}`),
        `${series(`${this.name}_bucket`, { ...e.labels, le: '+Inf' })} ${e.count}`,
        `${series(`${this.name}_sum`, e.labels)} ${number(e.sum)}`,
        `${series(`${this.name}_count`, e.labels)} ${e.count}`,
      ];
    });
  }
}

// the families, in order; one without a series yet says nothing
export function render(metrics) {
  const out = [];
  for (const m of metrics) {
    const lines = m.lines();
    if (lines.length) out.push(...m.header(), ...lines);
  }
  return `${out.join('\n')}\n`;
}
