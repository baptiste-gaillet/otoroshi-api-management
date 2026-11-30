// The configuration of the product from a file, said explicitly — `otoroshi-apim serve --config apim.env`,
// or APIM_CONFIG_FILE —, never found by itself: the executable reads no .env nor bunfig.toml of its
// directory (scripts/build-binary.js). Two forms, by the name of the file:
//
//   *.toml   a key is a variable: APIM_PUBLIC_URL — or its path, joined by _, in capitals, APIM_ before it
//            unless it starts with APIM_ or OTOROSHI_: public_url, [database] url → APIM_DATABASE_URL,
//            [otoroshi] client_id → OTOROSHI_CLIENT_ID. A list is joined by commas.
//   others   a .env: KEY=value, one per line; # comments; 'single' or "double" quotes, \n in the latter;
//            `export ` before is read too.
//
// A variable already set in the environment is kept: a container, a Secret of Kubernetes, a shell
// change a value of the file without editing it. A variable the product does not read refuses the
// start — a typo is found at once, with the name it probably meant.

import { readFileSync } from 'node:fs';

// the variables the product reads (test/config-file.test.js keeps the list whole)
export const VARIABLES = [
  'APIM_ADMIN_TOKEN', 'APIM_ANALYTICS_DATABASE_POOL', 'APIM_ANALYTICS_DATABASE_URL', 'APIM_BOOTSTRAP_ADMINS', 'APIM_BOOTSTRAP_PASSWORD',
  'APIM_BOOTSTRAP_WORKSPACE', 'APIM_CONSOLE_AUTH', 'APIM_COOKIE_SECURE', 'APIM_DATABASE_IDLE_TIMEOUT_S', 'APIM_DATABASE_POOL',
  'APIM_DATABASE_URL', 'APIM_DRIFT_INTERVAL_MS', 'APIM_EMAIL_API_BASE', 'APIM_EMAIL_API_KEY', 'APIM_EMAIL_API_SECRET', 'APIM_EMAIL_DOMAIN',
  'APIM_EMAIL_FROM', 'APIM_EMAIL_REGION', 'APIM_EMAIL_SMTP_HOST', 'APIM_EMAIL_SMTP_PASSWORD', 'APIM_EMAIL_SMTP_PORT',
  'APIM_EMAIL_SMTP_SECURITY', 'APIM_EMAIL_SMTP_USER', 'APIM_EMAIL_TRANSPORT', 'APIM_INGEST_RETENTION_MS', 'APIM_INGEST_STORE_RAW',
  'APIM_INGEST_TOKEN', 'APIM_INGEST_URL', 'APIM_INSTALLATION_NAME', 'APIM_KUBE_CA', 'APIM_KUBE_INSECURE', 'APIM_KUBE_RESYNC_MS',
  'APIM_KUBE_TOKEN', 'APIM_KUBE_TOKEN_FILE', 'APIM_KUBE_URL', 'APIM_METRICS_TOKEN', 'APIM_OIDC_CLIENT_ID', 'APIM_OIDC_CLIENT_SECRET',
  'APIM_OIDC_ISSUER', 'APIM_OIDC_LABEL', 'APIM_OIDC_SCOPES', 'APIM_OTOROSHI_CLAIM_HEADER', 'APIM_OTOROSHI_CLAIM_SECRET',
  'APIM_PAYMENTS_PROVIDER', 'APIM_PAYMENTS_RECONCILE_MS', 'APIM_PORT', 'APIM_PORTAL_DOMAIN', 'APIM_PORTAL_EXPOSURE', 'APIM_PORTAL_URL',
  'APIM_PROJECTION_INTERVAL_MS', 'APIM_PUBLIC_URL', 'APIM_ROLES', 'APIM_SECRETS_KEY', 'APIM_SECRETS_PREVIOUS_KEYS', 'APIM_SETTINGS_FILE',
  'APIM_STRIPE_API_URL', 'APIM_STRIPE_API_VERSION', 'APIM_STRIPE_CLIENT_ID', 'APIM_STRIPE_CONNECT_URL', 'APIM_STRIPE_SECRET_KEY',
  'APIM_STRIPE_WEBHOOK_SECRET', 'APIM_TENANCY', 'APIM_WEBHOOKS_ALLOW_PRIVATE', 'APIM_WORKERS_ENABLED', 'OTOROSHI_BACKOFFICE_URL',
  'OTOROSHI_CLIENT_ID', 'OTOROSHI_CLIENT_SECRET', 'OTOROSHI_HOST', 'OTOROSHI_PUBLIC_PORT', 'OTOROSHI_PUBLIC_SCHEME', 'OTOROSHI_URL',
];

const refused = (message) => Object.assign(new Error(message), { config: true });

// ---------------------------------------------------------------- the two forms

const ESCAPES = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };

// KEY=value lines: the variables, and the lines that are not one
export function parseDotenv(text) {
  const values = {};
  const problems = [];
  String(text || '')
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m) return problems.push(`line ${i + 1}: not KEY=value`);
      let v = m[2];
      if (v.startsWith('"')) {
        let out = '';
        let j = 1;
        for (; j < v.length && v[j] !== '"'; j++) out += v[j] === '\\' && j + 1 < v.length ? (ESCAPES[v[++j]] ?? `\\${v[j]}`) : v[j];
        if (j >= v.length) return problems.push(`line ${i + 1}: a quote not closed`);
        v = out;
      } else if (v.startsWith("'")) {
        const end = v.indexOf("'", 1);
        if (end < 0) return problems.push(`line ${i + 1}: a quote not closed`);
        v = v.slice(1, end);
      } else {
        // a comment after a value: a # after a space
        v = v.replace(/\s+#.*$/, '').trim();
      }
      values[m[1]] = v;
    });
  return { values, problems };
}

// a path of keys, as a variable
export function variableOf(path) {
  const name = path.join('_').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  return /^(APIM|OTOROSHI)_/.test(name) ? name : `APIM_${name}`;
}

const valueOf = (v) => (Array.isArray(v) ? v.map(valueOf).join(',') : v instanceof Date ? v.toISOString() : String(v));

// a TOML document: the variables its keys name
export function parseToml(text) {
  let doc;
  try {
    doc = Bun.TOML.parse(String(text || ''));
  } catch (e) {
    return { values: {}, problems: [`not TOML: ${String(e.message || e).split('\n')[0]}`] };
  }
  const values = {};
  const walk = (node, path) => {
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) walk(v, [...path, k]);
      else values[variableOf([...path, k])] = valueOf(v);
    }
  };
  walk(doc, []);
  return { values, problems: [] };
}

// ---------------------------------------------------------------- unknown names

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// the variable a name probably meant: the same words in another order, or a few letters away
export function meant(name) {
  const words = name.split('_').sort().join('_');
  const same = VARIABLES.find((v) => v.split('_').sort().join('_') === words);
  if (same) return same;
  const near = VARIABLES.map((v) => [v, distance(name, v)]).sort((a, b) => a[1] - b[1])[0];
  return near && near[1] <= 3 ? near[0] : null;
}

// ---------------------------------------------------------------- the file

// the variables of a file, checked: what it sets, and why it is refused
export function readConfigFile(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return { values: {}, problems: [`${file} cannot be read (${e.code || e.message})`] };
  }
  const { values, problems } = /\.toml$/i.test(file) ? parseToml(text) : parseDotenv(text);
  for (const name of Object.keys(values)) {
    if (VARIABLES.includes(name)) continue;
    const guess = meant(name);
    problems.push(`${name} is not a variable of the product${guess ? ` — ${guess}?` : ''}`);
  }
  return { values, problems };
}

// the file named — by --config, else APIM_CONFIG_FILE —, its variables put in the environment, where
// none is set already; the arguments without --config. Refused, said why, when it is not right
export function loadConfigFile(args, env = process.env) {
  const rest = [];
  let file = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config') file = args[++i];
    else if (args[i].startsWith('--config=')) file = args[i].slice('--config='.length);
    else rest.push(args[i]);
  }
  file = file || env.APIM_CONFIG_FILE || null;
  if (!file) return { file: null, args: rest, set: [] };
  const { values, problems } = readConfigFile(file);
  if (problems.length) throw refused(`the configuration file ${file} is not right:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  const set = [];
  for (const [name, value] of Object.entries(values)) {
    if (env[name] !== undefined) continue;
    env[name] = value;
    set.push(name);
  }
  return { file, args: rest, set };
}
