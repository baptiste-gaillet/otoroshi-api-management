// Audit trail exporters: the trail written by the admin api leaves the product in batches, to a
// SIEM or a log pipeline, like Otoroshi's data exporters do for its events. Each exporter keeps a
// cursor: at least once, in order, nothing lost while the target is down.

import { db, newId, slugify } from '../db/index.js';
import { badRequest, conflict, notFound } from '../http/router.js';
import { MANAGED_MESSAGE } from './declared.js';
import { audit } from './audit.js';
import { openValues, sealValues } from './secrets.js';
import { observeDelivery } from '../metrics/instance.js';

// the headers of an exporter (the token of the SIEM...) are sealed at rest
const opened = (e) => e && { ...e, headers: openValues(e.headers) };

export async function listExporters() {
  return (await db`select e.*, (select max(id) from audit_events) - e.cursor as lag from audit_exporters e order by e.name`).map(opened);
}

// one of them, as listed: how far behind the trail it is
export async function showExporter(id) {
  const rows = await db`select e.*, (select max(id) from audit_events) - e.cursor as lag from audit_exporters e where e.id = ${id}`;
  if (!rows[0]) throw notFound('exporter not found');
  return opened(rows[0]);
}

export async function getExporter(id) {
  const rows = await db`select * from audit_exporters where id = ${id}`;
  if (!rows[0]) throw notFound('exporter not found');
  return opened(rows[0]);
}

export async function saveExporter(ctx, input, existing = null) {
  if (existing?.managed_by) throw conflict(`this exporter is ${MANAGED_MESSAGE}`, { managed_by: existing.managed_by });
  if (!input.url) throw badRequest('url is required');
  try {
    new URL(input.url);
  } catch (e) {
    throw badRequest('invalid url');
  }
  const v = { ...existing, ...input };
  if (existing) {
    const rows = await db`update audit_exporters set name = ${v.name || v.url}, workspace_id = ${v.workspace_id || null}, url = ${v.url},
        headers = ${sealValues(v.headers)}, actions = ${v.actions || []}, enabled = ${v.enabled !== false}, batch_size = ${v.batch_size || 100}
      where id = ${existing.id} returning *`;
    await audit(ctx, { action: 'audit.exporter.update', entityKind: 'audit_exporter', entityId: existing.id, summary: `audit exporter ${v.name} updated` });
    return opened(rows[0]);
  }
  // a new exporter starts from now on, unless asked to replay the whole trail
  const start = input.from_beginning ? 0 : (await db`select coalesce(max(id), 0)::bigint as m from audit_events`)[0].m;
  const id = newId('aexp');
  const rows = await db`insert into audit_exporters (id, name, workspace_id, url, headers, actions, enabled, batch_size, cursor)
    values (${id}, ${v.name || v.url}, ${v.workspace_id || null}, ${v.url}, ${sealValues(v.headers)}, ${v.actions || []}, ${v.enabled !== false}, ${v.batch_size || 100}, ${start})
    returning *`;
  await audit(ctx, { action: 'audit.exporter.create', entityKind: 'audit_exporter', entityId: id, summary: `audit exporter ${rows[0].name} created` });
  return opened(rows[0]);
}

export async function deleteExporter(ctx, ex) {
  if (ex.managed_by) throw conflict(`this exporter is ${MANAGED_MESSAGE}`, { managed_by: ex.managed_by });
  await db`delete from audit_exporters where id = ${ex.id}`;
  await audit(ctx, { action: 'audit.exporter.delete', entityKind: 'audit_exporter', entityId: ex.id, summary: `audit exporter ${ex.name} deleted` });
}

function matches(ex, e) {
  if (ex.workspace_id && e.workspace_id !== ex.workspace_id) return false;
  if (!ex.actions?.length) return true;
  return ex.actions.some((p) => e.action.startsWith(p));
}

async function post(ex, events) {
  const res = await fetch(ex.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ex.headers || {}) },
    body: JSON.stringify(events.map((e) => ({ '@type': 'ApimAuditEvent', '@id': String(e.id), '@timestamp': e.at, ...e }))),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`${ex.url} answered ${res.status}`);
}

export async function deliver(ex) {
  const events = await db`select * from audit_events where id > ${ex.cursor} order by id limit ${ex.batch_size}`;
  if (!events.length) return { delivered: 0 };
  const selected = events.filter((e) => matches(ex, e));
  const last = events[events.length - 1].id;
  try {
    if (selected.length) {
      await post(ex, selected);
      observeDelivery('audit', true);
    }
    await db`update audit_exporters set cursor = ${last}, last_error = null, delivered = delivered + ${selected.length},
      last_delivery_at = case when ${selected.length} > 0 then now() else last_delivery_at end where id = ${ex.id}`;
    return { delivered: selected.length, cursor: last };
  } catch (e) {
    // the cursor does not move: the batch is delivered again at the next tick
    observeDelivery('audit', false);
    await db`update audit_exporters set last_error = ${e.message} where id = ${ex.id}`;
    return { error: e.message };
  }
}

export async function deliverAll() {
  const exporters = (await db`select * from audit_exporters where enabled = true`).map(opened);
  for (const ex of exporters) {
    // drain the backlog, a few batches per tick
    for (let i = 0; i < 10; i++) {
      const r = await deliver({ ...ex, ...(await getExporter(ex.id)) });
      if (!r.delivered && !r.cursor) break;
      if (r.error) break;
    }
  }
}

export async function testExporter(ex) {
  try {
    await post(ex, [{ id: 0, at: new Date().toISOString(), action: 'audit.exporter.test', summary: 'test event from otoroshi-api-management', actor: {}, data: {} }]);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---------------------------------------------------------------- declared by the installation

const INSTALLATION = { via: 'installation' };
const declaredId = (name) => `aexp_installation_${slugify(name)}`;

async function workspaceIdOf(x) {
  if (!x.workspace) return { id: null };
  const ws = (await db`select id from workspaces where slug = ${x.workspace} or id = ${x.workspace}`)[0];
  return ws ? { id: ws.id } : null;
}

// the exporters the installation owns, made or changed as declared — their cursor kept —, the ones no
// longer declared deleted. Several instances starting at once do the same, once
export async function syncManagedExporters(list = []) {
  const kept = [];
  for (const x of list) {
    const ws = await workspaceIdOf(x);
    if (!ws) {
      console.warn(`[apim] audit exporter ${x.name}: the workspace ${x.workspace} does not exist — left aside until it does`);
      continue;
    }
    const id = declaredId(x.name);
    kept.push(id);
    const start = x.fromBeginning ? 0 : (await db`select coalesce(max(id), 0)::bigint as m from audit_events`)[0].m;
    const made = await db`insert into audit_exporters (id, name, workspace_id, url, headers, actions, enabled, batch_size, cursor, managed_by)
      values (${id}, ${x.name}, ${ws.id}, ${x.url}, ${sealValues(x.headers || {})}, ${x.actions || []}, ${x.enabled !== false}, ${x.batchSize || 100}, ${start}, 'installation')
      on conflict (id) do nothing returning id`;
    if (made.length) {
      await audit(INSTALLATION, { action: 'audit.exporter.create', entityKind: 'audit_exporter', entityId: id, summary: `audit exporter ${x.name} declared by the installation` });
      continue;
    }
    const before = await getExporter(id);
    const same = before.managed_by === 'installation' && before.name === x.name && before.url === x.url && (before.workspace_id || null) === ws.id && before.enabled === (x.enabled !== false) &&
      before.batch_size === (x.batchSize || 100) && JSON.stringify(before.actions || []) === JSON.stringify(x.actions || []) && JSON.stringify(before.headers || {}) === JSON.stringify(x.headers || {});
    if (same) continue;
    await db`update audit_exporters set name = ${x.name}, workspace_id = ${ws.id}, url = ${x.url}, headers = ${sealValues(x.headers || {})}, actions = ${x.actions || []},
      enabled = ${x.enabled !== false}, batch_size = ${x.batchSize || 100}, managed_by = 'installation' where id = ${id}`;
    await audit(INSTALLATION, { action: 'audit.exporter.update', entityKind: 'audit_exporter', entityId: id, summary: `audit exporter ${x.name} declared by the installation, changed` });
  }
  const gone = await db`delete from audit_exporters where managed_by = 'installation' and not (id = any(${`{${kept.join(',')}}`}::text[])) returning id, name`;
  for (const g of gone) await audit(INSTALLATION, { action: 'audit.exporter.delete', entityKind: 'audit_exporter', entityId: g.id, summary: `audit exporter ${g.name} no longer declared by the installation` });
  return { kept: kept.length, deleted: gone.length };
}

// an exporter declared as a first value: made once — when none has its name —, then the console's
export async function seedExporter(x) {
  if ((await db`select 1 from audit_exporters where name = ${x.name}`).length) return false;
  const ws = await workspaceIdOf(x);
  if (!ws) {
    console.warn(`[apim] audit exporter ${x.name}: the workspace ${x.workspace} does not exist — left aside until it does`);
    return false;
  }
  await saveExporter(INSTALLATION, { name: x.name, url: x.url, headers: x.headers || {}, actions: x.actions || [], enabled: x.enabled !== false, batch_size: x.batchSize || 100, workspace_id: ws.id, from_beginning: !!x.fromBeginning });
  return true;
}

