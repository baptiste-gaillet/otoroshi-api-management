// What adopting keeps of the gateway, without it: every field of an Api read into a draft and
// projected again is the same, one setting at a time; a kept setting holds until the product writes
// something else in its place, and never over what is the product's.

import { describe, expect, test } from 'bun:test';
import { diff } from '../server/domain/diff.js';
import { defaultPlan, normalizeDraft } from '../server/domain/model.js';
import { adoptedName, draftFromOtoroshi } from '../server/otoroshi/drift.js';
import { keep, withKept } from '../server/otoroshi/kept.js';
import { CORRELATION_PLUGIN, THREAT_PRESET, buildOtoroshiApi, comparableApi, threatPresetConfig, threatFromPreset } from '../server/otoroshi/projection.js';

const api = { id: 'api_1', name: 'Harbour', version: '1.0.0', workspace_id: 'ws', description: '', tags: [] };
const json = (v) => JSON.parse(JSON.stringify(v));
const onGateway = (edit = () => {}) => {
  const a = json(
    buildOtoroshiApi({
      api,
      draft: normalizeDraft({
        entrypoint: { domain: 'harbour.oto.tools', contextPath: '/v1' },
        backends: [{ id: 'b', name: 'main', targets: [{ hostname: 'echo', port: 8080 }, { hostname: 'other', port: 443, tls: true }] }],
        flows: [{ id: 'f', name: 'main', plugins: [{ plugin: 'cp:otoroshi.next.plugins.OverrideHost' }] }],
        resources: [{ id: 'r', name: 'all', path: '/', backendId: 'b', flowId: 'f' }],
        plans: ['apikey', 'keyless', 'jwt', 'mtls', 'oauth2-local', 'oauth2-remote'].map((kind) => defaultPlan({ id: kind, name: kind, status: 'published', auth: { kind } })),
        settings: { correlationId: false },
      }),
    })
  );
  a.metadata = { created_by: 'external=hand-made' };
  edit(a);
  return a;
};
const again = (a, edit = () => {}) => {
  const draft = draftFromOtoroshi(a);
  edit(draft);
  return json(buildOtoroshiApi({ api: { ...api, name: adoptedName(a) }, draft: json(draft) }));
};
const plan = (a, id) => a.plans.find((p) => p.id === id);
const marks = (c) => !/^metadata\.(created_by|apim_)/.test(c.path);

describe('an Api read into a draft and projected again is the same', () => {
  const EDITS = {
    'nothing': () => {},
    'target port': (a) => (a.backends[0].backend.targets[0].port = 9999),
    'target id': (a) => (a.backends[0].backend.targets[1].id = 'second'),
    'target mTLS': (a) => (a.backends[0].backend.targets[1].tls_config = { certs: ['c'], trusted_certs: ['ca'], enabled: true, loose: false, trust_all: false }),
    'target weight': (a) => (a.backends[0].backend.targets[0].weight = 5),
    'target backup': (a) => (a.backends[0].backend.targets[1].backup = true),
    'target protocol': (a) => (a.backends[0].backend.targets[0].protocol = 'HTTP/2.0'),
    'target address': (a) => (a.backends[0].backend.targets[0].ip_address = '10.0.0.1'),
    'target predicate': (a) => (a.backends[0].backend.targets[0].predicate = { type: 'RegionMatch', region: 'eu' }),
    'backend root and rewrite': (a) => Object.assign(a.backends[0].backend, { root: '/x', rewrite: true }),
    'backend health check': (a) => (a.backends[0].backend.health_check = { enabled: true, url: '/h' }),
    'backend load balancing': (a) => (a.backends[0].backend.load_balancing = { type: 'WeightedBestResponseTime', ratio: 0.3 }),
    'client timeouts': (a) => Object.assign(a.clients_backend_config[0].client, { call_timeout: 1, global_timeout: 2, idle_timeout: 3, connection_timeout: 4, call_and_stream_timeout: 5 }),
    'client retries': (a) => Object.assign(a.clients_backend_config[0].client, { retries: 0, max_errors: 1, backoff_factor: 9 }),
    'client proxy': (a) => (a.clients_backend_config[0].client.proxy = { host: 'p', port: 3128 }),
    'client custom timeouts': (a) => (a.clients_backend_config[0].client.custom_timeouts = [{ path: '/slow', call_timeout: 1 }]),
    'route paths': (a) => (a.routes[0].frontend.domains = ['/a', '/b', '/c']),
    'route headers': (a) => (a.routes[0].frontend.headers = { 'x.dotted': 'y' }),
    'route query': (a) => (a.routes[0].frontend.query = { q: '1' }),
    'route cookies': (a) => (a.routes[0].frontend.cookies = { c: '1' }),
    'route without flow': (a) => (a.routes[0].flow_ref = ''),
    'plugin config': (a) => (a.flows[0].plugins[0].config = { a: 1 }),
    'plugin debug and listeners': (a) => Object.assign(a.flows[0].plugins[0], { debug: true, bound_listeners: ['l'] }),
    'plugin index': (a) => (a.flows[0].plugins[0].plugin_index = { transform_request: 3 }),
    'the request id in one flow of two': (a) => a.flows.push({ id: 'g', name: 'g', plugins: [{ ...a.flows[0].plugins[0], plugin: CORRELATION_PLUGIN }] }),
    'the request id in every flow': (a) => a.flows[0].plugins.push({ ...a.flows[0].plugins[0], plugin: CORRELATION_PLUGIN }),
    'api groups, members, owner': (a) => Object.assign(a, { groups: ['g'], members: [{ ref: 'm', config: {} }], owner: { ref: 'o', config: {} } }),
    'api metadata': (a) => (a.metadata.team = 'x'),
    'api visibility and versions': (a) => Object.assign(a, { visibility: { kind: 'private', config: {} }, versions: ['0.9', '1.0.0'] }),
    'api debug, capture, reporting': (a) => Object.assign(a, { debug_flow: true, capture: true, export_reporting: true }),
    'api documentation': (a) => (a.documentation = { enabled: true, home: { path: '/', content: 'hello' } }),
    'api testing': (a) => (a.testing = { enabled: true, headerKey: 'X-T' }),
    'api hooks and clients': (a) => Object.assign(a, { hooks: [{ ref: 'h', config: {} }], clients: [{ id: 'c', name: 'c' }] }),
    'api name without its version': (a) => (a.name = 'Harbour'),
    'plan restrictions': (a) => (plan(a, 'apikey').access_mode_configuration.restrictions = { enabled: true, allowLast: false, allowed: [{ method: 'GET', path: '/read' }], forbidden: [], notFound: [] }),
    'plan restrictions, keyless': (a) => (plan(a, 'keyless').access_mode_configuration.restrictions = { enabled: true, allowLast: true, allowed: [], forbidden: [{ method: '*', path: '/admin' }], notFound: [] }),
    'plan key template': (a) => Object.assign(plan(a, 'apikey').access_mode_configuration, { tags: ['t'], metadata: { k: 'v' }, allowClientIdOnly: true, constrainedServicesOnly: true, clientNamePattern: 'x', validity: 90000000 }),
    'plan rotation': (a) => (plan(a, 'apikey').access_mode_configuration.rotation = { enabled: true, rotationEvery: 12, gracePeriod: 3, nextSecret: null }),
    'plan throttling strategy': (a) => (plan(a, 'apikey').rate_limiting = { strategy: { id: 'LegacyThrottlingStrategyConfig', throttlingQuota: 5, dailyQuota: 6, monthlyQuota: 7 } }),
    'plan limits': (a) => (plan(a, 'apikey').rate_limiting.strategy = { id: 'FixedWindowStrategyConfig', windowDurationMs: 60000, quota: { window: 3, daily: 4, monthly: 5 } }),
    'plan without limits said': (a) => delete plan(a, 'jwt').rate_limiting,
    'plan labels': (a) => Object.assign(plan(a, 'apikey'), { tags: ['t'], validation: { kind: 'webhook', config: { url: 'u' } }, visibility: { kind: 'private', config: {} }, pricing: { price: 3 } }),
    'plan consumers made on the fly': (a) => Object.assign(plan(a, 'jwt').access_mode_configuration, { subscription_required: false, create_if_missing: true }),
    'plan consumers, nothing said': (a) => ['jwt', 'mtls', 'oauth2-remote'].forEach((k) => delete plan(a, k).access_mode_configuration.subscription_required),
    'plan keyless, nothing said': (a) => delete plan(a, 'keyless').access_mode_configuration.create_if_missing,
    'plan mtls, any': (a) => (plan(a, 'mtls').access_mode_configuration.dn_match = 'any'),
    'plan user metadata': (a) => (plan(a, 'oauth2-remote').access_mode_configuration.user_metadata_key = 'me'),
    'plan plugins': (a) => (plan(a, 'apikey').plugins = { plugins: [{ ...a.flows[0].plugins[0], config: { x: 1 } }], overrides: true, flow_ref: 'f' }),
    'plan plugins around the threat protection': (a) =>
      (plan(a, 'apikey').plugins = {
        plugins: [{ ...a.flows[0].plugins[0], config: { first: 1 } }, { plugin: THREAT_PRESET, enabled: true, debug: true, include: ['/x'], exclude: [], config: { ...threatPresetConfig(threatFromPreset({ waf_config: 'w' })), newer_option: 3 } }, { ...a.flows[0].plugins[0], config: { last: 1 } }],
        overrides: false,
        flow_ref: null,
      }),
  };
  test.each(Object.keys(EDITS))('%s', (name) => {
    const a = onGateway(EDITS[name]);
    const after = again(a);
    expect(diff(comparableApi({ ...a, metadata: {} }), comparableApi({ ...after, metadata: {} }))).toEqual([]);
    // to the letter, but the marks of the product and its names for the clients
    expect(diff(a, after).filter(marks).map((c) => c.path)).toEqual([]);
  });

  test('and the comparison sees each of them: no deployment changes one without saying so', () => {
    const reference = comparableApi(onGateway());
    const unseen = Object.keys(EDITS).filter((name) => name !== 'nothing' && !diff(reference, comparableApi(onGateway(EDITS[name]))).length);
    // the id of a target is an internal reference; what is not said is the default the product writes
    expect(unseen).toEqual(['target id']);
  });
});

describe('a kept setting', () => {
  const product = { a: 1, nested: { b: 2, c: 3 }, whole: null, restrictions: { enabled: false, allowed: [] } };

  test('is what differs, part by part, but for what only makes sense whole', () => {
    const kept = keep(product, { a: 1, nested: { b: 5, d: 'new' }, whole: { x: 1 }, restrictions: { enabled: true, allowed: ['x'] } });
    expect(kept).toEqual([
      { path: ['nested', 'b'], product: 2, gateway: 5 },
      { path: ['nested', 'c'], product: 3 },
      { path: ['nested', 'd'], gateway: 'new' },
      { path: ['whole'], product: null, gateway: { x: 1 } },
      { path: ['restrictions'], product: { enabled: false, allowed: [] }, gateway: { enabled: true, allowed: ['x'] } },
    ]);
    expect(withKept(product, kept)).toEqual({ a: 1, nested: { b: 5, d: 'new' }, whole: { x: 1 }, restrictions: { enabled: true, allowed: ['x'] } });
  });

  test('nothing said and empty are the same', () => {
    expect(keep({ a: null, b: [], c: '' }, { a: '', d: {} })).toEqual([]);
  });

  test('holds until the product writes something else in its place', () => {
    const kept = keep(product, { ...product, a: 9, nested: { b: 8, c: 3 } });
    expect(withKept({ ...product, a: 2 }, kept)).toMatchObject({ a: 2, nested: { b: 8 } });
  });

  test('never over what is the product’s: itself, a part of it, what holds it', () => {
    const owned = [['id'], ['metadata', 'mark']];
    const doc = { id: 'mine', metadata: { mark: 'us', other: 'x' } };
    expect(keep(doc, { id: 'theirs', metadata: { mark: 'them', other: 'y' } }, owned)).toEqual([{ path: ['metadata', 'other'], product: 'x', gateway: 'y' }]);
    const forged = [{ path: ['id'], product: 'mine', gateway: 'theirs' }, { path: ['metadata'], product: doc.metadata, gateway: { mark: 'them' } }, { path: ['metadata', 'mark'], product: 'us', gateway: 'them' }, { path: ['__proto__', 'polluted'], gateway: true }, { path: 'id', gateway: 'x' }, null];
    expect(withKept(doc, forged, owned)).toEqual(doc);
    expect({}.polluted).toBeUndefined();
  });
});
