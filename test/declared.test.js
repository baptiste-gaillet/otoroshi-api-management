// The global settings an installation declares (APIM_SETTINGS_FILE, the globalSettings of the Helm
// chart): a section declared is the installation's — it comes before the console's, which cannot change
// it —; marked initial, it is written once where the console has nothing, then the console's. The audit
// exporters alike, one by one.
//
// Needs the docker stack (mise run up) for its database. It puts back the settings it touches.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

setDefaultTimeout(30000);

const RUN = Date.now().toString(36);
const DIR = mkdtempSync(join(tmpdir(), 'apim-declared-'));
const FILE = join(DIR, 'settings.yaml');
process.env.DECLARED_SMTP_PASSWORD = `smtp-${RUN}`;
process.env.DECLARED_SIEM_TOKEN = `siem-${RUN}`;
writeFileSync(
  FILE,
  `
email:
  transport: smtp
  from: "API portal <no-reply@declared-${RUN}.test>"
  smtp: { host: smtp.declared-${RUN}.test, user: apim, password: "\${DECLARED_SMTP_PASSWORD}" }
ingest:
  retention: { rawDays: 3 }
auth:
  initial: true
  oidc: { enabled: false, label: "Declared SSO ${RUN}" }
auditExporters:
  - name: Siem ${RUN}
    url: https://siem.declared-${RUN}.test/ingest
    headers: { Authorization: "Bearer \${DECLARED_SIEM_TOKEN}" }
    actions: [api.]
  - name: Seeded ${RUN}
    initial: true
    url: https://seeded.declared-${RUN}.test/ingest
`
);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'declared-test-token';
config.settingsFile = FILE;

const { db } = await import('../server/db/index.js');
const declared = await import('../server/domain/declared.js');
let server;
const saved = {};

async function call(method, path, body) {
  const res = await fetch(`http://localhost:${config.port}/api${path}`, { method, headers: { authorization: 'Bearer declared-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const exporterNamed = async (name) => ((await call('GET', '/audit/exporters')).body || []).find((e) => e.name === name);

beforeAll(async () => {
  // what the console saved, kept aside: the first values are written where it has nothing
  for (const key of ['auth', 'installation.initial']) {
    saved[key] = (await db`select value from settings where key = ${key}`)[0]?.value ?? null;
    await db`delete from settings where key = ${key}`;
  }
  const { start } = await import('../server/main.js');
  server = await start();
});

afterAll(async () => {
  try {
    await db`delete from audit_exporters where name in (${`Siem ${RUN}`}, ${`Seeded ${RUN}`})`;
    for (const [key, value] of Object.entries(saved)) {
      await db`delete from settings where key = ${key}`;
      if (value !== null) await db`insert into settings (key, value) values (${key}, ${value})`;
    }
  } finally {
    declared.setDeclared({});
    config.settingsFile = null;
    (await import('../server/domain/email.js')).invalidateEmailSettings();
    (await import('../server/auth/settings.js')).invalidateAuthSettings();
    (await import('../server/domain/ingest-policy.js')).invalidatePolicy();
    rmSync(DIR, { recursive: true, force: true });
    server?.stop(true);
  }
});

describe('a section the installation declares', () => {
  test('comes before the console’s, the variables it names replaced', async () => {
    const s = (await call('GET', '/settings')).body;
    expect(s.declared).toMatchObject({ file: true, email: 'managed', ingest: 'managed', auth: 'initial' });
    expect(s.email).toMatchObject({ transport: 'smtp', from: `API portal <no-reply@declared-${RUN}.test>`, smtp: { host: `smtp.declared-${RUN}.test`, user: 'apim' }, ready: true });
    // the secret is there, masked as any other
    expect(s.email.smtp.password).toContain('••');
    expect(s.ingest.retention.rawDays).toBe(3);
    // nothing of it written: the console's stays as it was, under it
    expect((await db`select value from settings where key = 'email'`)[0]?.value?.smtp?.host).not.toBe(`smtp.declared-${RUN}.test`);
  });

  test('is not changed from the console nor the admin API, said where it changes', async () => {
    const email = await call('PUT', '/settings/email', { from: 'someone@example.com' });
    expect(email.status).toBe(409);
    expect(email.body.error).toContain('set by the installation');
    expect(email.body.error).toContain('APIM_SETTINGS_FILE');
    expect((await call('PUT', '/settings/ingest', { retention: { rawDays: 9 } })).status).toBe(409);
    // a new key of the hashes stays the product's to make
    expect((await call('PUT', '/settings/ingest', { rotateKey: true })).status).toBe(200);
    expect((await call('GET', '/settings')).body.ingest.retention.rawDays).toBe(3);
  });
});

describe('a section declared as a first value', () => {
  test('is written once where the console has nothing, then is the console’s', async () => {
    expect((await db`select value from settings where key = 'auth'`)[0].value.oidc.label).toBe(`Declared SSO ${RUN}`);
    expect((await call('PUT', '/settings/auth', { oidc: { label: 'Changed in the console' } })).status).toBe(200);
    // started again: not written again, even once the console's is gone
    await declared.applyDeclared();
    expect((await call('GET', '/settings')).body.auth.oidc.label).toBe('Changed in the console');
    await db`delete from settings where key = 'auth'`;
    await declared.applyDeclared();
    expect((await db`select 1 from settings where key = 'auth'`).length).toBe(0);
  });
});

describe('the audit exporters the installation declares', () => {
  test('its own made as declared, read only; a first value made once, the console’s', async () => {
    const siem = await exporterNamed(`Siem ${RUN}`);
    expect(siem).toMatchObject({ managed_by: 'installation', url: `https://siem.declared-${RUN}.test/ingest`, actions: ['api.'] });
    expect(siem.headers.Authorization).not.toContain(`siem-${RUN}`);
    expect((await db`select headers from audit_exporters where id = ${siem.id}`)[0].headers.Authorization).not.toContain(`siem-${RUN}`);
    expect((await call('PUT', `/audit/exporters/${siem.id}`, { url: 'https://elsewhere.example' })).status).toBe(409);
    expect((await call('DELETE', `/audit/exporters/${siem.id}`)).status).toBe(409);
    const seeded = await exporterNamed(`Seeded ${RUN}`);
    expect(seeded.managed_by).toBeNull();
    expect((await call('PUT', `/audit/exporters/${seeded.id}`, { url: 'https://moved.example/ingest' })).status).toBe(200);
  });

  test('changed where declared, followed at the next start — its cursor kept —; no longer declared, deleted', async () => {
    const before = await exporterNamed(`Siem ${RUN}`);
    await db`update audit_exporters set cursor = 42 where id = ${before.id}`;
    const now = declared.declaredExporters();
    declared.setDeclared({ auditExporters: [{ ...now.managed[0], url: `https://siem2.declared-${RUN}.test/ingest` }, { ...now.initial[0], initial: true }] });
    expect((await declared.applyDeclared()).exporters).toEqual({ kept: 1, deleted: 0 });
    const after = await exporterNamed(`Siem ${RUN}`);
    expect(after).toMatchObject({ id: before.id, url: `https://siem2.declared-${RUN}.test/ingest` });
    expect(Number((await db`select cursor from audit_exporters where id = ${before.id}`)[0].cursor)).toBe(42);
    declared.setDeclared({});
    expect((await declared.applyDeclared()).exporters.deleted).toBe(1);
    expect(await exporterNamed(`Siem ${RUN}`)).toBeUndefined();
    // the first value, the console's since, stays
    expect((await exporterNamed(`Seeded ${RUN}`)).url).toBe('https://moved.example/ingest');
  });
});
