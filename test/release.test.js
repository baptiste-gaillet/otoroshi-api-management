// The release script: the version is found wherever the repository names it — a page reworded
// without it fails here, not at the next release —, changed there, and the notes of a version read
// from CHANGELOG.md as the release workflow reads them.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { VERSION_FILES, bump, notesOf, summaryOf } from '../scripts/release.js';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;

describe('the version, wherever the repository names it', () => {
  for (const { file, patterns } of VERSION_FILES) {
    test(`${file} names ${version}`, () => {
      const { missing } = bump(readFileSync(file, 'utf8'), patterns, version, '99.0.0');
      expect(missing).toEqual([]);
    });
  }

  test('the release has its notes in CHANGELOG.md', () => {
    expect(notesOf(readFileSync('CHANGELOG.md', 'utf8'), version)).not.toBe('');
  });
});

describe('bump', () => {
  const patterns = [(v) => `"version": "${v}"`, (v) => `/v${v}`];

  test('every occurrence of every pattern, nothing else', () => {
    const text = '{"version": "1.2.3"}\nreleases/tag/v1.2.3 releases/download/v1.2.3/x\nsince 1.2.3';
    const { text: out, counts, missing } = bump(text, patterns, '1.2.3', '1.3.0');
    expect(out).toBe('{"version": "1.3.0"}\nreleases/tag/v1.3.0 releases/download/v1.3.0/x\nsince 1.2.3');
    expect(counts).toEqual([1, 2]);
    expect(missing).toEqual([]);
  });

  test('a pattern that no longer matches is named', () => {
    const { missing } = bump('{"version": "1.2.3"}', patterns, '1.2.3', '1.3.0');
    expect(missing).toEqual(['/v1.2.3']);
  });
});

describe('the notes of a version', () => {
  const changelog = [
    '# Changelog',
    '',
    '## Unreleased',
    '',
    '## 1.1.0 — beta',
    '',
    'Plans with a term,',
    'renewed.',
    '',
    '### What changes',
    '',
    '- one',
    '',
    '## 1.0.0',
    '',
    '- first',
    '',
    '## 1.0.0-rc.1 — candidate',
    '',
    '- candidate',
  ].join('\n');

  test('under its heading, with or without a title, up to the next section', () => {
    expect(notesOf(changelog, '1.1.0')).toBe('Plans with a term,\nrenewed.\n\n### What changes\n\n- one');
    expect(notesOf(changelog, '1.0.0')).toBe('- first');
    expect(notesOf(changelog, '1.0.0-rc.1')).toBe('- candidate');
    expect(notesOf(changelog, '1.0')).toBe('');
    expect(notesOf(changelog, 'Unreleased')).toBe('');
  });

  test('the first paragraph is the subject of the commit, unless it is a list or a heading', () => {
    expect(summaryOf(notesOf(changelog, '1.1.0'))).toBe('Plans with a term, renewed.');
    expect(summaryOf(notesOf(changelog, '1.0.0'))).toBe('');
    expect(summaryOf('### What changes\n\n- one')).toBe('');
  });
});
