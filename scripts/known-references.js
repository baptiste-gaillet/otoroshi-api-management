#!/usr/bin/env bun
// Keeps server/otoroshi/known-references.js in step with the backoffice of Otoroshi: reads the forms of
// its plugins (javascript/src/forms/ng_plugins), finds each field that references an entity
// (`optionsFrom`) — its path in the configuration, its endpoint, one id or several —, and says what the
// list of the product misses, or holds that the forms no longer do.
//
//   bun scripts/known-references.js ../otoroshi
//
// A form the admin API already describes with its references needs no entry: the list completes only
// the descriptions that lack them (GET /api/gateway/plugins/<id> says which).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { KNOWN_REFERENCES } from '../server/otoroshi/known-references.js';

const root = process.argv[2] || '../otoroshi';
const dir = join(root, 'otoroshi', 'javascript', 'src', 'forms', 'ng_plugins');

// the reference fields of a form: the keys of the objects it nests, followed by their indentation
function referencesOf(src) {
  const out = [];
  const stack = [];
  for (const line of src.split('\n')) {
    const indent = line.length - line.trimStart().length;
    const key = /^\s*([A-Za-z_$][\w$]*)\s*:\s*\{/.exec(line);
    if (key) {
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      stack.push({ indent, key: key[1] });
    }
    const from = /optionsFrom:\s*'([^']+)'/.exec(line);
    if (from) {
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      const chain = stack.map((s) => s.key).filter((k) => !['props', 'config_schema', 'schema', 'flow'].includes(k));
      out.push({ path: chain.join('.'), optionsFrom: from[1] });
    }
  }
  return out;
}

const found = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  const src = readFileSync(join(dir, file), 'utf8');
  if (!src.includes('optionsFrom')) continue;
  const id = /id:\s*'([^']+)'/.exec(src)?.[1];
  if (!id || !id.startsWith('cp:')) continue;
  for (const r of referencesOf(src)) found.push({ id, file, path: r.path, optionsFrom: r.optionsFrom });
}

const known = Object.entries(KNOWN_REFERENCES).flatMap(([id, k]) => k.references.map((r) => ({ id, path: r.path, optionsFrom: r.optionsFrom })));
const key = (r) => `${r.id} ${r.path}`;
const missing = found.filter((f) => !known.some((k) => key(k) === key(f)) && !f.optionsFrom.includes('/api/tunnels'));
const gone = known.filter((k) => !found.some((f) => key(f) === key(k)));
const changed = found.filter((f) => known.some((k) => key(k) === key(f) && k.optionsFrom.split('?')[0] !== f.optionsFrom.split('?')[0]));

console.log(`${found.length} reference fields in ${new Set(found.map((f) => f.file)).size} forms of ${dir}; ${known.length} in the list`);
for (const m of missing) console.log(`  missing  ${m.id}  ${m.path}  ${m.optionsFrom}  (${m.file})`);
for (const c of changed) console.log(`  changed  ${c.id}  ${c.path}  now ${c.optionsFrom}`);
for (const g of gone) console.log(`  not in the forms  ${g.id}  ${g.path}${g.id === 'cp:otoroshi.next.plugins.AuthModule' ? '  (its form is a wizard: kept)' : ''}`);
if (!missing.length && !changed.length) console.log('  the list follows the forms');
