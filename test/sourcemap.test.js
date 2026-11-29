import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeVLQ, parseSourceMap, originalPosition, applySourceMap } from '../src/sourcemap.js';
import { capture } from '../src/envelope.js';

// Hand-verified VLQ values (base64 digit indexes: A=0, C=2, D=3, E=4, G=6, o=40).
// Positive n encodes as n<<1, negative -n as (n<<1)|1; continuation bit is 32.
// "oG": 40 has continuation -> low 5 bits 8, then 6 -> 8 + 6*32 = 200 -> +100.
const MAP = {
  version: 3,
  file: 'out.js',
  sources: ['in.js'],
  names: ['foo'],
  // line 1: AAAA -> [0,0,0,0]; CAAC -> [1,0,0,1]
  // line 2: AACC -> [0,0,1,1]
  mappings: 'AAAA,CAAC;AACC'
};

test('decodeVLQ decodes positive, negative and multi-digit values', () => {
  assert.deepEqual(decodeVLQ('AAAA'), [0, 0, 0, 0]);
  assert.deepEqual(decodeVLQ('CAAA'), [1, 0, 0, 0]);
  assert.deepEqual(decodeVLQ('D'), [-1]);
  assert.deepEqual(decodeVLQ('E'), [2]);
  assert.deepEqual(decodeVLQ('oG'), [100]);
  assert.deepEqual(decodeVLQ('oGAAA'), [100, 0, 0, 0]);
  assert.deepEqual(decodeVLQ(''), []);
});

test('decodeVLQ is total for non-strings and stops at invalid characters', () => {
  assert.deepEqual(decodeVLQ(null), []);
  assert.deepEqual(decodeVLQ(42), []);
  assert.deepEqual(decodeVLQ('#'), []);
  assert.deepEqual(decodeVLQ('A#C'), [0]);
});

test('parseSourceMap accepts objects, JSON text and base64 data URLs', () => {
  const fromObject = parseSourceMap(MAP);
  assert.equal(fromObject.version, 3);
  assert.deepEqual(fromObject.sources, ['in.js']);
  assert.deepEqual(fromObject.names, ['foo']);
  assert.equal(fromObject.sourcesContent, null);
  assert.deepEqual(fromObject.mappings, [[[0, 0, 0, 0], [1, 0, 0, 1]], [[0, 0, 1, 1]]]);

  const fromJson = parseSourceMap(JSON.stringify(MAP));
  assert.deepEqual(fromJson, fromObject);

  const base64 = Buffer.from(JSON.stringify(MAP), 'utf8').toString('base64');
  assert.deepEqual(parseSourceMap(`data:application/json;base64,${base64}`), fromObject);
  assert.deepEqual(parseSourceMap(`data:application/json;charset=utf-8;base64,${base64}`), fromObject);
});

test('parseSourceMap rejects unsupported versions and invalid input', () => {
  assert.throws(() => parseSourceMap({ version: 2, mappings: '' }), /unsupported source map version 2/);
  assert.throws(() => parseSourceMap({ mappings: '' }), /unsupported source map version undefined/);
  assert.throws(() => parseSourceMap('{not json'), /source map JSON is invalid/);
  assert.throws(() => parseSourceMap(null), /must be a JSON string, object, or data URL/);
  assert.throws(() => parseSourceMap(42), /must be a JSON string, object, or data URL/);
  assert.throws(() => parseSourceMap([]), /must be a JSON string, object, or data URL/);
});

test('parseSourceMap bounds mappings length, segment count, line count and data URL size', () => {
  assert.throws(() => parseSourceMap({ version: 3, mappings: 'A'.repeat(1_000_001) }), /mappings are too large/);
  assert.throws(() => parseSourceMap({ version: 3, mappings: 'C,'.repeat(100_001) }), /too many segments/);
  assert.throws(() => parseSourceMap({ version: 3, mappings: 'C'.repeat(65) }), /segment is too long/);
  assert.throws(() => parseSourceMap({ version: 3, mappings: ';'.repeat(10_001) }), /too many lines/);
  assert.throws(() => parseSourceMap({ version: 3, sources: new Array(100_001) }), /too many sources or names/);

  const hugeUrl = 'data:application/json;base64,' + Buffer.from(JSON.stringify({ version: 3, mappings: 'A'.repeat(1_100_000) })).toString('base64');
  assert.throws(() => parseSourceMap(hugeUrl), /source map is too large/);
  assert.equal(parseSourceMap({ version: 3, sources: ['a'], mappings: 'AAAA' }).mappings.length, 1);
});

test('capture() keeps untranslated frames when a source map exceeds the parse bound', () => {
  const error = new Error('bounded');
  error.stack = 'Error: bounded\n    at foo (out.js:1:1)';
  const env = capture(error, { now: 0, sourceMap: { version: 3, mappings: 'A'.repeat(1_000_001) } });
  assert.equal(env.frames[0].file, 'out.js');
  assert.equal(env.frames[0].original, undefined);
});

test('originalPosition maps 4-field segments with cumulative offsets', () => {
  const map = parseSourceMap(MAP);
  assert.deepEqual(originalPosition(map, 1, 0), { source: 'in.js', line: 1, column: 0, name: null });
  assert.deepEqual(originalPosition(map, 1, 1), { source: 'in.js', line: 1, column: 1, name: null });
  assert.deepEqual(originalPosition(map, 1, 99), { source: 'in.js', line: 1, column: 1, name: null });
  assert.deepEqual(originalPosition(map, 2, 0), { source: 'in.js', line: 2, column: 2, name: null });
});

test('originalPosition handles 5-field segments with a name index', () => {
  const map = parseSourceMap({ version: 3, sources: ['in.js'], names: ['foo'], mappings: 'AAAAA' });
  assert.deepEqual(decodeVLQ('AAAAA'), [0, 0, 0, 0, 0]);
  assert.deepEqual(originalPosition(map, 1, 0), { source: 'in.js', line: 1, column: 0, name: 'foo' });
});

test('originalPosition skips 1-field segments and unmapped lookups', () => {
  const gap = parseSourceMap({ version: 3, sources: ['in.js'], mappings: 'C' });
  assert.deepEqual(decodeVLQ('C'), [1]);
  assert.equal(originalPosition(gap, 1, 0), null);
  assert.equal(originalPosition(gap, 1, 1), null);

  const map = parseSourceMap(MAP);
  assert.equal(originalPosition(map, 0, 0), null);
  assert.equal(originalPosition(map, 1, -1), null);
  assert.equal(originalPosition(map, 3, 0), null);
  assert.equal(originalPosition(map, 1.5, 0), null);
  assert.equal(originalPosition(map, 1, 0.5), null);
  assert.equal(originalPosition(null, 1, 0), null);
  assert.equal(originalPosition({}, 1, 0), null);
  assert.equal(originalPosition({ mappings: [], sources: [] }, 1, 0), null);

  const outOfRange = parseSourceMap({ version: 3, sources: ['in.js'], mappings: 'AEAA' });
  assert.equal(originalPosition(outOfRange, 1, 0), null);
});

test('applySourceMap maps frames without mutating its inputs', () => {
  const frames = [
    { type: 'call', fn: 'foo', file: 'out.js', line: 1, column: 1, async: false },
    { type: 'call', fn: 'bar', file: 'out.js', line: 2, column: 0, async: false }
  ];
  const snapshot = structuredClone(frames);
  // mapOrUrl is a raw map object / JSON / data URL, not an already-parsed map.
  const mapped = applySourceMap(frames, MAP);

  assert.deepEqual(frames, snapshot);
  assert.notEqual(mapped[0], frames[0]);
  assert.deepEqual(mapped[0].original, { source: 'in.js', line: 1, column: 1 });
  assert.equal(mapped[0].file, 'in.js');
  assert.equal(mapped[0].line, 1);
  assert.equal(mapped[0].column, 1);
  assert.deepEqual(mapped[1].original, { source: 'in.js', line: 2, column: 2 });
  assert.equal(mapped[1].file, 'in.js');
  assert.equal(mapped[1].line, 2);
  assert.equal(mapped[1].column, 2);
});

test('applySourceMap preserves unmapped and invalid frames as clones', () => {
  const frames = [
    { file: 'out.js', line: 9, column: 0 },
    { file: 'out.js' },
    null,
    { file: 'out.js', line: '1', column: 0 }
  ];
  const out = applySourceMap(frames, MAP);

  assert.equal(out.length, 4);
  assert.deepEqual(out[0], frames[0]);
  assert.notEqual(out[0], frames[0]);
  assert.deepEqual(out[1], frames[1]);
  assert.notEqual(out[1], frames[1]);
  assert.deepEqual(out[2], {});
  assert.deepEqual(out[3], frames[3]);
  assert.deepEqual(applySourceMap('nope', MAP), []);
});

test('applySourceMap never throws on parseable but structurally broken maps', () => {
  const frames = [{ file: 'out.js', line: 1, column: 0 }];
  const brokenMaps = [
    { version: 3 },
    { version: 3, mappings: '###,;;;' },
    { version: 3, mappings: 42, sources: 'nope', names: null },
    { version: 3, mappings: 'C', sources: [] },
    { version: 3, mappings: 'AEAA', sources: ['in.js'] }
  ];
  for (const map of brokenMaps) {
    const out = applySourceMap(frames, map);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], frames[0]);
  }
});

test('capture() applies a source map at capture time and tolerates an invalid option', () => {
  const error = new Error('mapped');
  error.stack = 'Error: mapped\n    at foo (out.js:1:1)';
  const mapped = capture(error, { now: 0, sourceMap: MAP });
  assert.equal(mapped.frames[0].file, 'in.js');
  assert.equal(mapped.frames[0].line, 1);
  assert.equal(mapped.frames[0].column, 1);
  assert.deepEqual(mapped.frames[0].original, { source: 'in.js', line: 1, column: 1 });

  const unmapped = capture(error, { now: 0, sourceMap: 'not a map' });
  assert.equal(unmapped.frames[0].file, 'out.js');
  assert.equal(unmapped.frames[0].original, undefined);
});
