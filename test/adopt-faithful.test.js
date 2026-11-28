// Adopt mode overwrites nothing: an Api tuned by hand everywhere the product has no field for —
// mTLS to its backends, health checks, timeouts, matchers, plugins of its plans, restrictions,
// another throttling strategy, groups, documentation… — is adopted, published and deployed as it
// is; the gateway then holds what it held, with the marks of the product. What is edited in the
// product afterwards is the product's.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { existsSync } from 'node:fs';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'adopt-faithful-token';

const { start } = await import('../server/main.js');
const { otoroshi } = await import('../server/otoroshi/client.js');
const { diff } = await import('../server/domain/diff.js');
const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
const UI = existsSync(CHROMIUM) && existsSync(new URL('../dist/backoffice/index.html', import.meta.url).pathname);

const RUN = Date.now().toString(36);
const WS = `faithful-${RUN}`;
const DOMAIN = `faithful-${RUN}.oto.tools`;
const API = `api_tuned_${RUN}`;
const SUB = `sub_tuned_${RUN}`;
const OLD = `api_old_${RUN}`;
const APIS = '/apis/apis.otoroshi.io/v1/apis';
const SUBS = '/apis/apis.otoroshi.io/v1/apisubscriptions';
let server;
const state = {};

async function call(method, path, body) {
  const res = await fetch(`http://localhost:${config.port}/api${path}`, {
    method,
    headers: { authorization: 'Bearer adopt-faithful-token', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}
const ws = (p) => `/workspaces/${WS}${p}`;
const slot = (plugin, config = {}, more = {}) => ({ plugin: `cp:otoroshi.next.plugins.${plugin}`, enabled: true, debug: false, include: [], exclude: [], bound_listeners: [], config, ...more });
const target = (id, hostname, more = {}) => ({ id, hostname, port: 8080, tls: false, weight: 1, backup: false, predicate: { type: 'AlwaysMatch' }, protocol: 'HTTP/1.1', ip_address: null, tls_config: { certs: [], trusted_certs: [], enabled: false, loose: false, trust_all: false }, ...more });
const quota = (window, daily, monthly) => ({ window, daily, monthly });

const TUNED = {
  _loc: { tenant: 'default', teams: ['default'] },
  kind: 'Api',
  id: API,
  name: 'Harbour 2.1.0',
  description: 'tuned by hand',
  domain: DOMAIN,
  contextPath: '/harbour',
  metadata: { created_by: 'external=hand-made', cost_center: 'docks' },
  tags: ['sea'],
  visibility: { kind: 'private', config: {} },
  owner: { ref: 'harbour-master', config: {} },
  members: [{ ref: 'pilot', config: {} }],
  version: '2.1.0',
  versions: ['2.0.0', '2.1.0'],
  debug_flow: true,
  capture: false,
  export_reporting: true,
  groups: ['default'],
  state: 'published',
  enabled: true,
  blueprint: 'REST',
  routes: [
    { id: 'route_docks', enabled: true, name: 'docks', frontend: { domains: ['/docks', '/quays'], strip_path: false, exact: false, headers: { 'x-tenant': 'north' }, cookies: { lane: 'a' }, query: { v: '2' }, methods: ['GET', 'POST'] }, backend: 'backend_main', flow_ref: 'flow_main' },
    { id: 'route_ships', enabled: true, name: 'ships', frontend: { domains: ['/ships'], strip_path: true, exact: true, headers: {}, cookies: {}, query: {}, methods: [] }, backend: 'backend_legacy', flow_ref: 'flow_bare' },
  ],
  backends: [
    {
      id: 'backend_main',
      name: 'main',
      backend: {
        targets: [
          target('a', 'echo', { weight: 3, tls_config: { certs: ['cert_client'], trusted_certs: ['cert_ca'], enabled: true, loose: true, trust_all: false } }),
          target('b', 'echo-backup', { backup: true, protocol: 'HTTP/2.0', ip_address: '10.0.0.9', predicate: { type: 'NetworkLocationMatch', provider: 'aws', region: 'eu', zone: '*', dataCenter: '*', rack: '*' } }),
        ],
        root: '/v2',
        rewrite: true,
        load_balancing: { type: 'WeightedBestResponseTime', ratio: 0.7 },
        health_check: { enabled: true, url: '/health', timeout: 1234, healthyStatuses: [204], unhealthyStatuses: [500], blockOnRed: true, logicCheck: false, healthyRegexChecks: [], unhealthyRegexChecks: [] },
      },
      client: 'client_tuned',
    },
    { id: 'backend_legacy', name: 'legacy', backend: { targets: [target('c', 'echo')], root: '/', rewrite: false, load_balancing: { type: 'Sticky' }, health_check: null }, client: 'client_tuned' },
  ],
  clients_backend_config: [
    {
      id: 'client_tuned',
      name: 'tuned',
      client: { retries: 4, max_errors: 7, retry_initial_delay: 90, backoff_factor: 3, call_timeout: 4000, call_and_stream_timeout: 50000, connection_timeout: 1500, idle_timeout: 20000, global_timeout: 9000, sample_interval: 1500, proxy: { host: 'proxy.internal', port: 3128 }, custom_timeouts: [{ path: '/slow/*', connection_timeout: 1000, idle_timeout: 2000, call_and_stream_timeout: 3000, call_timeout: 4000, global_timeout: 5000 }], cache_connection_settings: { enabled: true, queue_size: 64 } },
    },
  ],
  flows: [
    { id: 'flow_main', name: 'main', plugins: [slot('OverrideHost'), slot('OtoroshiHeadersIn'), slot('AdditionalHeadersOut', { headers: { 'x-harbour': 'yes' } }, { debug: true, exclude: ['/private'], plugin_index: { transform_response: 3 } })] },
    { id: 'flow_bare', name: 'bare', plugins: [slot('OverrideHost', {}, { enabled: false })] },
    { id: 'flow_plan', name: 'of a plan', plugins: [slot('AdditionalHeadersOut', { headers: { 'x-plan': 'dock' } })] },
  ],
  plans: [
    {
      id: 'plan_dock',
      name: 'Dock',
      description: 'for the dockers',
      status: 'published',
      access_mode_configuration_type: 'apikey',
      access_mode_configuration: {
        clientNamePattern: 'dock-${req.id}',
        description: 'a docker',
        enabled: true,
        readOnly: false,
        allowClientIdOnly: true,
        constrainedServicesOnly: true,
        restrictions: { enabled: true, allowLast: false, allowed: [{ method: 'GET', path: '/harbour/docks.*', authorized_entity: null }], forbidden: [{ method: '*', path: '/.*', authorized_entity: null }], notFound: [] },
        rotation: { enabled: true, rotationEvery: 100, gracePeriod: 10, nextSecret: null },
        validUntil: null,
        tags: ['docker'],
        metadata: { shift: 'night' },
      },
      rate_limiting: { strategy: { id: 'FixedWindowStrategyConfig', windowDurationMs: 5000, quota: quota(50, 1000, 20000) } },
      validation: { kind: 'webhook', config: { url: 'https://harbour.internal/accept' } },
      visibility: { kind: 'private', config: {} },
      tags: ['paid'],
      metadata: { tier: 'gold' },
      pricing: { id: 'p', name: 'gold', enabled: true, price: 12, currency: 'EUR', params: {} },
      counter_failure: { mode: 'deny' },
      circuit_breaker_scope: 'consumer',
      plugins: { plugins: [slot('AdditionalHeadersIn', { headers: { 'x-inline': '1' } })], overrides: true, flow_ref: 'flow_plan' },
    },
    // as short as Otoroshi takes it: what is not said is the gateway's default
    { id: 'plan_open', name: 'Open', status: 'published', access_mode_configuration_type: 'keyless', access_mode_configuration: { expr: '${req.headers.x-visitor}' } },
    { id: 'plan_token', name: 'Token', description: '', status: 'published', access_mode_configuration_type: 'jwt', access_mode_configuration: { verifier: 'verifier_harbour', client_id_path: 'azp', create_if_missing: true, subscription_required: false } },
  ],
  documentation: null,
  testing: { enabled: true, headerKey: 'X-HARBOUR-TEST' },
  clients: [],
  hooks: [],
};

// nothing said and empty read the same on the gateway
const said = (v) => {
  if (Array.isArray(v)) return v.length ? v.map((x) => said(x) ?? null) : undefined;
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v !== 'object') return v;
  const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, said(x)]).filter(([, x]) => x !== undefined));
  return Object.keys(out).length ? out : undefined;
};
// what the gateway keeps by itself, and what the product marks, left out
const own = (a) => {
  const { deployments, testing, metadata, ...rest } = structuredClone(a);
  const { created_by, deployment_ref, apim_api_id, apim_workspace, apim_snapshot_number, updated_at, ...kept } = metadata;
  for (const p of rest.plans) delete p.metadata?.apim_unit;
  // each backend with the client it resolves: its id is an internal reference
  const clients = new Map(rest.clients_backend_config.map((c) => [c.id, c.client]));
  rest.backends = rest.backends.map(({ client, ...b }) => ({ ...b, client: clients.get(client) }));
  delete rest.clients_backend_config;
  return said({ ...rest, metadata: kept, testing: { enabled: testing.enabled, headerKey: testing.headerKey } });
};
const onGateway = () => otoroshi('GET', `${APIS}/${API}`);
const lines = (changes) => changes.map((c) => `${c.path}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`);

beforeAll(async () => {
  server = await start();
  await call('POST', '/workspaces', { name: `Faithful ${RUN}`, slug: WS });
  await otoroshi('POST', `${APIS}/${API}`, TUNED);
  await otoroshi('POST', SUBS, { _loc: { tenant: 'default', teams: ['default'] }, id: SUB, name: 'Dockers', description: 'the night shift', tags: ['night'], metadata: { contract: 'C-12' }, status: 'enabled', dates: {}, owner_ref: 'dockers', plan_ref: 'plan_dock', api_ref: API, payment_ref: {}, subscription_kind: 'apikey', token_refs: [] });
  state.before = await onGateway();
  state.sub = await otoroshi('GET', `${SUBS}/${SUB}`);
  state.key = await otoroshi('GET', `/api/apikeys/${state.sub.token_refs[0].apikey}`);
});

afterAll(async () => {
  try {
    // adopted, the product removes what it deployed; what it did not deploy is still the hand-made one
    if (state.adopted) await call('DELETE', ws(`/apis/${API}`));
    if (state.old) await call('DELETE', ws(`/apis/${OLD}`));
    for (const id of [API, OLD]) await otoroshi('DELETE', `${APIS}/${id}`).catch(() => null);
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('an Api tuned by hand, adopted', () => {
  test('its first deployment announces no change but the marks of the product', async () => {
    state.adopted = await call('POST', ws('/adopt'), { otoroshi_api_id: API });
    expect([state.adopted.name, state.adopted.version]).toEqual(['Harbour', '2.1.0']);
    await call('POST', ws(`/apis/${API}/publish`), { comment: 'adopted' });
    const plan = await call('POST', ws(`/apis/${API}/deploy`), { dry_run: true });
    expect(plan.gatewayChanges.map((c) => c.path).sort()).toEqual(['owner_marker', 'snapshot']);
  });

  test('its first deployment changes nothing of what the gateway holds', async () => {
    await call('POST', ws(`/apis/${API}/deploy`), {});
    const after = await onGateway();
    expect(after.metadata).toMatchObject({ created_by: 'external=otoroshi-api-management', cost_center: 'docks' });
    expect(lines(diff(own(state.before), own(after)))).toEqual([]);
    expect(after.testing.headerValue).toBe(state.before.testing.headerValue);
  });

  test('nor of its subscriptions and their keys', async () => {
    await call('POST', ws(`/subscriptions/${SUB}/resync`));
    const sub = await otoroshi('GET', `${SUBS}/${SUB}`);
    expect(sub).toMatchObject({ name: 'Dockers', description: 'the night shift', tags: ['night'], owner_ref: expect.any(String), token_refs: state.sub.token_refs });
    expect(sub.metadata).toMatchObject({ contract: 'C-12', id_ref: expect.any(String) });
    const { metadata, ...key } = await otoroshi('GET', `/api/apikeys/${state.key.clientId}`);
    const { metadata: before, ...keyBefore } = state.key;
    expect(lines(diff(keyBefore, key))).toEqual([]);
    expect(metadata).toMatchObject(before);
  });
});

describe('once adopted', () => {
  const draftOf = async () => (await call('GET', ws(`/apis/${API}`))).draft;
  const deploy = async (draft) => {
    await call('PUT', ws(`/apis/${API}/draft`), { draft });
    await call('POST', ws(`/apis/${API}/publish`), { comment: 'edited', deploy: true });
    return onGateway();
  };

  test('the drift sees a hand on what was kept, and on what it did not compare before', async () => {
    const hand = async (edit) => {
      const a = await onGateway();
      edit(a);
      await otoroshi('PUT', `${APIS}/${API}`, a);
      await call('POST', ws('/drift'));
      return (await call('GET', ws('/drift'))).find((r) => r.entity_id === API);
    };
    expect((await hand(() => {})).status).toBe('in_sync');
    const report = await hand((a) => {
      a.backends[0].backend.targets[0].tls_config.trust_all = true;
      a.backends[0].backend.health_check.url = '/other';
      a.clients_backend_config[0].client.global_timeout = 1;
      a.routes[0].frontend.headers = {};
      a.flows[0].plugins[2].plugin_index = { transform_response: 9 };
      a.plans[0].access_mode_configuration.allowClientIdOnly = false;
      a.groups = [];
    });
    expect(report.status).toBe('drifted');
    expect(report.diff.map((c) => c.path).sort()).toEqual([
      'backends[backend_main].client.global_timeout',
      'backends[backend_main].health_check.url',
      'backends[backend_main].targets_settings[0].tls_config.trust_all',
      'flows[flow_main].plugins[2].plugin_index.transform_response',
      'plans[Dock].settings.access_mode_configuration.allowClientIdOnly',
      'routes[docks].headers.x-tenant',
      'settings.groups',
    ]);
    // deployed again, as it was adopted
    await call('POST', ws(`/apis/${API}/deploy`), {});
    expect(lines(diff(own(state.before), own(await onGateway())))).toEqual([]);
  });

  test('its document carries what is kept: exported, applied again, nothing changes', async () => {
    const doc = await call('GET', ws(`/apis/${API}/document`));
    expect(JSON.stringify(doc)).toContain('cert_client');
    await call('POST', ws('/apply'), doc);
    await expect(call('POST', ws(`/apis/${API}/publish`), { comment: 'applied' })).rejects.toThrow(/identical to the last snapshot/);
  });

  test('what is edited in the product is the product’s; the rest stays kept', async () => {
    const draft = await draftOf();
    const main = draft.backends.find((b) => b.id === 'backend_main');
    main.timeouts.callMs = 12000;
    main.loadBalancing = 'RoundRobin';
    main.targets[0].hostname = 'echo-new';
    draft.resources.find((r) => r.id === 'route_docks').path = '/piers';
    const dock = draft.plans.find((p) => p.id === 'plan_dock');
    dock.resourceFilter = { mode: 'only', resources: ['route_ships'] };
    dock.rateLimit.calls = 99;
    const a = await deploy(draft);
    const backend = a.backends.find((b) => b.id === 'backend_main');
    const client = a.clients_backend_config.find((c) => c.id === backend.client).client;
    // the timeout edited, and the global one the product derives from it; the others as they were
    expect([client.call_timeout, client.global_timeout, client.call_and_stream_timeout, client.max_errors, client.proxy.host]).toEqual([12000, 12000, 50000, 7, 'proxy.internal']);
    expect(backend.backend.load_balancing).toEqual({ type: 'RoundRobin' });
    expect(backend.backend.health_check.url).toBe('/health');
    expect(backend.backend.targets[0]).toMatchObject({ hostname: 'echo-new', weight: 3, tls_config: { certs: ['cert_client'], enabled: true } });
    expect(a.routes.find((r) => r.id === 'route_docks').frontend).toMatchObject({ domains: ['/piers', '/quays'], cookies: { lane: 'a' } });
    const plan = a.plans.find((p) => p.id === 'plan_dock');
    expect(plan.access_mode_configuration.restrictions.allowed.map((r) => r.path)).toEqual(['/harbour/ships']);
    expect(plan.rate_limiting.strategy.quota.window).toBe(99);
    expect([plan.access_mode_configuration.allowClientIdOnly, plan.metadata.tier, plan.plugins.plugins.map((p) => p.config.headers)]).toEqual([true, 'gold', [{ 'x-inline': '1' }]]);
  });

  test('a plan that asked for no subscription still asks for none, and says so; dropped, the product asks for one', async () => {
    const draft = await draftOf();
    const token = draft.plans.find((p) => p.id === 'plan_token');
    expect((await call('POST', ws(`/apis/${API}/validate`), { draft })).warnings.map((w) => w.code)).toContain('subscription_not_required');
    expect((await onGateway()).plans.find((p) => p.id === 'plan_token').access_mode_configuration.subscription_required).toBe(false);
    token.kept = token.kept.filter((k) => k.path.at(-1) !== 'subscription_required');
    expect((await call('POST', ws(`/apis/${API}/validate`), { draft })).warnings.map((w) => w.code)).not.toContain('subscription_not_required');
    expect((await deploy(draft)).plans.find((p) => p.id === 'plan_token').access_mode_configuration.subscription_required).toBe(true);
  });

  test('a draft cannot keep what is the product’s to say: the id of the Api, its marks, whether it serves', async () => {
    const draft = await draftOf();
    draft.kept.push(
      { path: ['id'], product: API, gateway: 'api_of_someone_else' },
      { path: ['enabled'], product: true, gateway: false },
      { path: ['metadata', 'created_by'], product: 'external=otoroshi-api-management', gateway: 'external=someone' },
      { path: ['_loc'], product: { tenant: 'default', teams: ['default'] }, gateway: { tenant: 'other', teams: ['default'] } }
    );
    draft.plans[0].kept.push({ path: ['access_mode_configuration_type'], product: 'apikey', gateway: 'keyless' });
    const a = await deploy(draft);
    expect([a.id, a.enabled, a.metadata.created_by, a._loc.tenant, a.plans[0].access_mode_configuration_type]).toEqual([API, true, 'external=otoroshi-api-management', 'default', 'apikey']);
    expect(await otoroshi('GET', `${APIS}/api_of_someone_else`)).toBeNull();
  });
});

describe('adopted in another state', () => {
  test('a deprecated Api stays deprecated: its first deployment does not put it back', async () => {
    const old = { ...structuredClone(TUNED), id: OLD, name: 'Old harbour 1.0.0', version: '1.0.0', domain: `old-${DOMAIN}`, state: 'deprecated', plans: [TUNED.plans[1]] };
    await otoroshi('POST', `${APIS}/${OLD}`, { ...old, state: 'published' });
    await otoroshi('PUT', `${APIS}/${OLD}`, old);
    state.old = await call('POST', ws('/adopt'), { otoroshi_api_id: OLD, subscriptions: false });
    expect([state.old.name, state.old.lifecycle]).toEqual(['Old harbour', 'deprecated']);
    await call('POST', ws(`/apis/${OLD}/publish`), { comment: 'adopted', deploy: true });
    expect((await otoroshi('GET', `${APIS}/${OLD}`)).state).toBe('deprecated');
    expect((await call('GET', ws(`/apis/${OLD}`))).lifecycle).toBe('deprecated');
  });
});

describe.skipIf(!UI)('in the console', () => {
  test('the settings of the API list what is kept from the gateway, searched; one is dropped from the draft', async () => {
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    try {
      const login = await fetch(`http://localhost:${config.port}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@otoroshi.io', password: 'password' }) });
      const [name, value] = login.headers.get('set-cookie').split(';')[0].split('=');
      const page = await browser.newPage();
      const problems = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await page.setViewport({ width: 1440, height: 900 });
      await page.setCookie({ name, value, url: `http://localhost:${config.port}/backoffice/` });
      await page.goto(`http://localhost:${config.port}/backoffice/ws/${WS}/apis/${API}/settings`, { waitUntil: 'networkidle0' });
      const card = () => page.evaluate(() => {
        const head = [...document.querySelectorAll('.card-head h3')].find((h) => h.innerText === 'Kept from the gateway');
        const c = head?.closest('.card');
        return c ? { count: Number(c.querySelector('.card-head .badge').innerText), rows: [...c.querySelectorAll('tbody tr')].map((r) => r.innerText) } : null;
      });
      const before = await card();
      expect(before.count).toBeGreaterThan(20);
      await page.type('.card input[aria-label="search elements, settings, values"]', 'tls_config');
      await Bun.sleep(600);
      const found = await card();
      expect(found.rows.length).toBe(1);
      expect(found.rows[0]).toContain('cert_client');
      await page.evaluate(() => [...document.querySelectorAll('.card tbody button')].find((b) => b.innerText === 'Drop').click());
      await Bun.sleep(300);
      expect((await card()).count).toBe(before.count - 1);
      expect(problems).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
