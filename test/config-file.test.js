// The configuration of the product from a file said explicitly (server/config-file.js): a .env or a
// TOML, the environment kept where it sets a variable, a name the product does not read refused with
// the one it probably meant — and the list of the variables kept whole.

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { VARIABLES, loadConfigFile, meant, parseDotenv, parseToml, readConfigFile, variableOf } from '../server/config-file.js';

const ROOT = join(import.meta.dir, '..');
const DIR = mkdtempSync(join(tmpdir(), 'apim-config-'));
const file = (name, text) => {
  writeFileSync(join(DIR, name), text);
  return join(DIR, name);
};

describe('a .env', () => {
  test('KEY=value, comments, quotes, export', () => {
    const { values, problems } = parseDotenv(
      [
        '# the product',
        'APIM_PUBLIC_URL=https://apim.example.com   # its public url',
        'export APIM_ROLES=api,backoffice',
        `APIM_EMAIL_FROM="API portal <no-reply@example.com>"`,
        `APIM_OIDC_LABEL='Single # sign-on'`,
        'APIM_KUBE_CA="-----BEGIN-----\\nabc\\n-----END-----"',
        'APIM_BOOTSTRAP_WORKSPACE=',
        '',
      ].join('\n')
    );
    expect(problems).toEqual([]);
    expect(values).toEqual({
      APIM_PUBLIC_URL: 'https://apim.example.com',
      APIM_ROLES: 'api,backoffice',
      APIM_EMAIL_FROM: 'API portal <no-reply@example.com>',
      APIM_OIDC_LABEL: 'Single # sign-on',
      APIM_KUBE_CA: '-----BEGIN-----\nabc\n-----END-----',
      APIM_BOOTSTRAP_WORKSPACE: '',
    });
  });

  test('a line that is not one, a quote not closed', () => {
    expect(parseDotenv('just words\nAPIM_PORT="9000\n').problems).toEqual(['line 1: not KEY=value', 'line 2: a quote not closed']);
  });
});

describe('a TOML', () => {
  test('a key is a variable, or its path; APIM_ before it unless it names its prefix; a list joined', () => {
    const { values, problems } = parseToml(`
APIM_PUBLIC_URL = "https://apim.example.com"
roles = ["api", "backoffice", "portal"]
port = 9000
cookie_secure = true

[database]
url = "postgres://apim@db/apim"
pool = 20

[analytics_database]
url = "postgres://apim@db/apim_analytics"

[otoroshi]
client_id = "apim"
public_port = 443

[email.smtp]
host = "smtp.example.com"
`);
    expect(problems).toEqual([]);
    expect(values).toEqual({
      APIM_PUBLIC_URL: 'https://apim.example.com',
      APIM_ROLES: 'api,backoffice,portal',
      APIM_PORT: '9000',
      APIM_COOKIE_SECURE: 'true',
      APIM_DATABASE_URL: 'postgres://apim@db/apim',
      APIM_DATABASE_POOL: '20',
      APIM_ANALYTICS_DATABASE_URL: 'postgres://apim@db/apim_analytics',
      OTOROSHI_CLIENT_ID: 'apim',
      OTOROSHI_PUBLIC_PORT: '443',
      APIM_EMAIL_SMTP_HOST: 'smtp.example.com',
    });
    expect(variableOf(['otoroshi', 'url'])).toBe('OTOROSHI_URL');
    expect(variableOf(['public-url'])).toBe('APIM_PUBLIC_URL');
  });

  test('not TOML', () => {
    expect(parseToml('[database\nurl = 1').problems[0]).toStartWith('not TOML');
  });
});

describe('the file', () => {
  test('a name the product does not read, refused with the one it probably meant', () => {
    expect(meant('APIM_DATABASE_ANALYTICS_URL')).toBe('APIM_ANALYTICS_DATABASE_URL');
    expect(meant('APIM_PUBLC_URL')).toBe('APIM_PUBLIC_URL');
    expect(meant('SOMETHING_ELSE_ENTIRELY')).toBeNull();
    const { problems } = readConfigFile(file('typos.toml', 'APIM_PUBLC_URL = "y"\n\n[database]\nanalytics_url = "x"\n'));
    expect(problems).toEqual(['APIM_PUBLC_URL is not a variable of the product — APIM_PUBLIC_URL?', 'APIM_DATABASE_ANALYTICS_URL is not a variable of the product — APIM_ANALYTICS_DATABASE_URL?']);
    expect(readConfigFile(join(DIR, 'missing.env')).problems[0]).toContain('cannot be read (ENOENT)');
  });

  test('named by --config, else APIM_CONFIG_FILE; the environment kept where it sets a variable', () => {
    const env = { APIM_PUBLIC_URL: 'https://from-the-environment' };
    const f = file('apim.env', 'APIM_PUBLIC_URL=https://from-the-file\nAPIM_ADMIN_TOKEN=from-the-file\n');
    const loaded = loadConfigFile(['--dry-run', '--config', f, '--only', 'key'], env);
    expect(loaded).toEqual({ file: f, args: ['--dry-run', '--only', 'key'], set: ['APIM_ADMIN_TOKEN'] });
    expect(env).toEqual({ APIM_PUBLIC_URL: 'https://from-the-environment', APIM_ADMIN_TOKEN: 'from-the-file' });
    const env2 = { APIM_CONFIG_FILE: f };
    expect(loadConfigFile([], env2).set).toEqual(['APIM_PUBLIC_URL', 'APIM_ADMIN_TOKEN']);
    expect(loadConfigFile([`--config=${f}`], {}).file).toBe(f);
    // none named: nothing read
    expect(loadConfigFile(['--dry-run'], {})).toEqual({ file: null, args: ['--dry-run'], set: [] });
    // not right: refused, said why
    let error;
    try {
      loadConfigFile(['--config', file('bad.env', 'NOT_A_VARIABLE=1\n')], {});
    } catch (e) {
      error = e;
    }
    expect(error.config).toBe(true);
    expect(error.message).toContain('NOT_A_VARIABLE is not a variable of the product');
  });

  test('the list of the variables is every variable the server reads', () => {
    const files = [];
    const walk = (dir) => readdirSync(dir).forEach((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith('.js') && files.push(join(dir, n))));
    walk(join(ROOT, 'server'));
    const read = new Set(files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1])));
    // set by the platform, or not for a file: the one that names the file, the development stack
    for (const n of ['KUBERNETES_SERVICE_HOST', 'KUBERNETES_SERVICE_PORT', 'NODE_ENV', 'DEV', 'PORT', 'APIM_CONFIG_FILE']) read.delete(n);
    expect([...read].sort()).toEqual([...VARIABLES].sort());
  });
});
