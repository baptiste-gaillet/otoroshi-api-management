// What an adopted Api holds that the product has no field for — the mTLS of a target, a health
// check, a matcher, the settings of a client… — or that the product would write otherwise, is kept
// in the draft as the gateway had it, on the element it belongs to (`kept`), and written back by the
// projection: adopting overwrites nothing.
//
// Each kept setting remembers what the product wrote in its place when it was adopted. It holds as
// long as the product still would write that: edit the setting in the product, and the product's
// value is the one that goes.
//
//   { path: ['backend', 'health_check'], product: null, gateway: { enabled: true, … } }
//
// without `gateway`, the gateway had nothing there; without `product`, the product writes nothing.

import { stable } from '../domain/diff.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// nothing said, for the gateway: absent or empty read the same
const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
const same = (a, b) => stable(a) === stable(b);

// settings that only make sense whole: half of one and half of the other is neither
const WHOLE = new Set(['documentation', 'pricing', 'restrictions', 'rate_limiting', 'rotation', 'load_balancing', 'health_check', 'tls_config', 'predicate', 'proxy', 'validation', 'visibility', 'plugin_index', 'cache_connection_settings', 'headers', 'query', 'cookies', 'owner']);

// a draft is edited by its producers: what is the product's to say — the id of an Api, its marks —
// is never kept, neither itself, nor a part of it, nor what holds it
const startsWith = (path, prefix) => prefix.every((k, i) => path[i] === k);
const isOwned = (path, owned) => owned.some((o) => startsWith(path, o) || startsWith(o, path));

// the settings of `gateway` that writing `product` would change; `owned`: the paths that are the product's
export function keep(product, gateway, owned = []) {
  const out = [];
  const walk = (p, g, path) => {
    if (owned.some((o) => startsWith(path, o))) return;
    if (same(p, g) || (isEmpty(p) && isEmpty(g))) return;
    if (isObj(p) && isObj(g) && !WHOLE.has(path.at(-1))) {
      for (const k of new Set([...Object.keys(p), ...Object.keys(g)])) walk(p[k], g[k], [...path, k]);
      return;
    }
    out.push({ path, ...(p === undefined ? {} : { product: p }), ...(g === undefined ? {} : { gateway: g }) });
  };
  walk(product, gateway, []);
  return out;
}

const at = (doc, path) => path.reduce((o, k) => (isObj(o) ? o[k] : undefined), doc);

// whether a kept setting still holds: the product would still write what it did at the adoption
export const holds = (entry, product) => same(at(product, entry.path), entry.product);

// what the product writes, with the settings kept from the gateway
export function withKept(product, kept, owned = []) {
  if (!Array.isArray(kept) || !kept.length) return product;
  const out = structuredClone(product);
  for (const entry of kept) {
    if (!Array.isArray(entry?.path) || !entry.path.length || entry.path.some((k) => typeof k !== 'string' || k === '__proto__')) continue;
    if (isOwned(entry.path, owned) || !holds(entry, product)) continue;
    let node = out;
    for (const k of entry.path.slice(0, -1)) node = isObj(node[k]) ? node[k] : (node[k] = {});
    const last = entry.path.at(-1);
    if ('gateway' in entry) node[last] = structuredClone(entry.gateway);
    else delete node[last];
  }
  return out;
}
