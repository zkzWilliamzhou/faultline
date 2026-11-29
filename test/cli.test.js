import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'faultline-cli-'));

after(() => rmSync(dir, { recursive: true, force: true }));

function file(name, contents) {
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

function envelope(message = 'boom', at = '2020-01-01T00:00:00.000Z') {
  return {
    v: 1,
    kind: 'error',
    name: 'Error',
    message,
    frames: [{ type: 'call', fn: 'foo', file: '/app/a.js', line: 1, column: 2, async: false }],
    props: {},
    cause: null,
    realm: 'node',
    at,
    fingerprint: 'fp'
  };
}

test('cli --help, -h and no command print usage with exit code 0', () => {
  for (const args of [[], ['--help'], ['-h']]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /faultline — portable error envelopes/);
    assert.match(result.stdout, /faultline group <file\.jsonl>/);
    assert.match(result.stdout, /faultline inspect <file\.json>/);
    assert.match(result.stdout, /faultline verify <file\.json>/);
  }
});

test('cli rejects unknown commands and missing paths', () => {
  const unknown = run(['nope']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown command: nope/);
  assert.match(unknown.stdout, /Usage:/);

  for (const command of ['group', 'inspect', 'verify']) {
    const result = run([command]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${command} requires a file path`));
    assert.match(result.stdout, /Usage:/);
  }
});

test('cli group groups JSONL envelopes, unwraps entries and skips invalid envelopes', () => {
  const e1 = envelope('boom', 't1');
  const wrapped = envelope('boom', 't2');
  const e2 = envelope('other', 't3');
  const path = file('in.jsonl', [
    JSON.stringify(e1),
    JSON.stringify({ envelope: wrapped }),
    JSON.stringify(e2),
    JSON.stringify({ v: 2 }),
    '',
    JSON.stringify(e1)
  ].join('\n'));

  const result = run(['group', path]);
  assert.equal(result.status, 0, result.stderr);
  const groups = JSON.parse(result.stdout);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.count), [3, 1]);
  assert.equal(groups[0].first, 't1');
  assert.equal(groups[0].sample.message, 'boom');
  assert.equal(groups[1].sample.message, 'other');
  assert.ok(groups.every((g) => typeof g.fingerprint === 'string'));
});

test('cli group exits non-zero on malformed JSON lines', () => {
  const path = file('bad.jsonl', `${JSON.stringify(envelope())}\n{not json}\n`);
  const result = run(['group', path]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid JSON on line 2/);
  assert.equal(result.stdout, '');
});

test('cli group prints an empty array for an empty file', () => {
  const path = file('empty.jsonl', '\n\n');
  const result = run(['group', path]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), []);
});

test('cli inspect prints a readable envelope summary', () => {
  const path = file('one.json', JSON.stringify(envelope()));
  const result = run(['inspect', path]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Envelope v1/);
  assert.match(result.stdout, /  kind:        error/);
  assert.match(result.stdout, /  name:        Error/);
  assert.match(result.stdout, /  message:     boom/);
  assert.match(result.stdout, /  realm:       node/);
  assert.match(result.stdout, /  fingerprint: fp/);
  assert.match(result.stdout, /  frames:      1/);
  assert.match(result.stdout, /    at foo \(\/app\/a\.js:1:2\)/);
});

test('cli inspect unwraps envelopes and shows props and cause', () => {
  const env = envelope();
  env.props = { code: 'E1' };
  env.cause = envelope('inner', 't0');
  const path = file('wrapped.json', JSON.stringify({ envelope: env }));
  const result = run(['inspect', path]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /  props:       \{"code":"E1"\}/);
  assert.match(result.stdout, /  cause:       Error: inner \(fp\)/);
});

test('cli inspect rejects invalid envelopes and invalid JSON', () => {
  const badEnvelope = file('bad-env.json', JSON.stringify({ v: 2 }));
  const invalid = run(['inspect', badEnvelope]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /invalid envelope: v must be 1/);

  const badJson = file('bad-json.json', '{oops');
  const malformed = run(['inspect', badJson]);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /invalid JSON/);
});

test('cli verify prints ok/error JSON with matching exit codes', () => {
  const good = file('good.json', JSON.stringify(envelope()));
  const valid = run(['verify', good]);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { ok: true });

  const bad = file('verify-bad.json', JSON.stringify({ ...envelope(), kind: 'weird' }));
  const invalid = run(['verify', bad]);
  assert.equal(invalid.status, 1);
  const parsed = JSON.parse(invalid.stdout);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((error) => /kind must be one of/.test(error)));
});

test('cli reports missing files with exit code 1 for every file command', () => {
  for (const command of ['group', 'inspect', 'verify']) {
    const result = run([command, join(dir, 'missing.json')]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot read/);
  }
});
