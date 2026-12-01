#!/usr/bin/env bun
// apim — the command line of otoroshi-api-management, in the manner of otoroshictl/kubectl.
// It only talks to the admin api: every action of the console replays from here.
//
//   APIM_URL=http://localhost:9000 APIM_TOKEN=... bun cli/apim.js <command>
//
// The compiled binary is the command line too: otoroshi-apim <command> (server/bin.js).

import YAML from 'yaml';
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { inlinePageFiles, inlinePortalFiles } from '../server/domain/page-files.js';
import { SETUP_HELP, failed, formatSetup, setupRequest } from './setup.js';

const HELP = `otoroshi-apim — the command line of otoroshi-api-management

Usage: otoroshi-apim <command> [args] [--flags]    the executable: the command line, and
       otoroshi-apim [serve]                      the server, with the roles of APIM_ROLES
       otoroshi-apim setup [flags]                the setup of the gateway, in process (no server needed)
       mise run cli <command> [args] [--flags]    from a clone of the repository (bun cli/apim.js)

Global flags / env:
  --url <url>        APIM_URL      (default http://localhost:9000)
  --token <token>    APIM_TOKEN    (an api token from the console, or the bootstrap admin token)
  -o, --output       json | yaml | table (default table)

Commands:
  whoami
  users list [--console|--portal] [--q text]
                                       the accounts of the installation (an installation administrator's) and
                                       where they reach: the console of a workspace, its portal — or both
  users delete <email|id>              a person deleted: their personal applications closed and deleted, their access gone
  email test [<address>]               an email through the transport of the installation (default: to you)
  email deliveries [--q text] [--status sent|failed]   the emails sent, and the ones that failed
  webhooks list <ws>                   the webhooks of a workspace: their events, their state
  webhooks add <ws> --url u [--name n] [--types a,b]   a webhook (default: every write); its secret printed once
  webhooks test|delete|secret|rotate <ws> <id>
  webhooks deliveries <ws> <id> [--status pending|succeeded|failed] [--q text]
  webhooks redeliver <ws> <id> <delivery>   one delivery again, its same id
  webhooks recover <ws> <id> --since <date> the failed since a date, replayed
  messages list <ws> [--status open|closed] [--q text]   the conversations of the portal one answers
  messages show <ws> <id>              a conversation and its messages
  messages reply <ws> <id> (--text t | -f text.md)
  messages close|reopen <ws> <id>
  gateway status
  metrics                              the metrics of the instance that answers, as Prometheus reads them
  gateway setup                        what the product needs on the gateway, created or repaired:
${SETUP_HELP}
  workspaces list
  gateway-entities list (<ws> | --installation)
                                       the entities of the gateway the flows may reference: a workspace's and
                                       every workspace's (--installation, these alone)
  gateway-entities kinds (<ws> | --installation)
                                       the kinds of entity the plugins of the gateway reference
  gateway-entities candidates (<ws> | --installation) <type>
                                       the entities of a kind on the gateway (type: group/plural, e.g.
                                       security.otoroshi.io/auth-modules), each usable or not
  gateway-entities add|remove (<ws> | --installation) <type> <id>
  workspaces domains <ws> [<domain>… | --none]
                                       the domains its APIs may be served on (api.example.com, *.example.com):
                                       printed, set, or none (any domain)
  members list <ws> [--console|--portal] [--q text]
                                       the people of a workspace, their roles and their metadata: the members
                                       of its console (admin, producer, viewer), the users of its portal
  members requests <ws> [--status pending|accepted|rejected|all] [--q text]
                                       the people who ask to join the portal (default: the ones waiting)
  members show <ws> <request|email>    a request: the answers, the motivation, the earlier requests
  members accept <ws> <request|email> [--message m]
  members reject <ws> <request|email> [--message m] [--never]
                                       declined: they may ask again after the delay of the portal, or --never
  apis list <ws>
  apis get <ws> <api> [--kubernetes [--namespace ns]]
                                       the declarative document of an api-version (-o yaml), for apply and the
                                       remote catalogs; --kubernetes, the same as a resource Api of the controller
  apis changes <ws> <api>              what the draft changes since the last snapshot
  apis publish <ws> <api> [--comment c] [--deploy]
  apis deploy <ws> <api> [--snapshot n] [--dry-run]
  apis undeploy <ws> <api>
  apis placement <ws> <api> [--categories a,b] [--featured true|false]   where it stands in the catalogue
  apis reviews <ws> <api>              the reviews of its consumers, the hidden ones too
  announcements list <ws> <api>        the announcements of an api, across its versions
  announcements publish <ws> <api> --title t [-f text.md] [--quiet]
                                       published at once, its subscribers told (not with --quiet)
  announcements show <ws> <api> <id>   one of them, its text in Markdown
  announcements delete <ws> <api> <id>
  apis snapshots <ws> <api>
  apis export-snapshot <ws> <api> [--snapshot n]   a snapshot as a promotion document (default: the deployed one)
  promote <ws> -f <file> [--dry-run] [--deploy] [--replace-draft]
                                       take a promoted snapshot on this installation
  promote <ws> <api> --to <url> --to-token <token> [--to-workspace ws] [--snapshot n] [--dry-run] [--deploy] [--replace-draft]
                                       send a snapshot of this installation to the next one
  apply <ws> -f <file.yaml|json> [--publish] [--deploy] [--managed-by <source>]
  portal pull <ws> [dir]               the design of the portal (its draft) into a folder: portal.yaml, its
                                       pages, templates, styles, script and assets beside (default ./portal)
  portal push <ws> [dir] [--publish] [--comment c] [--watch] [--force]
                                       the folder into the draft of the design (and a version with --publish);
                                       --watch pushes again on every change, and prints the preview link;
                                       --force takes over a design a catalog owns
  portal preview <ws>                  a link to the portal showing the draft, for an hour
  portal publish <ws> [--comment c]    a version of the design, from the draft
  portal versions <ws>
  policy-groups list <ws>              the groups, their latest version, the apis that pin them and the ones behind
  policy-groups upgrade <ws> <group> [--publish] [--deploy]
                                       move the apis behind to its latest version: their drafts, and on demand
                                       their snapshots and their deployments (where they run)
  shared-resources list <ws>
  shared-resources upgrade <ws> <resource> [--publish] [--deploy]
  dictionaries list <ws>
  dictionaries get <ws> <name>         its values, and the expression that reads them
  dictionaries set <ws> <name> -f values.json [--description d]   a static dictionary, created or replaced
  dictionaries refresh <ws> <name>     read again from its source
  dictionaries delete <ws> <name>
  subscriptions list <ws> [--status s] [--api id]
  subscriptions accept|reject|suspend|resume|close <ws> <id> [--message m]
  subscriptions resync <ws> <id>       project the subscription on the gateway again
  subscriptions ending <ws> <id> <date|none>   the end date of a subscription (past: it expires; none: renewed)
  subscriptions renew <ws> <id>        another term for a subscription with one, the same keys (from its end, or from now once ended)
  subscriptions renewal <ws> <id> accept|decline [--message m]   the review of a renewal a consumer asked for
  subscriptions usage <ws> <id>        the usage billed: the batches of calls sent to the meter of the payment provider
  subscriptions transfer <ws> <id> --plan <plan> [--api <api>]
  applications list <ws>
  drift <ws>                            run drift detection and print the reports
  reports usage <ws> [--period last-month | --from 2026-10-01 --to 2026-10-31]
          [--by api|plan|application|team|subscription] [--split month|week|day] [--compare]
          [--api id] [--plan id] [--application id] [--team id] [--subscription id]
          [-o table|json|yaml|xlsx|csv] [--out file]
                                       the calls of a period, as the usage billing counts them, with the
                                       prices of the plans; xlsx and csv written to --out (or the name
                                       the server gives) — the periods are in UTC
  audit <ws> [--limit n] [--q text]
  export <ws>                           full export, re-importable
  import <ws> -f <file>
`;

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('-')) flags[k] = argv[++i];
      else flags[k] = true;
    } else if (a === '-o' || a === '-f') {
      flags[a === '-o' ? 'output' : 'file'] = argv[++i];
    } else args.push(a);
  }
  return { args, flags };
}

const { args, flags } = parseArgs(process.argv.slice(2));
const URL_BASE = (flags.url || process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = flags.token || process.env.APIM_TOKEN;
const OUTPUT = flags.output || 'table';

const call = (method, path, body) => callAt(URL_BASE, TOKEN, method, path, body);

async function callAt(base, token, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = text;
  }
  if (!res.ok) {
    const details = data?.details?.errors ? `\n  - ${data.details.errors.map((e) => e.message).join('\n  - ')}` : data?.details ? ` (${JSON.stringify(data.details)})` : '';
    throw new Error(`${res.status} ${data?.error || text}${details}`);
  }
  return data;
}

function print(data, columns) {
  if (OUTPUT === 'json') return console.log(JSON.stringify(data, null, 2));
  if (OUTPUT === 'yaml') return console.log(YAML.stringify(data));
  if (!columns || !Array.isArray(data)) return console.log(YAML.stringify(data));
  const rows = data.map((d) => columns.map(([, f]) => String(typeof f === 'function' ? f(d) : d[f] ?? '')));
  const widths = columns.map(([h], i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(line(columns.map(([h]) => h.toUpperCase())));
  rows.forEach((r) => console.log(line(r)));
}

function readDocs(file) {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json')) {
    const d = JSON.parse(text);
    return Array.isArray(d) ? d : [d];
  }
  return YAML.parseAllDocuments(text).map((d) => d.toJSON()).filter(Boolean);
}

// the design of a portal written into a folder: its texts as files, its assets as files, portal.yaml
// naming them — the same folder a remote catalog reads
async function pullPortal(w, dir) {
  const doc = await call('GET', `/workspaces/${need(w, '<ws>')}/portal/document`);
  const spec = doc.spec;
  const files = [];
  const put = (rel, content) => {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    files.push(rel);
    return { file: rel };
  };
  const texts = (o, name) => Object.fromEntries(Object.entries(o || {}).filter(([, t]) => t).map(([lang, t]) => [lang, put(`${name}.${lang}.md`, t)]));
  const out = { apiVersion: doc.apiVersion, kind: doc.kind, metadata: { name: doc.metadata.name }, spec: { ...spec } };
  out.spec.home = { ...spec.home, markdown: texts(spec.home?.markdown, 'home'), blocks: (spec.home?.blocks || []).map((b, i) => (b.content ? { ...b, content: texts(b.content, `home/block-${i + 1}`) } : b)) };
  out.spec.pages = (spec.pages || []).map((p) => ({ ...p, content: texts(p.content, `pages/${p.slug}`) }));
  out.spec.templates = Object.fromEntries(Object.entries(spec.templates || {}).map(([k, v]) => [k, texts(v, `templates/${k}`)]));
  out.spec.css = spec.css ? put('styles.css', spec.css) : '';
  out.spec.script = spec.script ? put('script.js', spec.script) : '';
  out.spec.assets = [];
  for (const a of spec.assets || []) {
    const got = await call('GET', `/workspaces/${w}/portal/assets/${a.hash}`);
    put(a.path, Buffer.from(got.data, 'base64'));
    out.spec.assets.push({ path: a.path, file: a.path });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'portal.yaml'), `# the design of the portal of ${w}: apim portal push ${w} ${dir} writes it back\n${YAML.stringify(out)}`);
  return `portal ${w}: portal.yaml and ${files.length} file(s) in ${dir}`;
}

// a folder pushed into the draft of the design: its files inlined, the assets the portal already holds
// named by their digest only
async function pushPortal(w, dir, { publish = false, comment = '', force = false } = {}) {
  const file = join(dir, 'portal.yaml');
  if (!existsSync(file)) throw new Error(`no portal.yaml in ${dir}: apim portal pull ${w} ${dir} writes one`);
  const doc = YAML.parse(readFileSync(file, 'utf8'));
  await inlinePortalFiles(doc, { readText: async (f) => readFileSync(join(dir, f), 'utf8'), readBytes: async (f) => readFileSync(join(dir, f)) });
  const remote = await call('GET', `/workspaces/${need(w, '<ws>')}/portal/document`).catch(() => null);
  const known = new Set((remote?.spec?.assets || []).map((a) => a.hash));
  doc.spec.assets = (doc.spec.assets || []).map((a) => {
    if (!a.data) return a;
    const hash = createHash('sha256').update(Buffer.from(a.data, 'base64')).digest('hex');
    return known.has(hash) ? { path: a.path, hash } : a;
  });
  const q = new URLSearchParams();
  if (publish) q.set('publish', 'true');
  if (comment) q.set('comment', comment);
  if (force) q.set('force', 'true');
  const res = await call('POST', `/workspaces/${w}/portal/apply?${q}`, doc);
  return `portal ${w}: draft ${res.action}${res.version ? `, version ${res.version}` : ''}`;
}

// the documents of a file, the content of their pages given by file read beside it
async function readApiDocs(file) {
  const docs = readDocs(file);
  for (const d of docs) await inlinePageFiles(d, async (f) => readFileSync(join(dirname(file), f), 'utf8'));
  return docs;
}

const need = (v, what) => {
  if (!v) {
    console.error(`missing ${what}\n\n${HELP}`);
    process.exit(2);
  }
  return v;
};

function printPromotion(r) {
  if (OUTPUT !== 'table') return print(r);
  const s = r.source;
  console.log(`${r.dryRun ? 'dry run: ' : ''}snapshot #${s.snapshot.number} of ${s.api.name} ${s.api.version}, from ${s.installation} (${r.digest.slice(0, 19)}…)`);
  console.log(`  into the api ${r.api.slug} ${r.api.version}${r.api.created ? ', created by this promotion' : ''}${r.running ? `, where #${r.running.number} runs` : ', where nothing runs yet'}`);
  if (r.already) console.log(`  already here as snapshot #${r.already.number}`);
  else if (!r.dryRun) console.log(`  promoted as snapshot #${r.snapshot.number}`);
  if (r.changes) {
    console.log('changes compared with what runs here:');
    r.changes.forEach((x) => console.log(`  ${x.op === 'add' ? '+' : x.op === 'remove' ? '-' : '~'} ${x.path}`));
    if (!r.changes.length) console.log('  none');
  }
  console.log('gateway changes:');
  (r.gateway?.changes || []).forEach((x) => console.log(`  ${x.op} ${x.path || 'the Api, new on this gateway'}`));
  if (!r.gateway?.changes?.length) console.log('  none: the gateway already holds exactly this');
  (r.vault_refs || []).forEach((v) => console.log(`vault reference ${v.ref}: ${v.status}`));
  if (r.draft?.pending) console.log(r.draft.replaced ? 'the draft here had changes: replaced by the snapshot' : 'the draft here has changes that are not in a snapshot: --replace-draft to replace it');
  (r.validation?.errors || []).forEach((x) => console.log(`error: ${x.message}`));
  (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
  if (r.deployment) console.log(`deployment: ${r.deployment.deployment?.status || r.deployment.status}`);
}

const deployLabel = (a) => (!a.last_snapshot ? 'draft only' : a.deployment?.action === 'deploy' && a.deployment?.status === 'deployed' ? 'deployed' : a.deployment?.status || 'not deployed');

async function main() {
  const [cmd, sub, a1, a2, a3] = args;
  if (!cmd || cmd === 'help' || flags.help) return console.log(HELP);
  if (!TOKEN) throw new Error('no token: set APIM_TOKEN or --token (create one in the console: user menu > API tokens)');
  const ws = (w) => `/workspaces/${need(w, '<ws>')}`;
  switch (cmd) {
    case 'whoami':
      return print((await call('GET', '/me')).user);
    case 'users': {
      if (sub === 'delete') {
        const r = await call('DELETE', `/users/${encodeURIComponent(need(a1, '<email|id>'))}`);
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${r.email} deleted: ${r.applications} application(s), ${r.subscriptions} subscription(s) closed`);
      }
      if (sub && sub !== 'list') throw new Error(`unknown users subcommand ${sub}`);
      const q = new URLSearchParams({ limit: '200' });
      if (flags.q) q.set('q', flags.q);
      const side = flags.console ? 'console' : flags.portal ? 'portal' : null;
      if (side) q.set('access', side);
      const reach = (u, portal) => (u.memberships || []).filter((m) => (m.role === 'consumer') === portal).map((m) => (portal ? m.workspace : `${m.workspace}(${m.role})`)).join(' ');
      return print((await call('GET', `/users?${q}`)).items, [['email', 'email'], ['name', 'name'], ['admin', (u) => (u.is_admin ? (u.bootstrap ? 'bootstrap' : 'yes') : '')], ['console', (u) => reach(u, false)], ['portal', (u) => reach(u, true)], ['id', 'id']]);
    }
    case 'metrics':
      return process.stdout.write(await call('GET', '/metrics'));
    case 'reports': {
      if (sub !== 'usage') throw new Error('reports usage <ws> …');
      const q = new URLSearchParams();
      for (const k of ['period', 'from', 'to', 'by', 'split', 'api', 'plan', 'application', 'team', 'subscription']) if (typeof flags[k] === 'string') q.set(k, flags[k]);
      if (!q.has('period') && !q.has('from')) q.set('period', 'last-month');
      if (flags.compare) q.set('compare', 'true');
      const path = `${ws(a1)}/reports/usage`;
      if (['xlsx', 'csv'].includes(OUTPUT)) {
        q.set('format', OUTPUT);
        const res = await fetch(`${URL_BASE}/api${path}?${q}`, { headers: { authorization: `Bearer ${TOKEN}` } });
        if (!res.ok) throw new Error(`${res.status} ${(await res.json().catch(() => ({}))).error || ''}`);
        const target = typeof flags.out === 'string' ? flags.out : /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `usage.${OUTPUT}`;
        writeFileSync(target, new Uint8Array(await res.arrayBuffer()));
        return console.error(`written: ${target}`);
      }
      const r = await call('GET', `${path}?${q}`);
      if (OUTPUT !== 'table') return print(r);
      console.log(`${r.period.from.slice(0, 10)} to ${r.period.to.slice(0, 10)} (UTC, excluded), by ${r.by}${r.previous ? `, against ${r.previous.from.slice(0, 10)} to ${r.previous.to.slice(0, 10)}` : ''}`);
      const total = { names: { [r.by === 'subscription' ? 'application' : r.by === 'plan' ? 'api' : r.by]: 'Total' }, ...r.totals, previous: { calls: r.totals.previous_calls }, change: r.totals.previous_calls ? (r.totals.calls - r.totals.previous_calls) / r.totals.previous_calls : null };
      const name = (x) => Object.values(x.names).filter(Boolean).join(' › ');
      return print([...r.rows, total], [
        [r.by, name],
        ['calls', (x) => x.calls],
        ...(r.previous ? [['change', (x) => (x.change === null || x.change === undefined ? '' : `${x.change >= 0 ? '+' : ''}${Math.round(x.change * 1000) / 10}%`)]] : []),
        ['errors', (x) => x.errors],
        ['billed', (x) => x.billed],
        ...r.currencies.map((c) => [c, (x) => (x.amounts?.[c] ?? 0).toFixed(2)]),
      ]);
    }
    case 'gateway': {
      if (sub !== 'setup') return print(await call('GET', '/gateway/status'));
      const report = await call('POST', '/gateway/setup', setupRequest(flags));
      if (OUTPUT === 'json' || OUTPUT === 'yaml') return print(report);
      console.log(formatSetup(report));
      if (failed(report)) process.exit(1);
      return;
    }
    case 'gateway-entities': {
      // a workspace, or the installation: what every workspace may reference
      const installation = flags.installation !== undefined && flags.installation !== false;
      const base = installation ? '/gateway/entities' : `${ws(a1)}/gateway-entities`;
      // --installation reads the word after it as its value: the type, then
      const [type, id] = !installation ? [a2, a3] : typeof flags.installation === 'string' ? [flags.installation, a1] : [a1, a2];
      if (sub === 'list' || !sub) {
        const r = await call('GET', base);
        if (OUTPUT !== 'table') return print(r.usable);
        const kinds = new Map(r.types.map((t) => [t.type, t.kind]));
        return print(r.usable, [['kind', (u) => kinds.get(u.type) || u.type], ['id', 'id'], ['name', 'name'], ['usable', (u) => (u.scope === 'installation' ? 'every workspace' : 'this workspace')]]);
      }
      if (sub === 'kinds') {
        const r = await call('GET', base);
        return print(r.types, [['kind', 'kind'], ['type', 'type'], ['plugins', (t) => t.plugins.length]]);
      }
      if (sub === 'candidates') {
        const list = await call('GET', `${base}/candidates?type=${encodeURIComponent(need(type, '<type>'))}`);
        return print(list, [['id', 'id'], ['name', 'name'], ['usable', (e) => (e.usable === 'installation' ? 'every workspace' : e.usable ? 'yes' : '')]]);
      }
      if (sub === 'add' || sub === 'remove') {
        need(type, '<type>');
        need(id, '<id>');
        const scope = installation ? 'installation' : 'workspace';
        const mine = (await call('GET', base)).usable.filter((u) => u.scope === scope).map((u) => ({ type: u.type, id: u.id }));
        const rest = mine.filter((u) => !(u.type === type && u.id === id));
        const items = sub === 'add' ? [...rest, { type, id }] : rest;
        const r = await call('PUT', base, { items });
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${id}: ${sub === 'add' ? 'usable' : 'no longer usable'} ${installation ? 'in every workspace' : `in ${a1}`}`);
      }
      throw new Error('gateway-entities list|kinds|candidates|add|remove');
    }
    case 'workspaces': {
      if (sub === 'domains') {
        const given = args.slice(3);
        const r = given.length || flags.none ? await call('PUT', ws(a1), { api_domains: flags.none ? [] : given }) : await call('GET', ws(a1));
        if (OUTPUT !== 'table') return print({ api_domains: r.api_domains });
        return console.log(r.api_domains?.length ? r.api_domains.join('\n') : 'any domain');
      }
      return print(await call('GET', '/workspaces'), [['slug', 'slug'], ['name', 'name'], ['api_domains', (w) => (w.api_domains || []).join(' ')], ['id', 'id']]);
    }
    case 'members': {
      const answers = (x) => Object.entries(x.answers || x.metadata || {}).map(([k, v]) => `${k}=${v}`).join(' ');
      if (sub === 'list' || !sub) {
        const q = String(flags.q || '').toLowerCase();
        const side = flags.console ? '?side=console' : flags.portal ? '?side=portal' : '';
        const list = (await call('GET', `${ws(a1)}/members${side}`)).filter((m) => !q || `${m.email} ${m.name} ${m.role} ${answers(m)}`.toLowerCase().includes(q));
        return print(list, [['email', 'email'], ['name', 'name'], ['role', 'role'], ['metadata', answers], ['id', 'id']]);
      }
      if (sub === 'requests') {
        const q = new URLSearchParams({ limit: '200' });
        const status = flags.status === undefined ? 'pending' : flags.status;
        if (status && status !== 'all') q.set('status', status);
        if (flags.q) q.set('q', flags.q);
        const r = await call('GET', `${ws(a1)}/membership-requests?${q}`);
        if (OUTPUT !== 'table') return print(r);
        return print(r.items, [['email', 'email'], ['status', (x) => (x.blocked ? 'rejected (for good)' : x.status)], ['via', 'via'], ['asked', 'created_at'], ['answers', answers], ['id', 'id']]);
      }
      const target = encodeURIComponent(need(a2, '<request|email>'));
      if (sub === 'show') return print(await call('GET', `${ws(a1)}/membership-requests/${target}`));
      if (sub === 'accept' || sub === 'reject') {
        const body = sub === 'accept' ? { message: flags.message || '' } : { message: flags.message || '', retry: flags.never ? 'never' : 'delay' };
        const r = await call('POST', `${ws(a1)}/membership-requests/${target}/${sub}`, body);
        if (OUTPUT !== 'table') return print(r);
        return console.log(`${r.email}: ${r.status}${r.status === 'rejected' ? (r.blocked ? ', may not ask again' : `, may ask again from ${String(r.retry_at).slice(0, 10)}`) : `, ${r.member}`}`);
      }
      throw new Error('members list|requests|show|accept|reject');
    }
    case 'apis': {
      const w = a1;
      const api = a2;
      switch (sub) {
        case 'list':
          return print(await call('GET', `${ws(w)}/apis`), [
            ['name', 'name'],
            ['version', 'version'],
            ['slug', 'slug'],
            ['lifecycle', 'lifecycle'],
            ['gateway', deployLabel],
            ['snapshot', (a) => (a.last_snapshot ? `#${a.last_snapshot}` : '')],
            ['plans', 'plans_count'],
            ['subs', 'active_subscriptions'],
            ['id', 'id'],
          ]);
        case 'get': {
          const q = flags.kubernetes ? `?format=kubernetes${typeof flags.namespace === 'string' ? `&namespace=${encodeURIComponent(flags.namespace)}` : ''}` : '';
          const doc = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/document${q}`);
          if (OUTPUT === 'table') return console.log(YAML.stringify(doc));
          return print(doc);
        }
        case 'changes': {
          const c = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/changes`);
          if (!c.changes) return console.log('no snapshot yet: everything is new');
          if (!c.changes.length) return console.log(`no change since snapshot #${c.snapshot.number}`);
          c.changes.forEach((x) => console.log(`${x.op === 'add' ? '+' : x.op === 'remove' ? '-' : '~'} ${x.path}`));
          return;
        }
        case 'publish': {
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/publish`, { comment: flags.comment || '', deploy: !!flags.deploy });
          console.log(`snapshot #${r.snapshot.number} published${r.deployment ? `, deployment ${r.deployment.deployment.status}` : ''}`);
          (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
          return;
        }
        case 'deploy': {
          const r = await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/deploy`, { snapshot: flags.snapshot, dry_run: !!flags['dry-run'] });
          if (r.dryRun) {
            console.log(`dry run: snapshot #${r.snapshot.number}${r.running ? ` replaces #${r.running.number}` : ' (first deployment)'}`);
            console.log('catalogue changes:');
            (r.changes || []).forEach((x) => console.log(`  ${x.op} ${x.path}`));
            console.log('gateway changes:');
            (r.gatewayChanges || []).forEach((x) => console.log(`  ${x.op} ${x.path}`));
            if (!r.gatewayChanges?.length) console.log('  none: the gateway already holds exactly this');
            (r.warnings || []).forEach((x) => console.log(`warning: ${x.message}`));
            return;
          }
          console.log(`snapshot #${r.snapshot.number}: ${r.deployment.status}${r.deployment.error ? ` (${r.deployment.error})` : ''}`);
          return;
        }
        case 'undeploy':
          return print(await call('POST', `${ws(w)}/apis/${need(api, '<api>')}/undeploy`));
        case 'placement': {
          const body = {};
          if (flags.categories !== undefined) body.categories = String(flags.categories === true ? '' : flags.categories).split(',').map((c) => c.trim()).filter(Boolean);
          if (flags.featured !== undefined) body.featured = flags.featured !== 'false';
          return print(await call('PUT', `${ws(w)}/apis/${need(api, '<api>')}/placement`, body));
        }
        case 'reviews': {
          const r = await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/reviews`);
          if (OUTPUT !== 'table') return print(r);
          console.log(r.rating ? `${r.rating.average}/5 from ${r.rating.count} review(s)` : 'no review shown');
          return print(r.reviews, [['rating', 'rating'], ['author', 'author'], ['hidden', (x) => (x.hidden ? 'hidden' : '')], ['comment', 'comment'], ['id', 'id']]);
        }
        case 'export-snapshot':
          return console.log(JSON.stringify(await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/snapshots/${flags.snapshot || 'deployed'}/promotion`), null, 2));
        case 'snapshots':
          return print(await call('GET', `${ws(w)}/apis/${need(api, '<api>')}/snapshots`), [
            ['number', 'number'],
            ['published', 'published_at'],
            ['by', 'published_by_email'],
            ['comment', 'comment'],
          ]);
        default:
          throw new Error(`unknown apis subcommand ${sub}`);
      }
    }
    case 'apply': {
      const docs = await readApiDocs(need(flags.file, '-f <file>'));
      const q = new URLSearchParams();
      if (flags.publish) q.set('publish', 'true');
      if (flags.deploy) q.set('deploy', 'true');
      if (flags['managed-by']) q.set('managed_by', flags['managed-by']);
      if (flags.comment) q.set('comment', flags.comment);
      const res = await call('POST', `${ws(sub)}/apply?${q}`, docs);
      res.forEach((r) => console.log(`api ${r.api.slug} ${r.api.version} ${r.action}${r.snapshot ? `, snapshot ${r.snapshot}` : ''}${r.deployment ? `, ${r.deployment}` : ''}`));
      return;
    }
    case 'portal': {
      // the design of a portal as a folder: portal.yaml and the files it names, beside it
      const dir = a2 && !String(a2).startsWith('-') ? a2 : 'portal';
      if (sub === 'pull') return console.log(await pullPortal(a1, dir));
      if (sub === 'push') {
        const opts = { publish: !!flags.publish, comment: flags.comment, force: !!flags.force };
        const once = () => pushPortal(a1, dir, opts).then(console.log, (e) => console.error(e.message));
        if (!flags.watch) return console.log(await pushPortal(a1, dir, opts));
        await once();
        console.log(`preview: ${(await call('POST', `${ws(a1)}/portal/preview`)).url}`);
        console.log(`watching ${dir} — every change is pushed to the draft`);
        let timer = null;
        watch(dir, { recursive: true }, () => {
          clearTimeout(timer);
          timer = setTimeout(once, 300);
        });
        return new Promise(() => {});
      }
      if (sub === 'preview') return console.log((await call('POST', `${ws(a1)}/portal/preview`)).url);
      if (sub === 'publish') {
        const v = await call('POST', `${ws(a1)}/portal/publish`, { comment: flags.comment || '' });
        return console.log(`portal ${a1}: version ${v.number} published`);
      }
      if (sub === 'versions')
        return print((await call('GET', `${ws(a1)}/portal/versions`)).items, [
          ['version', 'number'],
          ['mode', 'mode'],
          ['published', 'published_at'],
          ['by', 'published_by_email'],
          ['comment', 'comment'],
        ]);
      throw new Error('portal pull|push|preview|publish|versions');
    }
    case 'policy-groups':
    case 'shared-resources': {
      // the shared objects an api pins at a version: listed, and the apis behind upgraded on demand
      const path = cmd === 'policy-groups' ? 'policy-groups' : 'shared-resources';
      const list = await call('GET', `${ws(a1)}/${path}`);
      if (sub === 'list')
        return print(list, [
          ['name', 'name'],
          ['version', (x) => (x.last_version ? `v${x.last_version}` : 'draft only')],
          ['apis', (x) => x.usage.length],
          ['behind', (x) => x.usage.filter((u) => u.behind).length],
        ]);
      if (sub === 'upgrade') {
        const ref = need(a2, cmd === 'policy-groups' ? '<group>' : '<resource>');
        const found = list.find((x) => x.id === ref || x.name === ref);
        if (!found) throw new Error(`unknown ${cmd === 'policy-groups' ? 'policy group' : 'shared resource'} ${ref}`);
        const res = await call('POST', `${ws(a1)}/${path}/${found.id}/upgrade`, { publish: !!flags.publish || !!flags.deploy, deploy: !!flags.deploy });
        if (!res.results.length) return console.log(`${found.name}: no api behind v${res.latest}`);
        return print(res.results, [
          ['api', (r) => `${r.name} ${r.version}`],
          ['from', (r) => `v${r.from.join(', v')}`],
          ['to', (r) => `v${r.to}`],
          ['action', 'action'],
          ['snapshot', (r) => r.snapshot || ''],
          ['note', (r) => r.reason || ''],
        ]);
      }
      throw new Error(`${cmd} list|upgrade`);
    }
    case 'messages': {
      const base = `${ws(a1)}/conversations`;
      const id = () => need(a2, '<id>');
      if (sub === 'list') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.status ? { status: flags.status } : {}), ...(flags.q ? { q: flags.q } : {}) });
        return print((await call('GET', `${base}?${q}`)).items, [['id', 'id'], ['title', 'title'], ['person', 'person_email'], ['about', (c) => c.subject_label || ''], ['team', (c) => c.team_name || 'administrators'], ['status', 'status'], ['unread', (c) => (c.unread ? 'yes' : '')], ['last', (c) => new Date(c.last_message_at).toISOString().slice(0, 16).replace('T', ' ')]]);
      }
      if (sub === 'show') {
        const c = await call('GET', `${base}/${id()}`);
        if (OUTPUT !== 'table') return print(c);
        console.log(`${c.title} — ${c.person_email}${c.subject_label ? `, about ${c.subject_label}` : ''} (${c.status})\n`);
        for (const m of c.messages) console.log(`[${new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ')}] ${m.side === 'person' ? m.author_email : `${m.author_name || m.author_email} (workspace)`}\n${m.body}\n`);
        return;
      }
      if (sub === 'reply') {
        const body = flags.file ? readFileSync(flags.file, 'utf8') : need(flags.text, '--text <text> or -f <file>');
        await call('POST', `${base}/${id()}/messages`, { body });
        return console.log('answer sent');
      }
      if (sub === 'close' || sub === 'reopen') return console.log(`conversation ${(await call('POST', `${base}/${id()}/${sub}`)).status}`);
      throw new Error('messages list|show|reply|close|reopen');
    }
    case 'webhooks': {
      const base = `${ws(a1)}/webhooks`;
      const id = () => need(a2, '<id>');
      if (sub === 'list')
        return print(await call('GET', base), [['id', 'id'], ['name', 'name'], ['url', 'url'], ['events', (h) => h.types.join(',')], ['state', (h) => (!h.enabled ? `off${h.disabled_reason ? `: ${h.disabled_reason}` : ''}` : h.failing_since ? 'failing' : 'on')], ['waiting', 'pending'], ['failed', 'failed']]);
      if (sub === 'add') {
        const h = await call('POST', base, { url: need(flags.url, '--url <url>'), name: flags.name || '', types: flags.types ? String(flags.types).split(',') : ['*'] });
        if (OUTPUT !== 'table') return print(h);
        return console.log(`webhook ${h.id} created; its secret, to verify its requests: ${h.secret}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${base}/${id()}`));
      if (sub === 'secret') return console.log((await call('POST', `${base}/${id()}/secret`)).secret);
      if (sub === 'rotate') return console.log(`new secret: ${(await call('POST', `${base}/${id()}/rotate`)).secret}; the previous one signs for a day more`);
      if (sub === 'test') {
        const d = await call('POST', `${base}/${id()}/test`);
        return console.log(d.status === 'succeeded' ? `delivered: the endpoint answered ${d.last_status}` : `not delivered: ${d.last_error}`);
      }
      if (sub === 'deliveries') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.status ? { status: flags.status } : {}), ...(flags.q ? { q: flags.q } : {}) });
        return print((await call('GET', `${base}/${id()}/deliveries?${q}`)).items, [['id', 'id'], ['event', 'type'], ['status', 'status'], ['attempts', 'attempts'], ['answer', (d) => d.last_status ?? ''], ['error', (d) => d.last_error || ''], ['at', (d) => new Date(d.created_at).toISOString().slice(0, 16).replace('T', ' ')]]);
      }
      if (sub === 'redeliver') {
        const d = await call('POST', `${base}/${id()}/deliveries/${need(a3, '<delivery>')}/redeliver`);
        return console.log(d.status === 'succeeded' ? 'delivered' : `not delivered: ${d.last_error}`);
      }
      if (sub === 'recover') return console.log(`${(await call('POST', `${base}/${id()}/recover`, { since: need(flags.since, '--since <date>') })).replayed} failed delivery(ies) replayed`);
      throw new Error('webhooks list|add|delete|secret|rotate|test|deliveries|redeliver|recover');
    }
    case 'email': {
      if (sub === 'test') {
        const r = await call('POST', '/settings/email/test', a1 ? { to: a1 } : {});
        if (OUTPUT !== 'table') return print(r);
        return console.log(r.sent ? 'sent' : `not sent: ${r.error}`);
      }
      if (sub === 'deliveries') {
        const q = new URLSearchParams({ limit: flags.limit || '50', ...(flags.q ? { q: flags.q } : {}), ...(flags.status ? { status: flags.status } : {}) });
        const r = await call('GET', `/settings/email/deliveries?${q}`);
        return print(r.items, [['when', (d) => new Date(d.updated_at || d.created_at).toISOString().slice(0, 16).replace('T', ' ')], ['to', 'address'], ['subject', 'subject'], ['kind', 'kind'], ['status', 'status'], ['error', (d) => d.error || '']]);
      }
      throw new Error('email test|deliveries');
    }
    case 'announcements': {
      const base = `${ws(a1)}/apis/${need(a2, '<api>')}/announcements`;
      if (sub === 'list') return print(await call('GET', base), [['id', 'id'], ['title', 'title'], ['published', (n) => new Date(n.created_at).toISOString().slice(0, 16).replace('T', ' ')], ['by', (n) => n.author_name || '']]);
      if (sub === 'publish') {
        const body = flags.file ? readFileSync(flags.file, 'utf8') : '';
        const n = await call('POST', base, { title: need(flags.title, '--title <title>'), body, notify: !flags.quiet });
        return console.log(`announcement ${n.id} published${n.told ? `, ${n.told} team(s) of subscribers told` : ''}`);
      }
      if (sub === 'show') {
        const n = await call('GET', `${base}/${need(a3, '<id>')}`);
        return console.log(`# ${n.title}\n\n${n.created_at}${n.author_name ? ` · ${n.author_name}` : ''}\n\n${n.body}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${base}/${need(a3, '<id>')}`));
      throw new Error('announcements list|show|publish|delete');
    }
    case 'dictionaries': {
      const w = a1;
      const name = a2;
      if (sub === 'list')
        return print(await call('GET', `${ws(w)}/dictionaries`), [
          ['name', 'name'],
          ['source', (d) => (d.source.kind === 'url' ? d.source.url : 'static')],
          ['values', (d) => Object.keys(d.entries || {}).length],
          ['gateway', 'gateway'],
          ['refreshed', (d) => d.refreshed?.status || ''],
        ]);
      if (sub === 'get') {
        const d = await call('GET', `${ws(w)}/dictionaries/${need(name, '<name>')}`);
        if (OUTPUT === 'table') {
          console.log(`${d.name} — ${d.gateway}; read with ${d.expression}`);
          return console.log(JSON.stringify(d.entries, null, 2));
        }
        return print(d);
      }
      if (sub === 'refresh') return print(await call('POST', `${ws(w)}/dictionaries/${need(name, '<name>')}/refresh`), [['name', 'name'], ['refreshed', (d) => d.refreshed?.status], ['error', (d) => d.refreshed?.error || '']]);
      if (sub === 'set') {
        // the values of a static dictionary, from a json file: created, or replaced
        const entries = JSON.parse(readFileSync(need(flags.file, '-f <values.json>'), 'utf8'));
        const existing = await call('GET', `${ws(w)}/dictionaries/${need(name, '<name>')}`).catch(() => null);
        const d = existing
          ? await call('PUT', `${ws(w)}/dictionaries/${existing.id}`, { entries, ...(flags.description ? { description: flags.description } : {}) })
          : await call('POST', `${ws(w)}/dictionaries`, { name, entries, description: flags.description || '' });
        return console.log(`dictionary ${d.name}: ${Object.keys(d.entries).length} values, ${d.projection?.status || 'pending'}`);
      }
      if (sub === 'delete') return print(await call('DELETE', `${ws(w)}/dictionaries/${need(name, '<name>')}`));
      throw new Error('dictionaries list|get|set|refresh|delete');
    }
    case 'subscriptions': {
      if (sub === 'list') {
        const q = new URLSearchParams();
        if (flags.status) q.set('status', flags.status);
        if (flags.api) q.set('api', flags.api);
        return print(await call('GET', `${ws(a1)}/subscriptions?${q}`), [
          ['id', 'id'],
          ['application', 'application_name'],
          ['api', (s) => `${s.api_name} ${s.api_version}`],
          ['plan', (s) => s.request?.plan_name || s.plan_id],
          ['status', 'status'],
          ['ends', (s) => (s.dates?.ending_at ? `${s.dates.ending_at.slice(0, 10)}${s.dates.ending_from === 'term' ? ' (term)' : ''}` : '')],
          ['gateway', (s) => s.projection?.status || ''],
        ]);
      }
      if (['accept', 'reject', 'suspend', 'resume', 'close', 'resync'].includes(sub)) {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/${sub}`, { message: flags.message || '' });
        return console.log(`subscription ${r.id || a2}: ${r.status || 'done'}`);
      }
      if (sub === 'usage') {
        const u = await call('GET', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/usage`);
        if (OUTPUT !== 'table') return print(u);
        console.log(`${u.sent} calls sent · ${u.pending} waiting · ${u.failed} refused`);
        return print(u.reports, [['at', 'created_at'], ['calls', 'value'], ['meter', 'meter_event_name'], ['status', 'status'], ['error', (r) => r.error || ''], ['id', 'id']]);
      }
      if (sub === 'ending') {
        const at = need(a3, '<date|none>');
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/ending`, { at: at === 'none' ? null : at });
        return console.log(`subscription ${r.id}: ${r.status}${r.dates?.ending_at ? `, ends on ${r.dates.ending_at}` : ', no end date'}`);
      }
      if (sub === 'renew') {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/renew`, {});
        if (OUTPUT !== 'table') return print(r);
        return console.log(`subscription ${r.id}: ${r.status}, renewed until ${r.dates?.ending_at} (${(r.renewals || []).length} renewal${(r.renewals || []).length > 1 ? 's' : ''})`);
      }
      if (sub === 'renewal') {
        const decision = need(a3, 'accept|decline');
        if (!['accept', 'decline'].includes(decision)) throw new Error('subscriptions renewal <ws> <id> accept|decline');
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/renewal/decision`, { accept: decision === 'accept', message: flags.message || '' });
        if (OUTPUT !== 'table') return print(r);
        if (r.pending_renewal) return console.log(`subscription ${r.id}: the renewal waits for its payment`);
        return console.log(`subscription ${r.id}: ${decision === 'accept' ? `renewed until ${r.dates?.ending_at}` : 'renewal declined'}`);
      }
      if (sub === 'transfer') {
        const r = await call('POST', `${ws(a1)}/subscriptions/${need(a2, '<id>')}/transfer`, { plan_id: need(flags.plan, '--plan'), api_id: flags.api });
        if (OUTPUT !== 'table') return print(r);
        // a move that waits — for the consumer's consent, or for a payment — has not happened yet
        if (r.pending_transfer) return console.log(`subscription ${r.id}: the move to plan ${r.pending_transfer.to?.plan_id || flags.plan} waits (${r.pending_transfer.status}), still on plan ${r.plan_id}`);
        return console.log(`subscription ${r.id} is now on plan ${r.plan_id}`);
      }
      throw new Error(`unknown subscriptions subcommand ${sub}`);
    }
    case 'applications':
      return print(await call('GET', `${ws(a1)}/applications`), [
        ['id', 'id'],
        ['name', 'name'],
        ['team', 'team_name'],
        ['client_id', 'client_id'],
        ['keys', (r) => (r.shared_credential ? 'one for every api' : 'one per subscription')],
        ['subs', 'active_subscriptions'],
      ]);
    case 'drift': {
      await call('POST', `${ws(sub)}/drift`);
      return print(await call('GET', `${ws(sub)}/drift`), [
        ['status', 'status'],
        ['kind', 'otoroshi_kind'],
        ['object', (r) => r.label || r.entity_id],
        ['changes', (r) => (r.diff || []).map((d) => d.path).join(', ')],
      ]);
    }
    case 'audit':
      return print((await call('GET', `${ws(sub)}/audit?limit=${flags.limit || 50}${flags.q ? `&q=${encodeURIComponent(flags.q)}` : ''}`)).items, [
        ['at', 'at'],
        ['actor', (e) => e.actor?.email],
        ['action', 'action'],
        ['summary', 'summary'],
      ]);
    case 'promote': {
      const opts = { dry_run: !!flags['dry-run'], deploy: !!flags.deploy, replace_draft: !!flags['replace-draft'] };
      if (flags.file) {
        const doc = JSON.parse(readFileSync(flags.file, 'utf8'));
        return printPromotion(await call('POST', `${ws(sub)}/promotions`, { document: doc, ...opts }));
      }
      // from this installation to the next one
      const to = need(flags.to, '--to <url of the next installation>').replace(/\/$/, '');
      const doc = await call('GET', `${ws(sub)}/apis/${need(a1, '<api>')}/snapshots/${flags.snapshot || 'deployed'}/promotion`);
      const target = `/workspaces/${flags['to-workspace'] || sub}/promotions`;
      return printPromotion(await callAt(to, need(flags['to-token'] || process.env.APIM_TO_TOKEN, '--to-token (or APIM_TO_TOKEN)'), 'POST', target, { document: doc, ...opts }));
    }
    case 'export':
      return console.log(JSON.stringify(await call('GET', `${ws(sub)}/export`), null, 2));
    case 'import': {
      const doc = JSON.parse(readFileSync(need(flags.file, '-f <file>'), 'utf8'));
      return print(await call('POST', `${ws(sub)}/import`, doc));
    }
    default:
      throw new Error(`unknown command ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
