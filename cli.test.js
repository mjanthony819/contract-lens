// CLI contract tests: exit codes, formats and the session-file gate.
// cli.js is the entry point other tools script against, so its exit code is
// part of its interface: 0 gate passes, 1 gate open, 2 input error.
// Run: node --test cli.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSpec, compareSpecs } from './engine.js';
import { items, pairFingerprint, sessionFile } from './review.js';

const dir = mkdtempSync(join(tmpdir(), 'contract-lens-cli-'));

const spec = (n) => JSON.stringify({
  openapi: '3.0.3',
  info: { title: 'T', version: '1' },
  paths: {
    '/x': {
      post: {
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { n } } } } },
        responses: { 200: { description: 'ok' } },
      },
    },
  },
});
const BASE = spec({ type: 'number', minimum: 0 });
const BREAKING = spec({ type: 'integer', minimum: 0 });
const basePath = join(dir, 'base.json');
const breakPath = join(dir, 'break.json');
const samePath = join(dir, 'same.json');
writeFileSync(basePath, BASE);
writeFileSync(breakPath, BREAKING);
writeFileSync(samePath, BASE);

const run = (...args) => spawnSync(process.execPath, ['cli.js', ...args], { encoding: 'utf8' });

const report = compareSpecs(parseSpec(BASE), parseSpec(BREAKING));
const pair = pairFingerprint(parseSpec(BASE), parseSpec(BREAKING));
const keys = items(report).map((i) => i.key);
assert.equal(keys.length, 1, 'fixture should produce exactly one finding');

function session(name, decisions, override = {}) {
  const body = { ...JSON.parse(sessionFile(report, decisions, { pair })), ...override };
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(body));
  return path;
}

test('identical specs pass the gate with exit 0', () => {
  const r = run(basePath, samePath);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Gate \(breaking\): PASS/);
});

test('an open gate exits 1 in every format', () => {
  for (const args of [[], ['--format', 'md'], ['--format', 'json']]) {
    const r = run(basePath, breakPath, ...args);
    assert.equal(r.status, 1, `exit code for ${args.join(' ') || 'text'}`);
  }
  const json = JSON.parse(run(basePath, breakPath, '--format', 'json').stdout);
  assert.equal(json.gate.pass, false);
  assert.equal(json.gate.blocking, 1);
  assert.equal(json.report.findings.length, 1);
});

test('a recorded decision with a note closes the gate', () => {
  const s = session('ok.json', { [keys[0]]: { status: 'accepted-risk', note: 'callers only send integers' } });
  const r = run(basePath, breakPath, '--decisions', s);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /decision: accepted-risk/);
  const md = run(basePath, breakPath, '--decisions', s, '--format', 'md');
  assert.equal(md.status, 0);
  assert.match(md.stdout, /Accepted risk - callers only send integers/);
});

test('a decision without a note leaves the gate open', () => {
  const s = session('blank.json', { [keys[0]]: { status: 'accepted-risk', note: '   ' } });
  const r = run(basePath, breakPath, '--decisions', s);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /OPEN, 1 blocking item/);
});

test('a session for another spec pair is refused as an input error', () => {
  const s = session('other-pair.json', { [keys[0]]: { status: 'accepted-risk', note: 'x' } }, { pair: 'a'.repeat(64) });
  const r = run(basePath, breakPath, '--decisions', s);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /different baseline\/candidate pair/);
});

test('a session without a fingerprint is refused', () => {
  const s = session('no-pair.json', { [keys[0]]: { status: 'accepted-risk', note: 'x' } }, { pair: null });
  const r = run(basePath, breakPath, '--decisions', s);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no spec fingerprint/);
});

test('decisions that match nothing in this comparison are reported, not ignored', () => {
  const s = session('stale.json', {}, { decisions: { 'breaking|POST /nope|body|Gone': { status: 'accepted-risk', note: 'x' } } });
  const r = run(basePath, breakPath, '--decisions', s);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /match no finding/);
});

test('bad input exits 2 with usage', () => {
  const badOpt = run('--nope', basePath, breakPath);
  assert.equal(badOpt.status, 2);
  // input errors go to stderr, results to stdout
  assert.match(badOpt.stderr, /Unknown option/);
  assert.equal(badOpt.stdout, '');
  assert.equal(run(basePath).status, 2);
  assert.equal(run(basePath, breakPath, '--fail-on', 'nope').status, 2);
  assert.equal(run(basePath, breakPath, '--format', 'xml').status, 2);
  assert.equal(run(join(dir, 'missing.json'), breakPath).status, 2);
  assert.match(run(join(dir, 'missing.json'), breakPath).stderr, /ENOENT/);
});

test('--help prints usage and exits 0', () => {
  const r = run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: node cli\.js/);
});
