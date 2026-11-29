import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capture,
  restore,
  fingerprint,
  group,
  validateEnvelope,
  isEnvelope
} from '../src/envelope.js';

function validEnvelope(overrides = {}) {
  return {
    v: 1,
    kind: 'error',
    name: 'Error',
    message: 'boom',
    frames: [],
    props: {},
    cause: null,
    realm: 'node',
    at: '2020-01-01T00:00:00.000Z',
    fingerprint: '0000000000000000',
    ...overrides
  };
}

function stackError(prefix, file) {
  const error = new Error('boom');
  error.stack = `Error: boom\n    at foo (${prefix}${file}:1:2)`;
  return error;
}

test('capture() captures an Error subclass with custom props and option overrides', () => {
  class CustomError extends Error {}
  const error = new CustomError('kaboom');
  error.name = 'CustomError'; // Error subclasses inherit name "Error" unless set.
  error.code = 'E_TEST';
  error.stack = 'CustomError: kaboom\n    at run (/app/src/run.js:10:3)';

  const env = capture(error, { realm: 'window', now: 0, cwd: '/app' });
  assert.equal(env.v, 1);
  assert.equal(env.kind, 'error');
  assert.equal(env.name, 'CustomError');
  assert.equal(env.message, 'kaboom');
  assert.equal(env.realm, 'window');
  assert.equal(env.at, '1970-01-01T00:00:00.000Z');
  assert.equal(env.cause, null);
  assert.deepEqual(env.props, { code: 'E_TEST' });
  assert.deepEqual(env.frames, [
    { type: 'call', fn: 'run', file: '/app/src/run.js', line: 10, column: 3, async: false }
  ]);
  assert.match(env.fingerprint, /^[0-9a-f]{16}$/);
});

test('capture() handles cross-realm error-like objects and primitives', () => {
  const env = capture({
    name: 'ForeignError',
    message: 'oops',
    stack: 'ForeignError: oops\n    at foreign (http://x/app.js:5:1)'
  }, { now: 0 });
  assert.equal(env.kind, 'errorlike');
  assert.equal(env.name, 'ForeignError');
  assert.equal(env.message, 'oops');
  assert.equal(env.frames[0].file, 'http://x/app.js');

  const string = capture('plain string', { now: 0 });
  assert.equal(string.kind, 'primitive');
  assert.equal(string.name, 'Primitive');
  assert.equal(string.message, 'plain string');
  assert.deepEqual(string.frames, []);
  assert.deepEqual(string.props, {});
  assert.equal(string.cause, null);

  const undef = capture(undefined, { now: 0 });
  assert.equal(undef.kind, 'primitive');
  assert.equal(undef.message, 'undefined');
});

test('capture() bounds cause chains at 7 nested causes', () => {
  const root = new Error('root');
  let cursor = root;
  for (let index = 1; index <= 12; index++) {
    const next = new Error(`cause-${index}`);
    cursor.cause = next;
    cursor = next;
  }

  const env = capture(root, { now: 0 });
  const messages = [];
  let current = env;
  while (current && current.cause) {
    messages.push(current.cause.message);
    current = current.cause;
  }
  assert.deepEqual(messages, [
    'cause-1', 'cause-2', 'cause-3', 'cause-4', 'cause-5', 'cause-6', 'cause-7'
  ]);
  assert.equal(current.message, 'cause-7');
  assert.equal(current.cause, null);
});

test('capture() terminates on self-referential and mutually cyclic causes', () => {
  const a = new Error('a');
  const b = new Error('b');
  a.cause = b;
  b.cause = a;

  const env = capture(a, { now: 0 });
  assert.equal(env.cause.message, 'b');
  assert.equal(env.cause.cause, null);

  const self = new Error('self');
  self.cause = self;
  assert.equal(capture(self, { now: 0 }).cause, null);
});

test('capture() survives throwing getters and a hostile Object.keys', () => {
  const hostile = {};
  Object.defineProperty(hostile, 'name', { enumerable: true, get() { throw new Error('no name'); } });
  Object.defineProperty(hostile, 'message', { enumerable: true, get() { throw new Error('no message'); } });
  Object.defineProperty(hostile, 'stack', { enumerable: true, get() { throw new Error('no stack'); } });
  Object.defineProperty(hostile, 'bad', { enumerable: true, get() { throw new Error('no bad'); } });

  const env = capture(hostile, { now: 0 });
  assert.equal(env.kind, 'primitive');
  assert.equal(env.name, 'Primitive');
  assert.equal(env.message, '[object Object]');
  assert.deepEqual(env.frames, []);
  assert.equal(env.props.bad, null);

  const proxy = new Proxy({}, { ownKeys() { throw new Error('no keys'); } });
  const proxied = capture(proxy, { now: 0 });
  assert.deepEqual(proxied.props, {});
  assert.deepEqual(proxied.frames, []);
});

test('capture() honors maxProps and caps string length', () => {
  const error = new Error('capped');
  error.long = 'x'.repeat(1000);
  for (let index = 0; index < 25; index++) error[`p${index}`] = `v${index}`;

  const limited = capture(error, { now: 0, maxProps: 3 });
  assert.deepEqual(Object.keys(limited.props), ['long', 'p0', 'p1']);

  const all = capture(error, { now: 0 });
  assert.equal(Object.keys(all.props).length, 16);
  assert.equal(all.props.long.length, 512);
  assert.equal(all.props.long, 'x'.repeat(512));
});

test('capture() serializes cyclic and nested custom props safely', () => {
  const error = new Error('cyclic');
  const nested = { name: 'inner' };
  nested.self = nested;
  error.detail = nested;
  error.arr = [nested, 1, 2];

  const env = capture(error, { now: 0 });
  assert.equal(env.props.detail.name, 'inner');
  assert.equal(env.props.detail.self, '[Circular]');
  // The nested value inside the array is one level deeper: depth exhaustion is
  // checked before the cycle, so the bounded marker there is "[Object]".
  assert.equal(env.props.arr[0].self, '[Object]');
  assert.equal(env.props.arr[1], 1);
  assert.equal(env.props.arr[2], 2);
});

test('capture() drops prototype-polluting keys from props', () => {
  const error = new Error('unsafe');
  Object.defineProperty(error, '__proto__', { value: { polluted: 1 }, enumerable: true });
  Object.defineProperty(error, 'constructor', { value: { polluted: 1 }, enumerable: true });
  Object.defineProperty(error, 'prototype', { value: { polluted: 1 }, enumerable: true });
  error.safe = 1;

  const env = capture(error, { now: 0 });
  assert.deepEqual(env.props, { safe: 1 });
  assert.equal({}.polluted, undefined);
});

test('restore() produces a real Error with cause, stack and safe props', () => {
  const original = new Error('outer', { cause: new Error('inner') });
  original.code = 'E_X';
  original.stack = 'Error: outer\n    at foo (/app/a.js:1:2)';

  const env = capture(original, { now: 0 });
  const restored = restore(env);

  assert.ok(restored instanceof Error);
  assert.equal(restored.name, 'Error');
  assert.equal(restored.message, 'outer');
  assert.equal(restored.stack, 'Error: outer\n    at foo (/app/a.js:1:2)');
  assert.ok(restored.cause instanceof Error);
  assert.equal(restored.cause.message, 'inner');
  assert.equal(restored.code, 'E_X');
});

test('restore() drops blocked keys and never throws on hostile props', () => {
  const props = Object.create(null);
  props.safe = 1;
  Object.defineProperty(props, '__proto__', { value: { polluted: true }, enumerable: true });
  props.constructor = 'x';
  const env = validEnvelope({ props });

  const restored = restore(env);
  assert.equal(restored.safe, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(restored, '__proto__'), false);
  assert.equal({}.polluted, undefined);
  assert.doesNotThrow(() => restore(validEnvelope({ props: new Proxy({}, { ownKeys() { throw new Error('x'); } }) })));
});

test('restore() does not let hostile props overwrite name, message, stack or cause', () => {
  const props = {
    name: 'evil',
    message: 'evil',
    stack: 'evil',
    cause: { evil: true },
    constructor: 'evil',
    prototype: 'evil',
    code: 'E_OK'
  };
  Object.defineProperty(props, '__proto__', { value: { polluted: true }, enumerable: true });
  const env = validEnvelope({ props });

  const restored = restore(env);
  assert.ok(restored instanceof Error);
  assert.equal(restored.name, 'Error');
  assert.equal(restored.message, 'boom');
  assert.equal(restored.stack, 'Error: boom\n');
  assert.equal(restored.cause, undefined);
  assert.equal(restored.code, 'E_OK');
  assert.equal({}.polluted, undefined);
});

test('restore() treats an undefined cause as no cause', () => {
  const env = validEnvelope();
  env.cause = undefined;
  assert.deepEqual(validateEnvelope(env), []);
  assert.equal(restore(env).cause, undefined);
});

test('restore() never throws on an original frame with hostile coercions', () => {
  const source = { toString() { throw new Error('evil toString'); } };
  const env = validEnvelope({
    frames: [{ type: 'call', fn: 'f', file: 'a.js', line: 1, column: 0, async: false, original: { source, line: source, column: source } }]
  });
  assert.deepEqual(validateEnvelope(env), []);
  const restored = restore(env);
  assert.match(restored.stack, /original: <unknown>:\?:\?/);
});

test('restore() degrades invalid envelopes to a plain Error', () => {
  for (const bad of [null, undefined, 42, [], {}, { v: 2 }, validEnvelope({ frames: 'nope' })]) {
    const error = restore(bad);
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'Error');
  }
});

test('fingerprint() is stable across cwd prefixes and realms', () => {
  const a = capture(stackError('/checkout-a/', 'src/a.js'), { cwd: '/checkout-a', realm: 'node', now: 0 });
  const b = capture(stackError('/checkout-b/', 'src/a.js'), { cwd: '/checkout-b', realm: 'window', now: 0 });

  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(fingerprint(a, { cwd: '/checkout-a' }), fingerprint(b, { cwd: '/checkout-b' }));
  assert.equal(fingerprint(a), fingerprint(a));
  assert.notEqual(fingerprint(a), fingerprint(b));
  assert.equal(
    fingerprint(validEnvelope({ realm: 'worker' })),
    fingerprint(validEnvelope({ realm: 'node' }))
  );
});

test('fingerprint() includeLocation changes the hash', () => {
  const env = validEnvelope({
    frames: [{ type: 'call', fn: 'f', file: '/app/a.js', line: 1, column: 2, async: false }]
  });
  const plain = fingerprint(env);
  const located = fingerprint(env, { includeLocation: true });
  assert.notEqual(plain, located);
  assert.match(located, /^[0-9a-f]{16}$/);

  const moved = structuredClone(env);
  moved.frames[0].line = 99;
  assert.equal(fingerprint(moved), plain);
  assert.notEqual(fingerprint(moved, { includeLocation: true }), located);
});

test('group() sorts by count desc then fingerprint asc, skipping invalid entries', () => {
  const e1 = validEnvelope({ message: 'one', at: 't1' });
  const e2 = validEnvelope({ message: 'two', at: 't2' });
  const e3 = validEnvelope({ message: 'three', at: 't3' });
  const list = [e1, { envelope: e1 }, e1, e1, e2, e2, e2, e2, e3, null, 'bad', {}];

  const groups = group(list);
  const fp1 = fingerprint(e1);
  const fp2 = fingerprint(e2);
  const fp3 = fingerprint(e3);
  const ties = [fp1, fp2].sort();

  assert.deepEqual(groups.map((g) => g.fingerprint), [ties[0], ties[1], fp3]);
  assert.deepEqual(groups.map((g) => g.count), [4, 4, 1]);

  const first = groups.find((g) => g.fingerprint === fp1);
  assert.equal(first.first, 't1');
  assert.equal(first.sample, e1);
  assert.equal(groups.find((g) => g.fingerprint === fp3).first, 't3');
});

test('group() tolerates non-arrays and forwards options to fingerprint', () => {
  assert.deepEqual(group(null), []);
  assert.deepEqual(group([]), []);
  const env = validEnvelope({
    frames: [{ type: 'call', fn: 'f', file: '/app/a.js', line: 1, column: 2, async: false }]
  });
  assert.equal(group([env], { includeLocation: true })[0].fingerprint, fingerprint(env, { includeLocation: true }));
});

test('fingerprint() and group() tolerate hostile getters on untrusted objects', () => {
  const hostileFrames = { get frames() { throw new Error('no frames'); } };
  assert.doesNotThrow(() => fingerprint(hostileFrames));
  assert.match(fingerprint(hostileFrames), /^[0-9a-f]{16}$/);

  const hostileEntry = { get envelope() { throw new Error('no envelope'); } };
  assert.doesNotThrow(() => group([hostileEntry]));
  assert.deepEqual(group([hostileEntry]), []);

  const env = validEnvelope();
  Object.defineProperty(env, 'name', { enumerable: true, get() { throw new Error('no name'); } });
  assert.doesNotThrow(() => fingerprint(env));
  assert.deepEqual(group([env]), []);
});

test('validateEnvelope and isEnvelope enforce the envelope shape', () => {
  assert.deepEqual(validateEnvelope(validEnvelope()), []);
  assert.equal(isEnvelope(validEnvelope()), true);
  assert.equal(isEnvelope(capture(new Error('ok'), { now: 0 })), true);

  assert.deepEqual(validateEnvelope(null), ['envelope must be a non-null object']);
  assert.deepEqual(validateEnvelope([]), ['envelope must be a non-null object']);
  assert.deepEqual(validateEnvelope(42), ['envelope must be a non-null object']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), v: 2 }), ['v must be 1']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), kind: 'weird' }), [
    'kind must be one of error, errorlike, primitive'
  ]);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), name: 42 }), ['name must be a string']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), message: null }), ['message must be a string']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), frames: 'nope' }), ['frames must be an array']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), frames: [null] }), ['frames[0] must be an object']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), frames: [{ line: '1', column: null }] }), [
    'frames[0].line must be a number or null'
  ]);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), props: [] }), ['props must be a plain object']);
  assert.deepEqual(validateEnvelope({ ...validEnvelope(), at: 42 }), ['at must be a string']);

  const badCause = validateEnvelope({ ...validEnvelope(), cause: {} });
  assert.equal(badCause.length, 7);
  assert.ok(badCause.every((error) => error.startsWith('cause: ')));

  const cyclic = validEnvelope();
  cyclic.cause = cyclic;
  assert.deepEqual(validateEnvelope(cyclic), ['cause: envelope contains a cycle']);

  let deep = validEnvelope({ message: 'deep', cause: validEnvelope() });
  for (let index = 0; index < 7; index++) deep = validEnvelope({ message: `deep-${index}`, cause: deep });
  assert.ok(validateEnvelope(deep).some((error) => error.includes('cause chain exceeds maximum depth')));
});
