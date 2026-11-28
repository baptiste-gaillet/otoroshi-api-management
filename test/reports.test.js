// Usage reports, against the databases of the stack: the calls of a period grouped, split, compared,
// counted as the usage billing counts them, priced by their plans; and their spreadsheet and CSV,
// opened as a spreadsheet would.
//
// Needs the docker stack (mise run up). Its rollups are written by hand, in a workspace of its own.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'reports-test-token';

const { start } = await import('../server/main.js');
const { adb, db } = await import('../server/db/index.js');
const { period, reportRange } = await import('../server/domain/reports.js');

const RUN = Date.now().toString(36);
const WS = `reports-${RUN}`;
const state = {};
let server;

async function call(method, path, body, { raw = false } = {}) {
  const res = await fetch(`http://localhost:${config.port}/api${path}`, {
    method,
    headers: { authorization: 'Bearer reports-test-token', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}
const ws = (p) => `/workspaces/${WS}${p}`;
const report = (q) => call('GET', ws(`/reports/usage?${new URLSearchParams(q)}`));

const plan = (id, name, pricing) => ({ id, name, status: 'published', auth: { kind: 'apikey' }, pricing });
const PAID = { kind: 'paid', amount: 49, currency: 'EUR', interval: 'month', priceRef: 'price_x', usage: { enabled: true, priceRef: 'price_u', meterEventName: 'calls', counts: 'success', unitAmount: 0.01 } };
const SERVED = { ...PAID, currency: 'USD', usage: { ...PAID.usage, counts: 'served', unitAmount: 0.5 } };

// a row of rollups: an hour, what it names, the calls of a status class
const rollup = (hour, { api, plan: planId, sub = '', app = '', status = 200, calls, errors = 0, rateLimited = 0, ms = 10 }) => ({
  hour: new Date(hour),
  workspace_id: state.wsId,
  api_id: api,
  plan_id: planId,
  subscription_id: sub,
  application_id: app,
  method: 'GET',
  path: '/x',
  status_class: status,
  calls,
  errors,
  rate_limited: rateLimited,
  duration_sum: calls * ms,
  overhead_sum: 0,
  bytes_in: calls * 10,
  bytes_out: calls * 100,
  durations: {},
});

beforeAll(async () => {
  server = await start();
  state.wsId = (await call('POST', '/workspaces', { name: `Reports ${RUN}`, slug: WS })).id;
  const teamA = await call('POST', ws('/teams'), { name: 'Fleet' });
  const teamB = await call('POST', ws('/teams'), { name: 'Harbour' });
  state.teamA = teamA.id;
  state.books = (await call('POST', ws('/apis'), { name: 'Books', version: '1.0.0', draft: { plans: [plan('plan_gold', 'Gold', PAID), plan('plan_free', 'Free', { kind: 'free' })] } })).id;
  state.maps = (await call('POST', ws('/apis'), { name: 'Maps', version: '2.0.0', draft: { plans: [plan('plan_metered', 'Metered', SERVED)] } })).id;
  state.ships = (await call('POST', ws('/applications'), { name: 'Ships', team_id: teamA.id })).id;
  state.docks = (await call('POST', ws('/applications'), { name: 'Docks', team_id: teamB.id })).id;
  const { books, maps, ships, docks } = state;
  await adb`insert into call_rollups ${adb([
    // September: Ships on Gold, 100 calls, 10 of them 4xx (2 of those 429), 5 5xx
    rollup('2026-09-03T10:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, calls: 85 }),
    rollup('2026-09-03T10:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, status: 400, calls: 10, errors: 10, rateLimited: 2 }),
    rollup('2026-09-03T10:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, status: 500, calls: 5, errors: 5 }),
    // October: Ships on Gold 40, Docks on Free 30, Docks on Metered 20 (4 of them 429), a call of no application
    rollup('2026-10-15T00:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, calls: 40 }),
    rollup('2026-10-20T08:00:00Z', { api: books, plan: 'plan_free', sub: 'sub_docks_free', app: docks, calls: 30 }),
    rollup('2026-10-31T23:00:00Z', { api: maps, plan: 'plan_metered', sub: 'sub_docks_metered', app: docks, calls: 16 }),
    rollup('2026-10-31T23:00:00Z', { api: maps, plan: 'plan_metered', sub: 'sub_docks_metered', app: docks, status: 400, calls: 4, errors: 4, rateLimited: 4 }),
    rollup('2026-10-02T12:00:00Z', { api: maps, plan: '', calls: 7 }),
    // the period before (July and August): Ships on Gold, 50
    rollup('2026-08-10T00:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, calls: 50 }),
    // out of every period asked: November the 1st, and another workspace
    rollup('2026-11-01T00:00:00Z', { api: books, plan: 'plan_gold', sub: 'sub_ships_gold', app: ships, calls: 1000 }),
    { ...rollup('2026-10-10T00:00:00Z', { api: books, plan: 'plan_gold', calls: 1000 }), workspace_id: 'ws_someone_else' },
  ])}`;
});

afterAll(async () => {
  await adb`delete from call_rollups where workspace_id in (${state.wsId}, 'ws_someone_else') and api_id in (${state.books}, ${state.maps})`;
  try {
    for (const id of [state.books, state.maps]) await call('DELETE', ws(`/apis/${id}`));
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

const SEPT_OCT = { from: '2026-09-01', to: '2026-10-31' };
const byName = (r, k) => Object.fromEntries(r.rows.map((x) => [x.names[k], x]));

describe('a period', () => {
  test('named, in UTC, from its first instant to the first after it', () => {
    const now = new Date('2026-11-28T15:00:00Z');
    expect(period('last-month', now)).toEqual({ from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-11-01T00:00:00Z') });
    expect(period('this-quarter', now)).toEqual({ from: new Date('2026-10-01T00:00:00Z'), to: new Date('2027-01-01T00:00:00Z') });
    expect(period('last-quarter', now)).toEqual({ from: new Date('2026-07-01T00:00:00Z'), to: new Date('2026-10-01T00:00:00Z') });
    expect(period('last-year', now)).toEqual({ from: new Date('2025-01-01T00:00:00Z'), to: new Date('2026-01-01T00:00:00Z') });
    expect(period('last-month', new Date('2026-01-15T00:00:00Z'))).toEqual({ from: new Date('2025-12-01T00:00:00Z'), to: new Date('2026-01-01T00:00:00Z') });
    expect(period('last-30-days', now)).toEqual({ from: new Date('2026-10-30T00:00:00Z'), to: new Date('2026-11-29T00:00:00Z') });
  });

  test('or from and to: a date is its whole day', () => {
    expect(reportRange(SEPT_OCT)).toEqual({ from: new Date('2026-09-01T00:00:00Z'), to: new Date('2026-11-01T00:00:00Z') });
    expect(() => reportRange({ from: '2026-10-01', to: '2026-09-01' })).toThrow(/after/);
    expect(() => reportRange({})).toThrow(/period/);
  });
});

describe('a usage report', () => {
  test('by API: the calls of the period, counted as the billing counts them, the other workspaces left out', async () => {
    const r = await report({ ...SEPT_OCT, by: 'api' });
    const books = byName(r, 'api')['Books 1.0.0'];
    expect(books).toMatchObject({ calls: 170, success: 155, served: 163, client_errors: 10, server_errors: 5, errors: 15, bytes_in: 1700, bytes_out: 17000 });
    // Gold counts its successes at 0.01 EUR: 85 + 40; Free nothing
    expect([books.billed, books.amounts]).toEqual([125, { EUR: 1.25 }]);
    const maps = byName(r, 'api')['Maps 2.0.0'];
    // Metered counts what it served at 0.5 USD: 16 — the 429s are not served
    expect([maps.calls, maps.served, maps.billed, maps.amounts]).toEqual([27, 23, 16, { USD: 8 }]);
    expect(r.totals).toMatchObject({ calls: 197, billed: 141, amounts: { EUR: 1.25, USD: 8 } });
    expect(r.currencies).toEqual(['EUR', 'USD']);
  });

  test('by plan and by subscription: with the prices of the plan', async () => {
    const plans = byName(await report({ ...SEPT_OCT, by: 'plan' }), 'plan');
    expect(plans.Gold).toMatchObject({ calls: 140, billed: 125, price: { kind: 'paid', amount: 49, currency: 'EUR', interval: 'month', unit_amount: 0.01, counts: 'success' } });
    expect(plans.Free.price).toMatchObject({ kind: 'free', unit_amount: null });
    expect(plans['(no plan)'].calls).toBe(7);
    const subs = (await report({ ...SEPT_OCT, by: 'subscription' })).rows;
    expect(subs.find((s) => s.ids.subscription === 'sub_docks_metered')).toMatchObject({ names: { application: 'Docks', team: 'Harbour', api: 'Maps 2.0.0', plan: 'Metered' }, calls: 20, billed: 16 });
  });

  test('by application and by team, filtered by one of them', async () => {
    const apps = byName(await report({ ...SEPT_OCT, by: 'application' }), 'application');
    expect([apps.Ships.calls, apps.Docks.calls, apps['(no application)'].calls]).toEqual([140, 50, 7]);
    const teams = byName(await report({ ...SEPT_OCT, by: 'team' }), 'team');
    expect([teams.Fleet.calls, teams.Harbour.calls, teams['(no team)'].calls]).toEqual([140, 50, 7]);
    const fleet = await report({ ...SEPT_OCT, by: 'api', team: state.teamA });
    expect(fleet.rows.map((x) => [x.names.api, x.calls])).toEqual([['Books 1.0.0', 140]]);
  });

  test('split by month, the empty months too; compared with the period before', async () => {
    const r = await report({ from: '2026-08-01', to: '2026-10-31', by: 'application', split: 'month', compare: 'true' });
    expect(r.buckets).toEqual(['2026-08', '2026-09', '2026-10']);
    const ships = byName(r, 'application').Ships;
    expect(ships.buckets).toEqual({ '2026-08': { calls: 50, billed: 50, amounts: { EUR: 0.5 } }, '2026-09': { calls: 100, billed: 85, amounts: { EUR: 0.85 } }, '2026-10': { calls: 40, billed: 40, amounts: { EUR: 0.4 } } });
    // the period before: the three months before August — nothing in this workspace
    expect(r.previous).toEqual({ from: '2026-05-01T00:00:00.000Z', to: '2026-08-01T00:00:00.000Z' });
    expect(ships.previous.calls).toBe(0);
    const sept = await report({ from: '2026-09-01', to: '2026-09-30', by: 'application', compare: 'true' });
    // a month against the month before, whatever their days
    expect(sept.previous).toEqual({ from: '2026-08-01T00:00:00.000Z', to: '2026-09-01T00:00:00.000Z' });
    expect((await report({ from: '2026-09-10', to: '2026-09-19', by: 'api', compare: 'true' })).previous).toEqual({ from: '2026-08-31T00:00:00.000Z', to: '2026-09-10T00:00:00.000Z' });
    expect(byName(sept, 'application').Ships).toMatchObject({ calls: 100, previous: { calls: 50 }, change: 1 });
  });

  test('a group of the period before with no call now is in it, at zero', async () => {
    const r = await report({ from: '2026-11-02', to: '2026-11-30', by: 'application', compare: 'true' });
    expect(byName(r, 'application').Ships).toMatchObject({ calls: 0, previous: { calls: 1040 }, change: -1 });
  });

  test('refused: what it cannot group by, split by, or read as a period', async () => {
    for (const q of [{ ...SEPT_OCT, by: 'person' }, { ...SEPT_OCT, split: 'hour' }, { by: 'api' }, { ...SEPT_OCT, format: 'pdf' }]) expect((await call('GET', ws(`/reports/usage?${new URLSearchParams(q)}`), null, { raw: true })).status).toBe(400);
  });
});

describe('as a file', () => {
  test('a CSV a spreadsheet opens: its total, a text read as a text', async () => {
    const res = await call('GET', ws(`/reports/usage?${new URLSearchParams({ ...SEPT_OCT, by: 'plan', format: 'csv' })}`), null, { raw: true });
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="usage-${WS}-by-plan-2026-09-01-2026-11-01.csv"`);
    const text = await res.text();
    const lines = text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toStartWith('API,Plan,Calls,');
    expect(lines.at(-1)).toStartWith('Total,,197,');
  });

  test('a spreadsheet: its sheets, its numbers as numbers, read back by LibreOffice when there is one', async () => {
    const res = await call('GET', ws(`/reports/usage?${new URLSearchParams({ from: '2026-08-01', to: '2026-10-31', by: 'application', split: 'month', format: 'xlsx' })}`), null, { raw: true });
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const bytes = new Uint8Array(await res.arrayBuffer());
    // a zip, its parts named as a spreadsheet wants them
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const text = new TextDecoder().decode(bytes);
    for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) expect(text).toContain(part);
    expect(text).toContain('<sheet name="Report"');
    expect(text).toContain('<sheet name="Calls by month"');
    expect(text).toContain('<sheet name="About"');
    if (!existsSync('/usr/bin/soffice')) return;
    const dir = mkdtempSync(join(tmpdir(), 'apim-report-'));
    writeFileSync(join(dir, 'r.xlsx'), bytes);
    const out = Bun.spawnSync(['soffice', '--headless', '--convert-to', 'csv', '--outdir', dir, join(dir, 'r.xlsx')], { stdout: 'pipe', stderr: 'pipe' });
    expect(out.exitCode).toBe(0);
    const sheet = readFileSync(join(dir, 'r.csv'), 'utf8').trim().split('\n');
    expect(sheet[0]).toStartWith('Application,Team,Calls,');
    expect(sheet.find((l) => l.startsWith('Ships,'))).toStartWith('Ships,Fleet,190,');
  });
});

describe('from the command line', () => {
  // in its own process, the server answering from this one: not a synchronous spawn
  const cli = async (...args) => {
    const p = Bun.spawn(['bun', 'cli/apim.js', 'reports', 'usage', WS, ...args], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, APIM_URL: `http://localhost:${config.port}`, APIM_TOKEN: 'reports-test-token' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { stdout, stderr };
  };

  test('a table, its total, the change against the period before', async () => {
    const out = await cli('--from', '2026-09-01', '--to', '2026-09-30', '--by', 'application', '--compare');
    const lines = out.stdout.trim().split('\n');
    expect(lines[0]).toBe('2026-09-01 to 2026-10-01 (UTC, excluded), by application, against 2026-08-01 to 2026-09-01');
    expect(lines[1].trim().split(/\s{2,}/)).toEqual(['APPLICATION', 'CALLS', 'CHANGE', 'ERRORS', 'BILLED', 'EUR']);
    expect(lines.find((l) => l.startsWith('Ships')).trim().split(/\s{2,}/)).toEqual(['Ships › Fleet', '100', '+100%', '15', '85', '0.85']);
    expect(lines.at(-1).split(/\s{2,}/)[0]).toBe('Total');
  });

  test('a spreadsheet written where it is asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apim-report-cli-'));
    const out = await cli('--period', 'last-month', '-o', 'xlsx', '--out', join(dir, 'month.xlsx'));
    expect(out.stderr).toContain(`written: ${join(dir, 'month.xlsx')}`);
    expect([...readFileSync(join(dir, 'month.xlsx')).slice(0, 2)]).toEqual([0x50, 0x4b]);
  });
});
