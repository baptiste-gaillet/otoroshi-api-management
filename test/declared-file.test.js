// The file of the global settings an installation declares (server/domain/declared.js), read: its
// sections, the variables it names, the first values apart, and what is not right — said all at once.

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { declaredExporters, declaredState, initial, loadDeclared, managed, parseDeclared, setDeclared } from '../server/domain/declared.js';

describe('the declared settings', () => {
  test('its sections, the variables named replaced, the installation’s and the first values apart', () => {
    const { settings, problems } = parseDeclared(
      `
email:
  transport: smtp
  from: "API portal <no-reply@example.com>"
  smtp: { host: smtp.example.com, password: "\${SMTP_PASSWORD}" }
auth:
  initial: true
  mode: local
auditExporters:
  - { name: siem, url: "https://siem.example.com/in", headers: { Authorization: "Bearer \${SIEM_TOKEN}" } }
  - { name: archive, initial: true, url: "https://archive.example.com/in" }
`,
      { SMTP_PASSWORD: 's3cret', SIEM_TOKEN: 'tok' }
    );
    expect(problems).toEqual([]);
    setDeclared(settings);
    try {
      expect(managed('email').smtp.password).toBe('s3cret');
      expect(managed('auth')).toBeNull();
      expect(initial('auth')).toEqual({ mode: 'local' });
      expect(managed('ingest')).toBeNull();
      expect(declaredExporters()).toEqual({
        managed: [{ name: 'siem', url: 'https://siem.example.com/in', headers: { Authorization: 'Bearer tok' } }],
        initial: [{ name: 'archive', url: 'https://archive.example.com/in' }],
      });
      expect(declaredState()).toMatchObject({ email: 'managed', auth: 'initial', ingest: null, auditExporters: { managed: ['siem'], initial: ['archive'] } });
    } finally {
      setDeclared({});
    }
  });

  test('JSON too; an empty file declares nothing', () => {
    expect(parseDeclared('{"ingest": {"retention": {"rawDays": 3}}}', {}).settings).toEqual({ ingest: { retention: { rawDays: 3 } } });
    expect(parseDeclared('', {})).toEqual({ settings: {}, problems: [] });
    expect(parseDeclared('# nothing yet\n', {})).toEqual({ settings: {}, problems: [] });
  });

  test('what is not right, all of it', () => {
    const { problems } = parseDeclared(
      `
emails: {}
email: smtp
auth: { initial: "yes" }
auditExporters:
  - { url: "not a url", headers: [] }
  - { name: twice, url: "https://a.example" }
  - { name: twice, url: "https://b.example", actions: "all" }
ingest: { retention: { rawDays: "\${NOT_SET}" } }
`,
      {}
    );
    expect(problems).toEqual([
      'emails: not a section — email, auth, auditExporters, ingest',
      'ingest.retention.rawDays: the variable NOT_SET is not set',
      'email: a map',
      'auth.initial: true or false',
      'auditExporters[0]: a name is needed — the exporter is known by it',
      'auditExporters[0]: a url is needed',
      'auditExporters[0].headers: a map',
      'auditExporters[2]: the name twice is given twice',
      'auditExporters[2].actions: a list',
    ]);
    expect(parseDeclared('[1, 2]', {}).problems).toEqual(['a map of sections: email, auth, auditExporters, ingest']);
    expect(parseDeclared('email: [', {}).problems[0]).toStartWith('neither YAML nor JSON');
  });

  test('a file that cannot be read, or is not right, refuses the start, said why', () => {
    const dir = mkdtempSync(join(tmpdir(), 'apim-declared-'));
    expect(() => loadDeclared(join(dir, 'missing.yaml'))).toThrow('cannot be read (ENOENT)');
    writeFileSync(join(dir, 'bad.yaml'), 'mail: {}\n');
    let error;
    try {
      loadDeclared(join(dir, 'bad.yaml'));
    } catch (e) {
      error = e;
    }
    expect(error.config).toBe(true);
    expect(error.message).toContain('mail: not a section');
    // no file: nothing declared
    expect(loadDeclared(null)).toEqual({});
  });
});
