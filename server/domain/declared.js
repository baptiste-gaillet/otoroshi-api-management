// The global settings an installation declares: a YAML or JSON file, APIM_SETTINGS_FILE — the Helm
// chart writes its `globalSettings` there. Four sections, each optional:
//
//   email           the email transport (Global settings › Email)
//   auth            the authentication of the console (Global settings › Authentication)
//   auditExporters  exporters of the audit trail, each known by its name (Global settings › Audit export)
//   ingest          the ingestion policy: what the ingester keeps, how long (Gateway › Ingestion)
//
// A section declared is the installation's: it comes before what the console saved, the console shows
// it read only, the admin API refuses to change it — the file is where it changes. Marked
// `initial: true`, it is a first value instead: written once, when the console has saved nothing yet,
// then the console's and the admin API's. An audit exporter the same, one by one; the ones made in the
// console stay theirs.
//
// A string may name a variable of the environment, ${NAME}: a secret kept in a Secret, a vault. The file
// is read once, at start: a change is a restart (the chart restarts the pods when it changes).

import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { config } from '../config.js';

export const SECTIONS = ['email', 'auth', 'auditExporters', 'ingest'];
// the sections that are one setting each (the exporters are a list)
export const SETTING_SECTIONS = ['email', 'auth', 'ingest'];

let current = {};

// the variables a value names, replaced; the ones not set, named
function interpolate(value, path, env, problems) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
      if (env[name] === undefined) {
        problems.push(`${path}: the variable ${name} is not set`);
        return '';
      }
      return env[name];
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => interpolate(v, `${path}[${i}]`, env, problems));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, path ? `${path}.${k}` : k, env, problems)]));
  return value;
}

const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// a document read: its sections, and what is wrong with it — what needs the database is checked later
export function parseDeclared(text, env = process.env) {
  let doc;
  try {
    doc = String(text || '').trim() ? YAML.parse(text) : {};
  } catch (e) {
    return { settings: {}, problems: [`neither YAML nor JSON: ${e.message.split('\n')[0]}`] };
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isMap(doc)) return { settings: {}, problems: [`a map of sections: ${SECTIONS.join(', ')}`] };
  const problems = [];
  for (const k of Object.keys(doc)) if (!SECTIONS.includes(k)) problems.push(`${k}: not a section — ${SECTIONS.join(', ')}`);
  const given = Object.fromEntries(Object.entries(doc).filter(([k, v]) => SECTIONS.includes(k) && v !== null && v !== undefined));
  const settings = interpolate(given, '', env, problems);
  for (const k of SETTING_SECTIONS) {
    if (!(k in settings)) continue;
    if (!isMap(settings[k])) problems.push(`${k}: a map`);
    else if ('initial' in settings[k] && typeof settings[k].initial !== 'boolean') problems.push(`${k}.initial: true or false`);
  }
  if ('auditExporters' in settings) {
    if (!Array.isArray(settings.auditExporters)) problems.push('auditExporters: a list');
    else {
      const names = new Set();
      settings.auditExporters.forEach((x, i) => {
        if (!isMap(x)) return problems.push(`auditExporters[${i}]: a map`);
        if (!x.name) problems.push(`auditExporters[${i}]: a name is needed — the exporter is known by it`);
        else if (names.has(x.name)) problems.push(`auditExporters[${i}]: the name ${x.name} is given twice`);
        names.add(x.name);
        try {
          new URL(x.url);
        } catch {
          problems.push(`auditExporters[${i}]: a url is needed`);
        }
        if (x.headers !== undefined && !isMap(x.headers)) problems.push(`auditExporters[${i}].headers: a map`);
        if (x.actions !== undefined && !Array.isArray(x.actions)) problems.push(`auditExporters[${i}].actions: a list`);
      });
    }
  }
  return { settings, problems };
}

const refused = (message) => Object.assign(new Error(message), { config: true });

// the file of the installation, read at start; one that is not right is refused, said why
export function loadDeclared(file = config.settingsFile, env = process.env) {
  current = {};
  if (!file) return current;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw refused(`APIM_SETTINGS_FILE: ${file} cannot be read (${e.code || e.message})`);
  }
  const { settings, problems } = parseDeclared(text, env);
  if (problems.length) throw refused(`the global settings declared in ${file} are not right:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  current = settings;
  return current;
}

// for the tests, and the start that already read it
export function setDeclared(settings) {
  current = settings || {};
}

const withoutMarker = ({ initial, ...rest }) => rest;

// a section the installation owns — declared, not marked initial —, its values; otherwise nothing
export function managed(section) {
  const s = current[section];
  return isMap(s) && s.initial !== true ? withoutMarker(s) : null;
}

// a section given as a first value, its values
export function initial(section) {
  const s = current[section];
  return isMap(s) && s.initial === true ? withoutMarker(s) : null;
}

// the exporters declared, the installation's and the first values apart
export function declaredExporters() {
  const list = Array.isArray(current.auditExporters) ? current.auditExporters : [];
  return { managed: list.filter((x) => x.initial !== true).map(withoutMarker), initial: list.filter((x) => x.initial === true).map(withoutMarker) };
}

// what the console is told: for each section, the installation's (managed), a first value (initial), or nothing
export function declaredState() {
  const of = (section) => (managed(section) ? 'managed' : initial(section) ? 'initial' : null);
  const ex = declaredExporters();
  return {
    file: !!config.settingsFile,
    email: of('email'),
    auth: of('auth'),
    ingest: of('ingest'),
    auditExporters: { managed: ex.managed.map((x) => x.name), initial: ex.initial.map((x) => x.name) },
  };
}

export const MANAGED_MESSAGE = 'set by the installation — the globalSettings of the Helm chart, or the file APIM_SETTINGS_FILE: change it there, then restart';

// ---------------------------------------------------------------- at start

const APPLY_LOCK = 4242_0002;

// once the database is migrated: each section declared checked as the console would check it — a start
// refused, said why, rather than a transport that sends nothing —; the first values written where the
// console has saved nothing yet, once; the exporters the installation owns made as declared. The
// instances that start at once take turns
export async function applyDeclared() {
  const { db } = await import('../db/index.js');
  const email = await import('./email.js');
  const ingestPolicy = await import('./ingest-policy.js');
  const exporters = await import('./auditExport.js');
  const { sealSettings } = await import('./secrets-store.js');
  const { invalidateAuthSettings } = await import('../auth/settings.js');

  const problems = [];
  const check = (section, fn) => {
    try {
      const out = fn();
      if (Array.isArray(out)) out.forEach((p) => problems.push(`${section}: ${p}`));
    } catch (e) {
      problems.push(`${section}: ${e.message}`);
    }
  };
  for (const [section, values] of [['email', managed('email') || initial('email')]]) {
    if (values) check(section, () => email.emailProblems(email.completeEmail(values)));
  }
  for (const values of [managed('auth'), initial('auth')].filter(Boolean)) check('auth', () => authProblems(values));
  for (const values of [managed('ingest'), initial('ingest')].filter(Boolean)) check('ingest', () => void ingestPolicy.normalize(values, {}));
  if (problems.length) throw refused(`the global settings declared in ${config.settingsFile} are not right:\n${problems.map((p) => `  - ${p}`).join('\n')}`);

  const done = { seeded: [], exporters: null };
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${APPLY_LOCK})`;
    // what was written once is not written again, even when the console has since changed or deleted it
    const record = (await db`select value from settings where key = 'installation.initial'`)[0]?.value || {};
    for (const section of SETTING_SECTIONS) {
      const values = initial(section);
      if (!values || record[section]) continue;
      const stored = (await db`select 1 from settings where key = ${section}`).length > 0;
      if (!stored) {
        const value = section === 'ingest' ? ingestPolicy.normalize(values, {}) : values;
        await db`insert into settings (key, value) values (${section}, ${sealSettings(section, value)}) on conflict (key) do nothing`;
        done.seeded.push(section);
      }
      record[section] = new Date().toISOString();
    }
    record.exporters = record.exporters || [];
    for (const x of declaredExporters().initial) {
      if (record.exporters.includes(x.name)) continue;
      if (await exporters.seedExporter(x)) done.seeded.push(`auditExporters.${x.name}`);
      record.exporters.push(x.name);
    }
    await db`insert into settings (key, value) values ('installation.initial', ${record}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
    // an instance without the file — another role, a start by hand — leaves the installation's exporters
    // as they are: only the ones that read the file say which exist
    done.exporters = config.settingsFile ? await exporters.syncManagedExporters(declaredExporters().managed) : { kept: 0, deleted: 0, skipped: true };
  });
  email.invalidateEmailSettings();
  invalidateAuthSettings();
  ingestPolicy.invalidatePolicy();
  return done;
}

// what the console refuses of an authentication, refused at start alike
export function authProblems(a) {
  const out = [];
  if (a.mode !== undefined && !['local', 'otoroshi'].includes(a.mode)) out.push('mode is local or otoroshi');
  if (a.mode === 'otoroshi' && !a.otoroshi?.secret && !process.env.APIM_OTOROSHI_CLAIM_SECRET) out.push('the otoroshi mode needs the secret shared with the route that exposes the console (otoroshi.secret)');
  if (a.oidc?.enabled && (!a.oidc.issuer || !a.oidc.clientId)) out.push('an OIDC provider needs its issuer and its client id');
  return out;
}
