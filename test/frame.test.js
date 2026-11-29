import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStack, normalizePath, formatFrames } from '../src/frame.js';

test('parseStack handles named functions, bare locations, constructors and async frames', () => {
  const stack = [
    'Error: boom',
    '    at foo (/app/src/a.js:10:5)',
    '    at /app/src/bare.js:2:1',
    '    at new Widget (/app/src/widget.js:3:7)',
    '    at async bar (/app/src/async.js:4:8)',
    '    at async bareAsync (/app/src/bare-async.js:5:9)'
  ].join('\n');

  assert.deepEqual(parseStack(stack), [
    { type: 'call', fn: 'foo', file: '/app/src/a.js', line: 10, column: 5, async: false },
    { type: 'call', fn: null, file: '/app/src/bare.js', line: 2, column: 1, async: false },
    { type: 'call', fn: 'new Widget', file: '/app/src/widget.js', line: 3, column: 7, async: false },
    { type: 'call', fn: 'bar', file: '/app/src/async.js', line: 4, column: 8, async: true },
    { type: 'call', fn: 'bareAsync', file: '/app/src/bare-async.js', line: 5, column: 9, async: true }
  ]);
});

test('parseStack classifies native, node:internal, eval and anonymous frames', () => {
  const stack = [
    '    at Array.forEach (native)',
    '    at processTicksAndRejections (node:internal/process/task_queues:95:5)',
    '    at node:internal/modules/cjs/loader:1234:7',
    '    at eval (eval at run (/app/src/eval.js:1:1), <anonymous>:4:2)',
    '    at Array.map (<anonymous>)'
  ].join('\n');

  assert.deepEqual(parseStack(stack), [
    { type: 'native', fn: 'Array.forEach', file: null, line: null, column: null, async: false },
    { type: 'module', fn: 'processTicksAndRejections', file: 'node:internal/process/task_queues', line: 95, column: 5, async: false },
    { type: 'module', fn: null, file: 'node:internal/modules/cjs/loader', line: 1234, column: 7, async: false },
    { type: 'eval', fn: 'eval', file: '<anonymous>', line: 4, column: 2, async: false },
    { type: 'anonymous', fn: 'Array.map', file: '<anonymous>', line: null, column: null, async: false }
  ]);
});

test('parseStack keeps Windows paths and file/http URLs as written', () => {
  assert.deepEqual(parseStack('    at C:\\proj\\src\\a.js:12:7'), [
    { type: 'call', fn: null, file: 'C:\\proj\\src\\a.js', line: 12, column: 7, async: false }
  ]);
  assert.deepEqual(parseStack('    at foo (file:///app/src/a.js:3:4)'), [
    { type: 'call', fn: 'foo', file: 'file:///app/src/a.js', line: 3, column: 4, async: false }
  ]);
  assert.deepEqual(parseStack('    at http://localhost:3000/bundle.js:7:9'), [
    { type: 'call', fn: null, file: 'http://localhost:3000/bundle.js', line: 7, column: 9, async: false }
  ]);
});

test('parseStack is total for non-string input and ignores non-frame lines', () => {
  for (const bad of [null, undefined, 42, {}, ['at x.js:1:2'], true]) {
    assert.deepEqual(parseStack(bad), []);
  }
  assert.deepEqual(parseStack(''), []);
  assert.deepEqual(parseStack('Error: boom\nnot a frame\n\n  at bar (/b.js:2:3)'), [
    { type: 'call', fn: 'bar', file: '/b.js', line: 2, column: 3, async: false }
  ]);
});

test('parseStack stops at 64 frames', () => {
  const lines = Array.from({ length: 100 }, (_, index) => `    at f${index} (/app/f${index}.js:${index + 1}:1)`);
  const frames = parseStack(lines.join('\n'));
  assert.equal(frames.length, 64);
  assert.equal(frames[0].fn, 'f0');
  assert.equal(frames[63].fn, 'f63');
});

test('normalizePath decodes file URLs and normalizes backslashes', () => {
  assert.equal(normalizePath('file:///app/src/a.js'), '/app/src/a.js');
  assert.equal(normalizePath('file:///app/src/a%20b.js'), '/app/src/a b.js');
  assert.equal(normalizePath('C:\\proj\\src\\a.js'), 'C:/proj/src/a.js');
  assert.equal(normalizePath(''), '<unknown>');
  assert.equal(normalizePath(null), '<unknown>');
  assert.equal(normalizePath(42), '<unknown>');
  assert.equal(normalizePath('<cwd>/src/a.js', '/app'), '<cwd>/src/a.js');
});

test('normalizePath replaces a matching cwd prefix with <cwd>', () => {
  assert.equal(normalizePath('/app', '/app'), '<cwd>');
  assert.equal(normalizePath('/app/src/a.js', '/app'), '<cwd>/src/a.js');
  assert.equal(normalizePath('/app/src/a.js', '/app/'), '<cwd>/src/a.js');
  assert.equal(normalizePath('file:///app/src/a.js', 'file:///app'), '<cwd>/src/a.js');
  assert.equal(normalizePath('/other/src/a.js', '/app'), '/other/src/a.js');
  assert.equal(normalizePath('/application/src/a.js', '/app'), '/application/src/a.js');
});

test('formatFrames renders frames with fn, async, native and original annotations', () => {
  const frames = [
    { type: 'call', fn: 'foo', file: '/app/a.js', line: 10, column: 5, async: false },
    { type: 'call', fn: 'bar', file: '/app/b.js', line: 2, column: 3, async: true },
    { type: 'native', fn: 'Array.forEach', file: null, line: null, column: null, async: false },
    { type: 'call', fn: null, file: '/app/c.js', line: 7, column: null, async: false },
    { type: 'call', fn: null, file: null, line: 9, column: 2, async: false },
    {
      type: 'call',
      fn: 'mapped',
      file: 'src/a.js',
      line: 1,
      column: 0,
      async: false,
      original: { source: 'src/a.ts', line: 2, column: 3 }
    }
  ];

  assert.equal(formatFrames(frames), [
    '    at foo (/app/a.js:10:5)',
    '    at async bar (/app/b.js:2:3)',
    '    at Array.forEach (native)',
    '    at /app/c.js',
    '    at native',
    '    at mapped (src/a.js:1:0) // original: src/a.ts:2:3'
  ].join('\n'));
});

test('formatFrames tolerates non-arrays and invalid entries', () => {
  assert.equal(formatFrames(null), '');
  assert.equal(formatFrames('nope'), '');
  assert.equal(formatFrames([null, 42, 'x', {}]), '    at native');
});

test('formatFrames survives throwing getters and hostile original annotations', () => {
  const frame = {};
  Object.defineProperty(frame, 'fn', { enumerable: true, get() { throw new Error('no fn'); } });
  Object.defineProperty(frame, 'file', { enumerable: true, get() { throw new Error('no file'); } });
  Object.defineProperty(frame, 'original', {
    enumerable: true,
    get() { return { get source() { throw new Error('no source'); }, line: Symbol('x'), column: null }; }
  });
  assert.equal(formatFrames([frame]), '    at native // original: <unknown>:Symbol(x):?');
});
