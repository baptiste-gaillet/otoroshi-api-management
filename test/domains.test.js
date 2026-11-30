// The domains of a workspace (Workspace settings › General): its APIs are served on them only — a new
// API takes one, a draft does not move to another, a draft on another domain is not published, a
// declarative document neither. None: any domain.
//
// Needs the docker stack (mise run up) for its database.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'domains-test-token';

const { start } = await import('../server/main.js');

const RUN = Date.now().toString(36);
const WS = `domains-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
let server;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer domains-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path) => `/workspaces/${WS}${path}`;

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Domains ${RUN}`, slug: WS });
  ids.team = (await ok('POST', w('/teams'), { name: 'Platform' })).id;
  // made before the workspace names its domains
  ids.before = (await ok('POST', w('/apis'), { name: 'Legacy', team_id: ids.team, domain: `legacy-${RUN}.oto.tools` })).id;
});

afterAll(async () => {
  try {
    for (const a of (await call('GET', w('/apis'))).body || []) await call('DELETE', w(`/apis/${a.id}`));
    await call('DELETE', w(''));
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the domains of a workspace', () => {
  test('are domains, or *. and a domain; written lowercase, once each', async () => {
    const bad = await call('PUT', w(''), { api_domains: ['*.example.com', 'not a domain', 'a*.example.com'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('not a domain, a*.example.com');
    const saved = await ok('PUT', w(''), { api_domains: ['*.Example.com', 'api.partner.io.', '*.example.com'] });
    expect(saved.api_domains).toEqual(['*.example.com', 'api.partner.io']);
  });

  test('a new API takes a domain under the first, or one of them; another is refused', async () => {
    const suggested = await ok('POST', w('/apis'), { name: 'Tides', team_id: ids.team });
    expect(suggested.draft.entrypoint.domain).toBe('tides.example.com');
    const exact = await ok('POST', w('/apis'), { name: 'Partner', team_id: ids.team, domain: 'api.partner.io' });
    expect(exact.draft.entrypoint.domain).toBe('api.partner.io');
    ids.tides = suggested.id;
    for (const domain of [`other-${RUN}.oto.tools`, 'example.com', 'api.partner.io.evil.com', 'xexample.com']) {
      const r = await call('POST', w('/apis'), { name: `Refused ${domain}`, team_id: ids.team, domain });
      expect([domain, r.status]).toEqual([domain, 400]);
      expect(r.body.error).toContain('is not a domain of this workspace');
    }
    // deeper under a wildcard is under it
    expect((await ok('POST', w('/apis'), { name: 'Deep', team_id: ids.team, domain: 'a.b.example.com' })).draft.entrypoint.domain).toBe('a.b.example.com');
  });

  test('a draft does not move to another domain', async () => {
    const api = await ok('GET', w(`/apis/${ids.tides}`));
    const moved = await call('PUT', w(`/apis/${ids.tides}/draft`), { ...api.draft, entrypoint: { ...api.draft.entrypoint, domain: `away-${RUN}.oto.tools` } });
    expect(moved.status).toBe(400);
    const allowed = await call('PUT', w(`/apis/${ids.tides}/draft`), { ...api.draft, entrypoint: { ...api.draft.entrypoint, domain: 'tides.v2.example.com' } });
    expect(allowed.status).toBe(200);
  });

  test('an API on another domain, made before, is edited, and not published until its domain changes', async () => {
    const api = await ok('GET', w(`/apis/${ids.before}`));
    // its draft saved as it is: the domain did not change
    const saved = await ok('PUT', w(`/apis/${ids.before}/draft`), { ...api.draft, entrypoint: { ...api.draft.entrypoint, contextPath: '/v2' } });
    expect(saved.validation.errors.map((e) => e.path)).toContain('entrypoint.domain');
    const refused = await call('POST', w(`/apis/${ids.before}/publish`), { comment: 'not yet' });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('is not a domain of this workspace');
    await ok('PUT', w(`/apis/${ids.before}/draft`), { ...saved.draft, entrypoint: { ...saved.draft.entrypoint, domain: 'legacy.example.com' } });
    expect((await ok('POST', w(`/apis/${ids.before}/publish`), { comment: 'moved' })).snapshot.number).toBe(1);
  });

  test('a declarative document follows the same rule', async () => {
    const doc = (domain) => ({ apiVersion: 'otoroshi-apim.io/v1', kind: 'Api', metadata: { name: `declared-${RUN}` }, spec: { version: '1.0.0', name: 'Declared', team: 'Platform', draft: { entrypoint: { domain, contextPath: '/' } } } });
    expect((await call('POST', w('/apply'), doc(`declared-${RUN}.oto.tools`))).status).toBe(400);
    expect((await call('POST', w('/apply'), doc('declared.example.com'))).status).toBe(200);
  });

  test('none: any domain', async () => {
    await ok('PUT', w(''), { api_domains: [] });
    expect((await ok('POST', w('/apis'), { name: 'Anywhere', team_id: ids.team })).draft.entrypoint.domain).toBe('anywhere.oto.tools');
  });
});
