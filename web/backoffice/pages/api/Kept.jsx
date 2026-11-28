import React from 'react';
import { Badge, Icon } from '../../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr } from '../../../shared/i18n.jsx';

const KINDS = { api: 'API', resource: 'resource', backend: 'backend', target: 'target', plugin: 'plugin', plan: 'plan' };
const NOTHING = Symbol('nothing');
const short = (v) => (v === NOTHING ? null : typeof v === 'string' ? v : JSON.stringify(v));

// every setting the draft keeps from the gateway it was adopted from, with the element it belongs to:
// `where`, the path of that element in the draft; `field`, what holds the setting on it
function keptOf(draft) {
  const out = [];
  const add = (kind, name, where, element) => {
    (element.kept || []).forEach((k, index) =>
      out.push({ kind, name, where, field: 'kept', index, path: (k.path || []).join('.'), gateway: 'gateway' in k ? k.gateway : NOTHING, product: 'product' in k ? k.product : NOTHING })
    );
    if (element.otherPaths?.length) out.push({ kind, name, where, field: 'otherPaths', path: 'frontend.domains', gateway: element.otherPaths, product: NOTHING });
    const own = (element.ownPlugins || []).map((p) => (p.preset ? { preset: 'threat protection', kept: p.kept } : p));
    if (own.length) out.push({ kind, name, where, field: 'ownPlugins', path: 'plugins.plugins', gateway: own, product: NOTHING });
  };
  add('api', '', [], draft);
  draft.resources.forEach((r, i) => add('resource', r.name, ['resources', i], r));
  draft.backends.forEach((b, i) => {
    add('backend', b.name, ['backends', i], b);
    b.targets.forEach((t, j) => add('target', `${b.name} › ${t.hostname}`, ['backends', i, 'targets', j], t));
  });
  draft.flows.forEach((f, i) => f.plugins.forEach((p, j) => add('plugin', `${f.name} › ${String(p.plugin || '').split('.').at(-1)}`, ['flows', i, 'plugins', j], p)));
  draft.plans.forEach((p, i) => add('plan', p.name, ['plans', i], p));
  return out;
}

function drop(draft, entry) {
  const next = structuredClone(draft);
  const element = entry.where.reduce((o, k) => o[k], next);
  if (entry.field === 'kept') element.kept.splice(entry.index, 1);
  if (entry.field !== 'kept' || !element.kept.length) delete element[entry.field];
  return next;
}

export function KeptFromGateway({ draft, setDraft, readOnly }) {
  const all = keptOf(draft);
  const page = useLocalPaging(all, { prefix: 'kept', size: 10, text: (k) => `${tr(KINDS[k.kind])} ${k.name} ${k.path} ${short(k.gateway) || ''}` });
  if (!all.length) return null;
  return (
    <div className="card">
      <div className="card-head">
        <Icon name="download" />
        <h3>{tr('Kept from the gateway')}</h3>
        <Badge>{all.length}</Badge>
      </div>
      <div className="card-body col gap-12">
        <p className="muted small">
          {tr('This API was adopted. What the gateway held and the product has no field for, or would write otherwise, is kept as it was and written back by each deployment. A setting holds until you edit what it replaces in the product; drop it to let the product decide.')}
        </p>
        <ListToolbar paging={page} placeholder={tr('search elements, settings, values')} />
        <div className="table-wrap">
          <table className="table small">
            <thead>
              <tr>
                <th>{tr('Element')}</th>
                <th>{tr('Setting')}</th>
                <th>{tr('Kept')}</th>
                <th>{tr('Instead of')}</th>
                {!readOnly && <th />}
              </tr>
            </thead>
            <tbody>
              {page.items.map((k) => (
                <tr key={`${k.where.join('.')}:${k.field}:${k.index ?? ''}`}>
                  <td>
                    <Badge>{tr(KINDS[k.kind])}</Badge> {k.name}
                  </td>
                  <td className="mono small">{k.path}</td>
                  <td className="mono small" style={{ overflowWrap: 'anywhere', minWidth: 200 }}>
                    {short(k.gateway) ?? <span className="faint">{tr('nothing')}</span>}
                  </td>
                  <td className="mono small faint" style={{ overflowWrap: 'anywhere', minWidth: 200 }}>
                    {short(k.product) ?? tr('nothing')}
                  </td>
                  {!readOnly && (
                    <td>
                      <button className="btn ghost sm" onClick={() => setDraft((d) => drop(d, k))}>
                        {tr('Drop')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager paging={page} total={page.total} />
      </div>
    </div>
  );
}
