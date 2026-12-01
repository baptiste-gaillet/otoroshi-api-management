// The entities of the gateway a workspace may reference from the plugins of its flows, against the
// gateway of the stack: made usable kind by kind — by a workspace administrator, or for every workspace
// by an installation administrator —, offered by the forms of the plugins, required by the validation
// of a draft and the publication of a policy group, carried by the export of a workspace.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'gateway-entities-test-token';

const { start } = await import('../server/main.js');
const { otoroshi } = await import('../server/otoroshi/client.js');
const { adoptReferenced } = await import('../server/otoroshi/usable.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `entities-${RUN}`;
const WS2 = `entities2-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const AUTH_MODULES = '/apis/security.otoroshi.io/v1/auth-modules';
const TYPE = 'security.otoroshi.io/auth-modules';
const BASIC = `test_entities_basic_${RUN}`;
const OAUTH = `test_entities_oauth_${RUN}`;
const AUTH = 'cp:otoroshi.next.plugins.AuthModule';
const PRODUCER = { name: 'Paula', email: `paula-${RUN}@entities.test`, password: `paula-${RUN}-secret` };
let server;
const ids = {};

async function call(method, path, body, token = 'gateway-entities-test-token') {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path, ws = WS) => `/workspaces/${ws}${path}`;
const draftWith = (module) => ({
  entrypoint: { domain: `entities-${RUN}.oto.tools`, contextPath: '/' },
  backends: [{ id: 'b', name: 'main', targets: [{ hostname: 'echo', port: 8080 }] }],
  flows: [{ id: 'f', name: 'secured', plugins: [{ plugin: AUTH, enabled: true, config: { module, pass_with_apikey: false } }] }],
  resources: [{ id: 'r', name: 'all', path: '/', methods: [], backendId: 'b', flowId: 'f' }],
  plans: [{ id: 'plan_free', name: 'Free', status: 'published', validation: 'auto', auth: { kind: 'keyless' } }],
});
const errorsOf = async (module) => (await ok('POST', w(`/apis/${ids.api}/validate`), draftWith(module))).errors.map((e) => e.message);

async function tokenOf(who) {
  const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who.email, password: who.password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'entities test' }) });
  return (await res.json()).token;
}

beforeAll(async () => {
  server = await start();
  // two auth modules an operator made on the gateway: a basic one, an oauth2 one
  for (const [id, type, name] of [[BASIC, 'basic', `Directory ${RUN}`], [OAUTH, 'oauth2', `Partners SSO ${RUN}`]]) {
    const template = await otoroshi('GET', `${AUTH_MODULES}/_template?type=${type}`);
    await otoroshi('POST', AUTH_MODULES, { ...template, id, name });
  }
  await ok('POST', '/workspaces', { name: `Entities ${RUN}`, slug: WS });
  await ok('POST', '/workspaces', { name: `Entities two ${RUN}`, slug: WS2 });
  ids.team = (await ok('POST', w('/teams'), { name: 'Platform' })).id;
  ids.api = (await ok('POST', w('/apis'), { name: 'Guarded', team_id: ids.team, domain: `entities-${RUN}.oto.tools` })).id;
  await ok('POST', w('/members'), { ...PRODUCER, role: 'producer' });
  ids.producer = await tokenOf(PRODUCER);
});

afterAll(async () => {
  try {
    await call('PUT', '/gateway/entities', { items: [] });
    for (const ws of [WS, WS2]) {
      for (const a of (await call('GET', w('/apis', ws))).body || []) await call('DELETE', w(`/apis/${a.id}`, ws));
      await call('DELETE', w('', ws));
    }
    const u = (await call('GET', `/users?q=${encodeURIComponent(PRODUCER.email)}`)).body?.items?.[0];
    if (u) await call('DELETE', `/users/${u.id}`);
    for (const id of [BASIC, OAUTH]) await otoroshi('DELETE', `${AUTH_MODULES}/${id}`).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the entities of the gateway a workspace may reference', () => {
  test('the kinds the plugins reference; the entities of a kind, but the product’s own', async () => {
    const view = await ok('GET', w('/gateway-entities'));
    expect(view.gateway).toBe(true);
    const auth = view.types.find((t) => t.type === TYPE);
    expect(auth).toMatchObject({ kind: 'AuthModule', group: 'security.otoroshi.io' });
    // the Authentication plugin of the core among them: its description completed by the product
    expect(auth.plugins).toContain('Authentication');
    expect(view.usable).toEqual([]);
    const candidates = await ok('GET', w(`/gateway-entities/candidates?type=${encodeURIComponent(TYPE)}`));
    expect(candidates.map((c) => c.id)).toEqual(expect.arrayContaining([BASIC, OAUTH]));
    expect(candidates.every((c) => !c.id.startsWith('apim_'))).toBe(true);
    expect(candidates.find((c) => c.id === BASIC)).toMatchObject({ name: `Directory ${RUN}`, attributes: { type: 'basic' }, usable: null });
  });

  test('made usable by a workspace administrator — an entity the gateway has, of a kind a plugin references', async () => {
    expect((await call('PUT', w('/gateway-entities'), { items: [{ type: TYPE, id: 'nothing-there' }] })).status).toBe(400);
    expect((await call('PUT', w('/gateway-entities'), { items: [{ type: 'organize.otoroshi.io/tenants', id: 'default' }] })).status).toBe(400);
    // a producer reads, and does not choose
    expect((await call('PUT', w('/gateway-entities'), { items: [] }, ids.producer)).status).toBe(403);
    const saved = await ok('PUT', w('/gateway-entities'), { items: [{ type: TYPE, id: BASIC }] });
    expect(saved).toEqual([{ type: TYPE, id: BASIC, name: `Directory ${RUN}`, attributes: { type: 'basic' }, scope: 'workspace' }]);
    expect((await call('GET', w('/gateway-entities'), null, ids.producer)).body.usable.map((u) => u.id)).toEqual([BASIC]);
    // another workspace: nothing
    expect((await ok('GET', w('/gateway-entities', WS2))).usable).toEqual([]);
  });

  test('offered by the forms of the plugins: by the kind an endpoint lists, filtered as its query says', async () => {
    const options = async (from, token) => (await call('GET', w(`/gateway-entities/options?from=${encodeURIComponent(from)}`), null, token)).body;
    expect(await options('/bo/api/proxy/apis/security.otoroshi.io/v1/auth-modules', ids.producer)).toMatchObject({ known: true, type: TYPE, kind: 'AuthModule', options: [{ id: BASIC, name: `Directory ${RUN}`, scope: 'workspace', present: true }] });
    expect((await options('/bo/api/proxy/api/auths?types=basic&types=ldap')).options.map((o) => o.id)).toEqual([BASIC]);
    expect((await options('/bo/api/proxy/api/auths?types=oauth2')).options).toEqual([]);
    expect(await options('/bo/api/proxy/api/plugins/all')).toEqual({ known: false, options: [] });
  });

  test('a flow references a usable entity only: not usable, or gone from the gateway, the draft is not published', async () => {
    expect((await errorsOf(BASIC)).filter((m) => m.includes('Authentication'))).toEqual([]);
    expect(await errorsOf(OAUTH)).toContain(`flow "secured": Authentication references the AuthModule ${OAUTH}, which this workspace may not use — make it usable in Workspace settings › Gateway entities`);
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith(OAUTH));
    const refused = await call('POST', w(`/apis/${ids.api}/publish`), { comment: 'not yet' });
    expect(refused.status).toBe(400);
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith(BASIC));
    expect((await ok('POST', w(`/apis/${ids.api}/publish`), { comment: 'its directory' })).snapshot.number).toBe(1);
  });

  test('made usable for every workspace by an installation administrator', async () => {
    await ok('PUT', '/gateway/entities', { items: [{ type: TYPE, id: OAUTH }] });
    const usable = (await ok('GET', w('/gateway-entities', WS2))).usable;
    expect(usable).toEqual([{ type: TYPE, id: OAUTH, name: `Partners SSO ${RUN}`, attributes: { type: 'oauth2' }, scope: 'installation' }]);
    expect((await errorsOf(OAUTH)).filter((m) => m.includes('Authentication'))).toEqual([]);
    // the installation's stays when a workspace replaces its own
    await ok('PUT', w('/gateway-entities'), { items: [{ type: TYPE, id: BASIC }] });
    expect((await ok('GET', w('/gateway-entities'))).usable.map((u) => [u.id, u.scope]).sort()).toEqual([[BASIC, 'workspace'], [OAUTH, 'installation']].sort());
    expect((await call('PUT', '/gateway/entities', { items: [] }, ids.producer)).status).toBe(403);
    await ok('PUT', '/gateway/entities', { items: [] });
  });

  test('a policy group references a usable entity only', async () => {
    const group = await ok('POST', w('/policy-groups'), { name: `Guard ${RUN}`, plugins: [{ plugin: AUTH, enabled: true, config: { module: OAUTH } }] });
    const refused = await call('POST', w(`/policy-groups/${group.id}/publish`), { comment: 'v1' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain(`policy group "Guard ${RUN}": Authentication references the AuthModule ${OAUTH}, which this workspace may not use`);
    await ok('PUT', w(`/policy-groups/${group.id}`), { plugins: [{ plugin: AUTH, enabled: true, config: { module: BASIC } }] });
    await ok('POST', w(`/policy-groups/${group.id}/publish`), { comment: 'v1' });
  });

  test('carried by the export of a workspace; gone from the gateway, said by the validation', async () => {
    const doc = await ok('GET', w('/export'));
    expect(doc.gateway_entities).toEqual([{ type: TYPE, id: BASIC, name: `Directory ${RUN}`, attributes: { type: 'basic' } }]);
    await ok('POST', w('/import', WS2), { ...doc, teams: [], apis: [], applications: [], subscriptions: [] });
    expect((await ok('GET', w('/gateway-entities', WS2))).usable.map((u) => u.id)).toEqual([BASIC]);
    // the gateway deletes it: still usable here, reported as gone
    await otoroshi('DELETE', `${AUTH_MODULES}/${BASIC}`);
    const options = (await ok('GET', w(`/gateway-entities/options?from=${encodeURIComponent('/bo/api/proxy/api/auths')}`))).options;
    expect(options.find((o) => o.id === BASIC)?.present).toBe(false);
    await Bun.sleep(10500); // the entities of a kind are read again after ten seconds
    expect(await errorsOf(BASIC)).toContain(`flow "secured": Authentication references the AuthModule ${BASIC}, which the gateway no longer has`);
  });

  test('an installation that upgrades: what its drafts already reference is made usable, once the gateway answers', async () => {
    // queued by the migration that brought the selection
    expect((await db`select count(*)::int as n from tasks where kind = 'adopt_gateway_entity_refs'`)[0].n).toBeGreaterThan(0);
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith(OAUTH));
    expect((await ok('GET', w('/gateway-entities'))).usable.some((u) => u.id === OAUTH)).toBe(false);
    expect((await adoptReferenced()).made).toBeGreaterThan(0);
    const adopted = (await ok('GET', w('/gateway-entities'))).usable.find((u) => u.id === OAUTH);
    expect(adopted).toMatchObject({ type: TYPE, name: `Partners SSO ${RUN}`, scope: 'workspace' });
    expect((await errorsOf(OAUTH)).filter((m) => m.includes('Authentication'))).toEqual([]);
    // again: nothing more; an entity the gateway no longer has is not made usable
    expect((await ok('GET', w('/gateway-entities', WS2))).usable.some((u) => u.id === OAUTH)).toBe(false);
    await adoptReferenced();
    expect((await ok('GET', w('/gateway-entities'))).usable.filter((u) => u.id === OAUTH).length).toBe(1);
  });
});
