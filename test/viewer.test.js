// The viewer of a workspace: someone of the business who reads the dashboards and the reports, and
// nothing else — no request log, no security event, no draft, no credential, no setting, no action.
// Every route the viewer may call names it; every other one refuses it.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { existsSync } from 'node:fs';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'viewer-test-token';

const { start } = await import('../server/main.js');
const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
const UI = existsSync(CHROMIUM) && existsSync(new URL('../dist/backoffice/index.html', import.meta.url).pathname);

const RUN = Date.now().toString(36);
const WS = `viewer-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const VIEWER = { email: `viewer-${RUN}@example.com`, password: `viewer-pass-${RUN}`, name: 'Business' };
const state = {};
let server;

async function as(token, method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const admin = async (method, path, body) => {
  const r = await as('viewer-test-token', method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const ws = (p = '') => `/workspaces/${WS}${p}`;

beforeAll(async () => {
  server = await start();
  await admin('POST', '/workspaces', { name: `Viewer ${RUN}`, slug: WS });
  const api = await admin('POST', ws('/apis'), { name: 'Books', version: '1.0.0', domain: `viewer-${RUN}.oto.tools` });
  state.api = api.id;
  state.plan = api.draft.plans[0].id;
  await admin('POST', ws(`/apis/${api.id}/publish`), { comment: 'viewer', deploy: true });
  const team = await admin('POST', ws('/teams'), { name: 'Readers' });
  state.app = (await admin('POST', ws('/applications'), { name: 'Shelf', team_id: team.id })).id;
  state.sub = (await admin('POST', ws('/subscriptions'), { api_id: api.id, plan_id: state.plan, application_id: state.app })).id;
  const user = await admin('POST', '/users', VIEWER);
  state.user = user.id;
  await admin('POST', ws('/members'), { user_id: user.id, role: 'viewer' });
  // a viewer of a second workspace too
  await admin('POST', '/workspaces', { name: `Viewer B ${RUN}`, slug: `${WS}-b` });
  await admin('POST', `/workspaces/${WS}-b/members`, { user_id: user.id, role: 'viewer' });
  // a session of the console, and a personal token made from it
  const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: VIEWER.email, password: VIEWER.password }) });
  state.cookie = login.headers.get('set-cookie').split(';')[0];
  const token = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie: state.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'reports' }) });
  state.token = (await token.json()).token;
});

afterAll(async () => {
  try {
    await admin('DELETE', ws(`/apis/${state.api}`));
    await admin('DELETE', `/workspaces/${WS}`);
    await admin('DELETE', `/workspaces/${WS}-b`);
    if (state.user) await admin('DELETE', `/users/${state.user}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

const viewer = (method, path, body) => as(state.token, method, path, body);

describe('a viewer', () => {
  test('is a member of the workspace, as a viewer', async () => {
    const me = await viewer('GET', '/me');
    expect(me.body.workspaces.find((w) => w.slug === WS).role).toBe('viewer');
    expect((await admin('GET', ws('/members'))).find((m) => m.user_id === state.user || m.id === state.user)).toMatchObject({ role: 'viewer' });
  });

  test('reads the dashboards, what they are filtered on, and the reports', async () => {
    const q = `from=${encodeURIComponent(new Date(Date.now() - 3600e3).toISOString())}`;
    for (const path of [`/analytics?${q}`, `/analytics?${q}&api=${state.api}&subscription=${state.sub}`, `/analytics/endpoints?${q}&api=${state.api}`, '/analytics/scope', '/reports/usage?period=last-month', '/notifications'])
      expect([path, (await viewer('GET', ws(path))).status]).toEqual([path, 200]);
    const scope = (await viewer('GET', ws('/analytics/scope'))).body;
    // names only: an api and its plans, an application
    expect(scope.apis).toEqual([{ id: state.api, name: 'Books', version: '1.0.0', plans: [{ id: state.plan, name: expect.any(String) }] }]);
    expect(scope.applications.map((a) => Object.keys(a).sort())).toEqual([['id', 'name', 'team_id']]);
    const file = await fetch(`${ROOT}/api${ws('/reports/usage?period=last-month&format=xlsx')}`, { headers: { authorization: `Bearer ${state.token}` } });
    expect([file.status, file.headers.get('content-type')]).toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
    // the console reads the same, with its session
    expect((await fetch(`${ROOT}/backoffice/api${ws('/reports/usage?period=last-month')}`, { headers: { cookie: state.cookie } })).status).toBe(200);
  });

  test('searches the apis, plans, applications and teams by name: nothing else', async () => {
    const found = (await viewer('GET', ws('/search?q=b'))).body;
    expect(found.map((x) => [x.kind, x.name])).toEqual([['api', 'Books']]);
    expect((await viewer('GET', ws('/search?q=shelf'))).body.map((x) => [x.kind, x.name])).toEqual([['application', 'Shelf']]);
    // the subscriptions and the client ids are not found by a viewer
    const sub = await admin('GET', ws(`/subscriptions/${state.sub}`));
    expect((await viewer('GET', ws(`/search?q=${state.sub.slice(4, 14)}`))).body).toEqual([]);
    expect((await viewer('GET', ws(`/search?q=${sub.credentials[0].client_id}`))).body).toEqual([]);
    expect((await admin('GET', ws(`/search?q=${sub.credentials[0].client_id}`))).map((x) => x.kind)).toContain('credential');
  });

  test('reads nothing else: no request log, no security event, no draft, no credential, no setting', async () => {
    const refused = [
      '',
      '/home',
      '/apis',
      `/apis/${state.api}`,
      `/apis/${state.api}/document`,
      `/apis/${state.api}/plans`,
      '/applications',
      `/applications/${state.app}`,
      '/subscriptions',
      `/subscriptions/${state.sub}`,
      '/analytics/calls',
      '/analytics/calls/export',
      '/analytics/security',
      '/audit',
      '/teams',
      '/members',
      '/webhooks',
      '/drift',
      '/conversations',
      '/portal/design',
      '/export',
    ];
    for (const path of refused) expect([path, (await viewer('GET', ws(path))).status]).toEqual([path, 403]);
    for (const path of ['/settings', '/audit', '/gateway/setup', '/gateway/drift-reports', '/gateway/unmanaged-apis']) expect([path, (await viewer('GET', path)).status]).toEqual([path, 403]);
    // the people of the workspaces one administers: none
    expect((await viewer('GET', '/users')).body).toMatchObject({ items: [], total: 0 });
  });

  test('does nothing', async () => {
    const writes = [
      ['POST', '/apis', { name: 'Mine', version: '1.0.0' }],
      ['PUT', `/apis/${state.api}/draft`, { draft: {} }],
      ['POST', `/apis/${state.api}/publish`, {}],
      ['POST', '/applications', { name: 'Mine', team_id: 'any' }],
      ['POST', `/subscriptions/${state.sub}/suspend`, {}],
      ['POST', '/members', { email: 'someone@example.com', role: 'admin' }],
      ['POST', '/teams', { name: 'Mine' }],
      ['PUT', '', { name: 'Renamed' }],
    ];
    for (const [method, path, body] of writes) expect([method, path, (await viewer(method, ws(path), body)).status]).toEqual([method, path, 403]);
  });

  test('a role the workspace knows: given by an administrator, refused when misspelt', async () => {
    expect((await as('viewer-test-token', 'POST', ws('/members'), { user_id: state.user, role: 'reader' })).status).toBe(400);
    expect((await admin('GET', ws('/members'))).find((m) => m.user_id === state.user || m.id === state.user).role).toBe('viewer');
  });
});

describe.skipIf(!UI)('in the console', () => {
  const session = async (email, password) => {
    const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    const [name, value] = login.headers.get('set-cookie').split(';')[0].split('=');
    return { name, value, url: `${ROOT}/backoffice/` };
  };
  const open = async (browser, cookie, path) => {
    const page = await browser.newPage();
    page.problems = [];
    page.on('pageerror', (e) => page.problems.push(e.message));
    // what the console asks the admin api and is refused: a page that calls what it may not
    page.on('response', (r) => r.status() >= 400 && r.url().includes('/backoffice/api/') && page.problems.push(`${r.status()} ${r.url().split('/backoffice/api')[1]}`));
    await page.setViewport({ width: 1440, height: 900 });
    await page.setCookie(cookie);
    await page.goto(`${ROOT}/backoffice${path}`, { waitUntil: 'networkidle0' });
    await Bun.sleep(300);
    return page;
  };
  const texts = (page, selector) => page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null).map((e) => e.innerText.trim()), selector);

  test('a viewer: the dashboards and the reports, nothing the admin api refuses it', async () => {
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    try {
      const cookie = await session(VIEWER.email, VIEWER.password);
      const home = await open(browser, cookie, `/ws/${WS}`);
      // the home of a viewer is the dashboards
      expect(new URL(home.url()).pathname).toBe(`/backoffice/ws/${WS}/observability`);
      expect(await texts(home, '.sidebar .navlink')).toEqual(['Observability', 'Reports']);
      // its workspaces, from the selector of the sidebar
      await home.click('.ws-switch');
      await Bun.sleep(200);
      expect((await texts(home, 'button')).filter((t) => t.startsWith('Viewer')).sort()).toEqual([`Viewer B ${RUN}`, `Viewer ${RUN}`]);
      await home.keyboard.press('Escape');
      // its search: an api leads to its dashboards
      await home.keyboard.down('Control');
      await home.keyboard.press('k');
      await home.keyboard.up('Control');
      await home.keyboard.type('Books');
      await Bun.sleep(600);
      expect((await texts(home, '.palette-item'))[0]).toMatch(/^api\s+Books 1\.0\.0$/);
      await home.keyboard.press('Enter');
      await Bun.sleep(400);
      expect(new URL(home.url()).pathname + new URL(home.url()).search).toBe(`/backoffice/ws/${WS}/observability?api=${state.api}`);
      expect(await texts(home, '.tabs [role=tab], .tabs button')).toEqual([]);
      expect(await texts(home, '.page-head .btn')).toEqual(['Usage report']);
      expect((await texts(home, 'button')).some((t) => t.includes('View the logs'))).toBe(false);
      expect(home.problems).toEqual([]);
      const reports = await open(browser, cookie, `/ws/${WS}/reports?period=last-month&by=plan`);
      expect(await texts(reports, 'h1')).toEqual(['Reports']);
      const links = await reports.evaluate(() => [...document.querySelectorAll('.page-head a[download]')].map((a) => a.getAttribute('href')));
      expect(links).toEqual([`/backoffice/api/workspaces/${WS}/reports/usage?by=plan&split=none&period=last-month&format=csv`, `/backoffice/api/workspaces/${WS}/reports/usage?by=plan&split=none&period=last-month&format=xlsx`]);
      expect(reports.problems).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  test('a subscription leads to its dashboards, filtered on it, and to its report', async () => {
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    try {
      const cookie = await session('admin@otoroshi.io', 'password');
      const page = await open(browser, cookie, `/ws/${WS}/subscriptions?open=${state.sub}`);
      const hrefs = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.drawer a.btn')].map((a) => [a.innerText.trim(), a.getAttribute('href')])));
      expect(hrefs.Dashboards).toBe(`/backoffice/ws/${WS}/observability?api=${state.api}&plan=${state.plan}&application=${state.app}&subscription=${state.sub}`);
      expect(hrefs['Usage report']).toBe(`/backoffice/ws/${WS}/reports?period=last-month&by=subscription&api=${state.api}&plan=${state.plan}&application=${state.app}&subscription=${state.sub}`);
      await page.evaluate(() => [...document.querySelectorAll('.drawer a.btn')].find((a) => a.innerText.trim() === 'Dashboards').click());
      await page.waitForNetworkIdle();
      await Bun.sleep(300);
      // the filters of the dashboards are the subscription's, the chip of the subscription among them
      const filters = await page.evaluate(() => [...document.querySelectorAll('.page select')].slice(0, 4).map((s) => s.options[s.selectedIndex]?.text));
      expect(filters.slice(1, 3)).toEqual(['Books 1.0.0', expect.any(String)]);
      expect((await texts(page, '.badge')).some((t) => t.includes(state.sub))).toBe(true);
      expect(page.problems).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
