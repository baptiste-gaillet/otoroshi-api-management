#!/usr/bin/env bun
// Prepares a release: the version written wherever the repository names it, checked, committed and
// tagged v<version>; pushed with --push, which starts the release workflow. Its notes are written by
// hand beforehand — the section `## <version>` of CHANGELOG.md, the body of the GitHub release —, and
// may be left uncommitted: they go into the commit of the release.
//
//   bun scripts/release.js 0.3.0 --dry-run   what it would do, nothing written
//   bun scripts/release.js 0.3.0             bump, check, commit, tag
//   bun scripts/release.js 0.3.0 --push      and push main and the tag
import { readFileSync, writeFileSync } from 'node:fs';

// Where the version is written. Each pattern has to match the current version at least once: a page
// reworded without it fails here, not after a release that still names the previous version.
export const VERSION_FILES = [
  { file: 'package.json', patterns: [(v) => `"version": "${v}"`] },
  {
    file: 'deploy/helm/otoroshi-api-management/Chart.yaml',
    patterns: [(v) => `\nversion: ${v}\n`, (v) => `\nappVersion: "${v}"\n`],
  },
  { file: 'README.md', patterns: [(v) => `**Status: ${v},`] },
  { file: 'documentation/docs/overview.mdx', patterns: [(v) => `\n${v} is a beta`] },
  // the page of the release and its downloads
  { file: 'documentation/docs/quickstart.mdx', patterns: [(v) => `/v${v}`] },
  // the clone at the tag, the image pinned in the values and in the Kustomize overlay
  { file: 'documentation/docs/install-kubernetes.mdx', patterns: [(v) => `--branch v${v} `, (v) => `"${v}"`] },
];

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

// The text of a file with the version changed, and how many times each pattern matched; an error
// names the patterns that did not.
export function bump(text, patterns, from, to) {
  const missing = [];
  const counts = [];
  for (const pattern of patterns) {
    const count = text.split(pattern(from)).length - 1;
    counts.push(count);
    if (!count) missing.push(pattern(from).trim());
    else text = text.replaceAll(pattern(from), pattern(to));
  }
  return { text, counts, missing };
}

// The notes of a version in CHANGELOG.md, as the release workflow extracts them: the lines under
// `## <version>` or `## <version> …`, up to the next section.
export function notesOf(changelog, version) {
  const out = [];
  let on = false;
  for (const line of changelog.split('\n')) {
    if (line.startsWith('## ')) {
      on = line === `## ${version}` || line.startsWith(`## ${version} `);
      continue;
    }
    if (on) out.push(line);
  }
  return out.join('\n').trim();
}

// The first paragraph of the notes, when it is not a heading or a list: the subject of the commit.
export function summaryOf(notes) {
  const first = notes.split(/\n\s*\n/)[0] || '';
  if (!first || /^(#|-|\*|\|)/.test(first)) return '';
  return first.replace(/\s+/g, ' ').trim();
}

function git(...args) {
  const out = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { ok: out.exitCode === 0, out: out.stdout.toString().trimEnd(), err: out.stderr.toString().trim() };
}

function run(cmd) {
  console.log(`\n$ ${cmd.join(' ')}`);
  return Bun.spawnSync(cmd, { stdout: 'inherit', stderr: 'inherit' }).exitCode === 0;
}

function fail(lines) {
  console.error(['', ...lines.map((l) => `✗ ${l}`), ''].join('\n'));
  process.exit(1);
}

async function main(argv) {
  const version = argv.find((a) => !a.startsWith('--'));
  const dryRun = argv.includes('--dry-run');
  const push = argv.includes('--push');
  const unknown = argv.filter((a) => a.startsWith('--') && !['--dry-run', '--push'].includes(a));
  if (!version || unknown.length) {
    fail([
      ...unknown.map((a) => `unknown option ${a}`),
      'usage: mise run release <version> [--dry-run] [--push]   (e.g. mise run release 0.3.0 --dry-run)',
    ]);
  }

  const current = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const tag = `v${version}`;
  const errors = [];

  // what is released
  if (!VERSION.test(version)) errors.push(`${version} is not a version (x.y.z)`);
  else if (Bun.semver.order(version, current) <= 0) errors.push(`${version} does not come after ${current}, the version of package.json`);
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').out;
  if (branch !== 'main') errors.push(`on the branch ${branch}: a release is made from main`);
  const dirty = git('status', '--porcelain', '--untracked-files=no').out.split('\n').filter(Boolean).map((l) => l.slice(3));
  const others = dirty.filter((f) => f !== 'CHANGELOG.md');
  if (others.length) errors.push(`changes not committed, besides CHANGELOG.md: ${others.join(', ')}`);
  const behind = git('rev-list', '--count', 'HEAD..origin/main');
  if (behind.ok && Number(behind.out) > 0) errors.push(`main is ${behind.out} commit(s) behind origin/main: pull first`);
  if (git('rev-parse', '-q', '--verify', `refs/tags/${tag}`).ok) errors.push(`the tag ${tag} exists already`);

  // its notes
  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  const notes = notesOf(changelog, version);
  if (!notes) errors.push(`CHANGELOG.md has no notes for ${version}: write them under "## ${version} — …" (the Unreleased section, renamed)`);
  if (notesOf(changelog, 'Unreleased')) errors.push(`CHANGELOG.md still has notes under "## Unreleased": move them into the section of ${version}`);

  // the version, wherever the repository names it
  const bumped = [];
  for (const { file, patterns } of VERSION_FILES) {
    const result = bump(readFileSync(file, 'utf8'), patterns, current, version);
    if (result.missing.length) {
      errors.push(`${file} no longer names ${current} as expected (${result.missing.join(', ')}): update VERSION_FILES in scripts/release.js`);
    }
    bumped.push({ file, ...result });
  }

  if (errors.length) fail(errors);

  const summary = summaryOf(notes);
  const message = summary ? `Release ${version}: ${summary}` : `Release ${version}`;
  const files = [...VERSION_FILES.map((f) => f.file), ...(dirty.includes('CHANGELOG.md') ? ['CHANGELOG.md'] : [])];

  console.log(`Release ${current} → ${version}`);
  for (const b of bumped) console.log(`  ${b.file}: ${b.counts.reduce((a, c) => a + c, 0)} replaced`);
  console.log(`  CHANGELOG.md: ${notes.split('\n').length} lines of notes${dirty.includes('CHANGELOG.md') ? ', committed with the release' : ''}`);
  console.log(`\nThe commit: ${message}`);
  console.log(`The tag: ${tag}`);

  if (dryRun) {
    console.log('\nDry run: nothing written. Then: check (syntax, French texts), the unit tests, the executable, the documentation; the commit and the tag' + (push ? '; the push.' : '.'));
    return;
  }

  for (const b of bumped) writeFileSync(b.file, b.text);

  const checks = [
    ['mise', 'run', 'check'],
    ['mise', 'run', 'test:unit'],
    ['mise', 'run', 'build:binary'],
    ['mise', 'run', 'docs:build'],
  ];
  const restore = () => {
    git('checkout', '--', ...VERSION_FILES.map((f) => f.file));
    console.error(`The version is back to ${current}; CHANGELOG.md is left as it was.`);
  };
  for (const cmd of checks) {
    if (!run(cmd)) {
      restore();
      fail([`${cmd.join(' ')} failed: nothing committed`]);
    }
  }
  const binary = Bun.spawnSync(['dist/bin/otoroshi-apim', '--version'], { stdout: 'pipe' }).stdout.toString().trim();
  if (binary !== `otoroshi-apim ${version}`) {
    restore();
    fail([`the executable says "${binary}", not otoroshi-apim ${version}: nothing committed`]);
  }

  const add = git('add', '--', ...files);
  const commit = add.ok && git('commit', '-q', '-m', message);
  if (!commit?.ok) fail([`the commit failed: ${(commit || add).err}`]);
  const tagged = git('tag', '-a', tag, '-m', version);
  if (!tagged.ok) fail([`the tag failed: ${tagged.err}`]);
  console.log(`\n✓ ${git('log', '--oneline', '-1').out}`);
  console.log(`✓ tag ${tag}`);

  if (!push) {
    console.log(`\nTo publish it: git push --atomic origin main ${tag}`);
    console.log(`To undo it instead: git tag -d ${tag} && git reset --hard HEAD~1`);
    return;
  }
  if (!run(['git', 'push', '--atomic', 'origin', 'main', tag])) {
    fail([`the push failed: the commit and the tag are local — git push --atomic origin main ${tag}`]);
  }
  console.log(`\n✓ pushed: the release workflow publishes ${tag} (the Actions tab of the repository), then its page`);
  console.log('  https://github.com/cloud-apim/otoroshi-api-management/releases/tag/' + tag);
}

if (import.meta.main) await main(process.argv.slice(2));
