// The entities of the gateway a workspace may reference from the plugins of its flows. Many plugins —
// of the core, of the extensions — work with a reference to another entity: the `Authentication` plugin
// an auth module, others a certificate, a workflow, an AI provider… Their form says so: a field with
// `props.optionsFrom`, the admin endpoint that lists the candidates, and `props.optionsTransformer`
// (label `name`, value `id` for every plugin known).
//
// A workspace administrator makes entities usable, kind by kind; an installation administrator for
// every workspace at once. The forms of the plugins offer them; the validation of a draft refuses a
// reference to an entity that is not usable, or that the gateway no longer has. They stay the
// gateway's: read, never written — and the product's own (projected, derived, made by the setup) are
// not among the candidates.
//
// The type of an endpoint: a generic one, `/bo/api/proxy/apis/<group>/<version>/<plural>`, names it by
// its group and its plural, as the gateway declares its kinds (`GET /apis/entities`) — the kinds of
// the extensions alike. The legacy ones need the correspondences below.

import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from '../domain/audit.js';
import { normalizeDraft } from '../domain/model.js';
import { registerTaskHandler } from '../domain/tasks.js';
import { gatewayPlugins, oto, OWNER_MARKER, META } from './client.js';

// the legacy endpoints of the forms, and the generic ones that name a kind the gateway does not
// declare: the type they list, and how their query filters within it
export const CORRESPONDENCES = [
  // the auth modules, all of them or of some types: ?types=basic&types=ldap
  { path: '/api/auths', type: 'security.otoroshi.io/auth-modules', filters: { types: 'type' } },
  // the certificates, all of them or the key pairs: ?keypair=true
  { path: '/api/certificates', type: 'pki.otoroshi.io/certificates', filters: { keypair: 'keypair' } },
  // a form of the core names the certificates under security.otoroshi.io; the gateway declares them
  // under pki.otoroshi.io
  { path: '/apis/security.otoroshi.io/v1/certificates', type: 'pki.otoroshi.io/certificates' },
];

// ---------------------------------------------------------------- the types

const typeOf = (r) => `${r.group}/${r.plural_name}`;

// the kinds the gateway declares, by type
let types = { at: 0, map: null };
export async function gatewayTypes() {
  if (types.map && Date.now() - types.at < 60000) return types.map;
  const r = await oto.listEntities('/apis/entities');
  const map = new Map((r?.resources || []).map((x) => [typeOf(x), { type: typeOf(x), group: x.group, plural: x.plural_name, kind: x.kind, version: x.version?.name || 'v1' }]));
  types = { at: Date.now(), map };
  return map;
}

// the type an endpoint of a form lists, and the filter its query sets — or nothing: an endpoint that
// lists no entity (the plugins), or that nothing maps
export function sourceOf(optionsFrom, known) {
  if (!optionsFrom || typeof optionsFrom !== 'string') return null;
  let url;
  try {
    url = new URL(optionsFrom, 'http://gateway');
  } catch {
    return null;
  }
  const path = url.pathname.replace(/^\/bo\/api\/proxy/, '').replace(/\/$/, '');
  const filterOf = (filters = {}) => {
    const out = {};
    for (const [param, field] of Object.entries(filters)) {
      const values = url.searchParams.getAll(param).filter(Boolean);
      if (values.length) out[field] = values;
    }
    return Object.keys(out).length ? out : null;
  };
  const c = CORRESPONDENCES.find((x) => x.path === path);
  if (c) return { type: c.type, filter: filterOf(c.filters) };
  const m = /^\/apis\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (m && known?.has(`${m[1]}/${m[3]}`)) return { type: `${m[1]}/${m[3]}`, filter: null };
  return null;
}

// the reference fields of a form, walked with the configuration they describe: [{ path, optionsFrom, value }]
export function referencesIn(schema, config, prefix = '') {
  const out = [];
  if (!schema || typeof schema !== 'object') return out;
  for (const [key, spec] of Object.entries(schema)) {
    if (!spec || typeof spec !== 'object') continue;
    const value = config?.[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (spec.props?.optionsFrom) {
      const ids = (Array.isArray(value) ? value : [value]).filter((x) => typeof x === 'string' && x !== '');
      if (ids.length) out.push({ path, optionsFrom: spec.props.optionsFrom, ids });
    } else if (spec.type === 'form' && spec.schema && value && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...referencesIn(spec.schema, value, path));
    } else if (spec.type === 'array' && spec.format === 'form' && spec.schema && Array.isArray(value)) {
      value.forEach((item, i) => out.push(...referencesIn(spec.schema, item, `${path}[${i}]`)));
    }
  }
  return out;
}

// the types the plugins of the gateway reference, with the plugins that do: what a selection offers
export async function referencedTypes() {
  const known = await gatewayTypes();
  const out = new Map();
  const walk = (schema, plugin) => {
    if (!schema || typeof schema !== 'object') return;
    for (const spec of Object.values(schema)) {
      if (!spec || typeof spec !== 'object') continue;
      const source = spec.props?.optionsFrom ? sourceOf(spec.props.optionsFrom, known) : null;
      if (source) {
        const t = out.get(source.type) || { ...known.get(source.type), type: source.type, plugins: [] };
        if (!t.plugins.includes(plugin.name)) t.plugins.push(plugin.name);
        out.set(source.type, t);
      }
      if (spec.schema) walk(spec.schema, plugin);
    }
  };
  for (const p of await gatewayPlugins()) walk(p.config_schema, p);
  return [...out.values()].filter((t) => t.kind).sort((a, b) => a.kind.localeCompare(b.kind));
}

// ---------------------------------------------------------------- the entities of a type

const summaryOf = (e) => ({
  id: e.id ?? e.clientId,
  name: e.name ?? e.clientName ?? e.id ?? '',
  description: e.description || e.desc || '',
  // what a form filters on: the type of an auth module (basic, ldap, oauth2…), whether a certificate is a
  // key pair
  attributes: { ...(typeof e.type === 'string' ? { type: e.type } : {}), ...(typeof e.keypair === 'boolean' ? { keypair: e.keypair } : {}) },
});

let lists = new Map();
// the entities of a type on the gateway, but the product's own; null when the gateway does not answer
export async function candidates(type, { fresh = false } = {}) {
  const t = (await gatewayTypes()).get(type);
  if (!t) throw badRequest(`${type} is not a kind of entity the gateway declares`);
  const cached = lists.get(type);
  if (!fresh && cached && Date.now() - cached.at < 10000) return cached.list;
  const raw = await oto.listEntities(`/apis/${t.group}/${t.version}/${t.plural}`).catch(() => null);
  if (!Array.isArray(raw)) return null;
  const list = raw.filter((e) => e?.metadata?.[META.createdBy] !== OWNER_MARKER).map(summaryOf).filter((e) => e.id);
  lists.set(type, { at: Date.now(), list });
  return list;
}

// ---------------------------------------------------------------- the selection

const scopeOf = (row) => (row.workspace_id ? 'workspace' : 'installation');

// what a workspace may use — its own and the installation's —; null: the installation's alone
export async function selection(workspaceId = null) {
  const rows = workspaceId
    ? await db`select * from gateway_entity_refs where workspace_id = ${workspaceId} or workspace_id is null order by type, name`
    : await db`select * from gateway_entity_refs where workspace_id is null order by type, name`;
  return rows.map((r) => ({ type: r.type, id: r.entity_id, name: r.name, attributes: r.attributes || {}, scope: scopeOf(r) }));
}

// the selection of a workspace — or of the installation — replaced: each entity a candidate of a type
// the plugins reference, read from the gateway, which has to answer
export async function setSelection(ctx, workspaceId, items) {
  if (!Array.isArray(items)) throw badRequest('items: a list of { type, id }');
  const offered = new Map((await referencedTypes()).map((t) => [t.type, t]));
  const rows = [];
  for (const item of items) {
    if (!item?.type || !item?.id) throw badRequest('each item has a type and an id');
    if (!offered.has(item.type)) throw badRequest(`${item.type} is not a kind of entity a plugin of the gateway references`);
    const list = await candidates(item.type, { fresh: true });
    if (!list) throw badRequest('the gateway does not answer: entities are made usable once it does');
    const e = list.find((x) => x.id === item.id);
    if (!e) throw badRequest(`the gateway has no ${offered.get(item.type).kind} ${item.id} the product may reference`);
    if (!rows.some((r) => r.type === item.type && r.id === e.id)) rows.push({ type: item.type, id: e.id, name: e.name, attributes: e.attributes });
  }
  await db.begin(async (tx) => {
    if (workspaceId) await tx`delete from gateway_entity_refs where workspace_id = ${workspaceId}`;
    else await tx`delete from gateway_entity_refs where workspace_id is null`;
    for (const r of rows) {
      await tx`insert into gateway_entity_refs (workspace_id, type, entity_id, name, attributes, created_by)
        values (${workspaceId}, ${r.type}, ${r.id}, ${r.name}, ${r.attributes}, ${ctx.user?.email || null})`;
    }
  });
  await audit(ctx, {
    action: 'gateway.entities.update',
    workspaceId: workspaceId || null,
    entityKind: workspaceId ? 'workspace' : 'installation',
    entityId: workspaceId || 'installation',
    summary: `${rows.length} entit${rows.length === 1 ? 'y' : 'ies'} of the gateway usable ${workspaceId ? 'in the workspace' : 'in every workspace'}`,
    data: { items: rows.map((r) => ({ type: r.type, id: r.id })) },
  });
  return selection(workspaceId);
}

// what a field of a form offers: the usable entities of the type its endpoint lists, filtered as its
// query says, their names as the gateway says them now — and whether the gateway still has each
export async function optionsFor(workspaceId, optionsFrom) {
  const known = await gatewayTypes().catch(() => null);
  const source = known ? sourceOf(optionsFrom, known) : null;
  if (!source) return { known: false, options: [] };
  const t = known.get(source.type);
  // read again: a form asks once, and says what the gateway has now
  const live = await candidates(source.type, { fresh: true }).catch(() => null);
  const options = (await selection(workspaceId))
    .filter((s) => s.type === source.type)
    .map((s) => {
      const now = live?.find((e) => e.id === s.id);
      return { id: s.id, name: now?.name || s.name, scope: s.scope, attributes: now?.attributes || s.attributes, present: live ? !!now : null };
    })
    .filter((o) => !source.filter || Object.entries(source.filter).every(([field, values]) => values.includes(String(o.attributes?.[field]))));
  return { known: true, type: source.type, kind: t?.kind || source.type, options };
}

// the references of the plugins of a flow, or of a policy group, that a workspace may not make: an
// entity that is not usable in it, or one the gateway no longer has. [{ path, message }]
// the references of plugins to entities of a kind the gateway declares: the plugin, the field, the
// type, the ids
function* referencesOf(plugins, catalog, known) {
  for (const p of plugins || []) {
    if (!p?.plugin || !p.config || typeof p.config !== 'object') continue;
    const meta = catalog.find((x) => x.id === p.plugin);
    if (!meta?.config_schema) continue;
    for (const ref of referencesIn(meta.config_schema, p.config)) {
      const source = sourceOf(ref.optionsFrom, known);
      if (source) yield { meta, ref, type: source.type };
    }
  }
}

export async function referenceProblems(workspaceId, plugins, { path = '', label = '' } = {}) {
  if (!(plugins || []).some((p) => p?.plugin && p.config && typeof p.config === 'object')) return [];
  const catalog = await gatewayPlugins().catch(() => []);
  const known = await gatewayTypes().catch(() => null);
  if (!catalog.length || !known) return [];
  const usable = await selection(workspaceId);
  const problems = [];
  for (const { meta, ref, type } of referencesOf(plugins, catalog, known)) {
    const kind = known.get(type)?.kind || type;
    const live = await candidates(type).catch(() => null);
    for (const id of ref.ids) {
      const at = `${path}${path ? '.' : ''}${meta.name}.${ref.path}`;
      const who = `${label ? `${label}: ` : ''}${meta.name}`;
      if (!usable.some((u) => u.type === type && u.id === id)) {
        problems.push({ path: at, message: `${who} references the ${kind} ${id}, which this workspace may not use — make it usable in Workspace settings › Gateway entities` });
      } else if (live && !live.some((e) => e.id === id)) {
        problems.push({ path: at, message: `${who} references the ${kind} ${id}, which the gateway no longer has` });
      }
    }
  }
  return problems;
}

// An installation that upgrades to the selection: the entities the drafts of a workspace — its APIs,
// its policy groups — already reference are made usable there, those the gateway has, so that they go
// on being published. Once (a migration queues it), when the gateway answers; idempotent.
export async function adoptReferenced() {
  const configured = (plugins) => plugins.filter((p) => p?.plugin && p.config && typeof p.config === 'object' && Object.keys(p.config).length);
  const drafts = [
    ...(await db`select workspace_id, draft from apis`).map((r) => ({ ws: r.workspace_id, plugins: configured(normalizeDraft(r.draft).flows.flatMap((f) => f.plugins || [])) })),
    ...(await db`select workspace_id, draft from policy_groups`).map((r) => ({ ws: r.workspace_id, plugins: configured(r.draft?.plugins || []) })),
  ].filter((d) => d.plugins.length);
  // a new installation: nothing to read from the gateway
  if (!drafts.length) return { made: 0 };
  const catalog = await gatewayPlugins();
  const known = await gatewayTypes();
  if (!catalog.length || !known?.size) throw new Error('the gateway does not answer: its plugins and its kinds are needed');
  let made = 0;
  for (const { ws, plugins } of drafts) {
    for (const { ref, type } of referencesOf(plugins, catalog, known)) {
      const live = await candidates(type);
      if (!live) throw new Error('the gateway does not answer: its entities are needed');
      for (const id of ref.ids) {
        const e = live.find((x) => x.id === id);
        if (!e) continue;
        const rows = await db`insert into gateway_entity_refs (workspace_id, type, entity_id, name, attributes, created_by)
          values (${ws}, ${type}, ${id}, ${e.name || ''}, ${e.attributes || {}}, ${'upgrade'})
          on conflict ((coalesce(workspace_id, '')), type, entity_id) do nothing returning entity_id`;
        made += rows.length;
      }
    }
  }
  return { made };
}

registerTaskHandler('adopt_gateway_entity_refs', () => adoptReferenced());
