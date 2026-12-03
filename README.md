# Faultline

> **Install note (2026-12-03):** the unscoped name on the public registry belongs to a different project. This repository is not published there. Source version is 0.1.0. Use the GitHub install command below until the scoped package `@zkzwilliamzhou/faultline` is released.

A portable, source-map-aware error envelope for JavaScript realms. Capture an error anywhere —
page, worker, iframe or Node thread — move it as plain JSON-safe data, restore a faithful `Error`,
and group equivalent failures deterministically.

- Zero runtime dependencies, ESM only, Node >= 20; the core also runs in browsers and workers.
- Bounded parsing and hostile-input tolerance: envelopes are treated as untrusted data.
- Versioned envelope (`v: 1`), cause chains, safe custom properties, source maps at the boundary.
- Stable FNV-1a fingerprints with path normalization; groups sorted by count, then fingerprint.

## Install

```sh
npm installNone github:zkzWilliamzhou/faultline
```

Import the ESM entry point:

```js
import * as faultline from 'faultline';
console.log(Object.keys(faultline).sort().join(','));
```

`require('faultline')` is not a supported contract. On Node 20, ESM packages cannot be loaded with
`require()` and it throws `ERR_REQUIRE_ESM`. Newer Node releases (v22.12+ / v26 as observed here)
can synchronously `require()` ESM, so it may appear to work; the package still ships only an ESM
entry point (`"type": "module"`, no `require` export condition). Requiring `src/cli.js` directly
also runs the CLI, so import the package root instead.

## Quick start

```js
import { capture, restore, fingerprint } from 'faultline';

const error = new TypeError('bad payload');
error.code = 'E_BAD_PAYLOAD';
error.stack = 'TypeError: bad payload\n    at parse (/app/src/parse.js:12:7)';

const envelope = capture(error, { now: 0, realm: 'node', cwd: '/app' });
console.log(envelope.kind);         // 'error'
console.log(envelope.name);         // 'TypeError'
console.log(envelope.message);      // 'bad payload'
console.log(envelope.props.code);   // 'E_BAD_PAYLOAD'
console.log(fingerprint(envelope)); // 16 lowercase hex characters

const again = restore(envelope);
console.log(again instanceof Error); // true
console.log(again.message);          // 'bad payload'
console.log(again.code);             // 'E_BAD_PAYLOAD'
```

`capture()` accepts a real `Error`, an error-like object (`{ name, message, stack }`) from another
realm, or a primitive. Options: `now`, `realm`, `cwd`, `sourceMap`, `includeLocation`, `maxProps`
(<= 64), `maxDepth` (<= 32). Restored errors keep `name`, `message`, `stack`, `cause` and safe custom
props; keys named `__proto__`, `constructor`, `prototype`, `name`, `message`, `stack` and `cause`
are never copied from `props`.

## Crossing a realm with a port

```js
import { capture, restore, MARK, attachReceiver, send } from 'faultline';

const port = {
  listeners: new Set(),
  addEventListener(type, listener) {
    if (type === 'message') this.listeners.add(listener);
  },
  removeEventListener(type, listener) {
    this.listeners.delete(listener);
  },
  start() {},
  deliver(event) {
    for (const listener of [...this.listeners]) listener(event);
  },
  postMessage(payload) {
    this.deliver({ data: payload });
  }
};

const received = [];
const stop = attachReceiver(port, (envelope) => received.push(restore(envelope)));

const original = {
  name: 'WorkerError',
  message: 'worker failed',
  stack: 'WorkerError: worker failed\n    at run (worker.js:3:1)'
};
send(capture(original, { now: 0, realm: 'worker' }), port);

// An ordinary application message is never mistaken for an envelope.
port.postMessage({ hello: 'unrelated application message' });

console.log(received.length);            // 1
console.log(received[0].name);           // 'WorkerError'
console.log(received[0] instanceof Error); // true
stop();
```

`attachReceiver()` works with `addEventListener`/`start()` ports (workers, iframes,
`MessageChannel`) and with Node-style `on`/`off`/`removeListener` emitters. It calls the handler
only for messages carrying `MARK` (`'__faultline_envelope_v1'`) that also pass validation; every
other message is left for other listeners. `send()` returns `true` only when the envelope is valid
and posting succeeds, and forwards an optional `{ id, transfer }`. `wrapPort(port, handler)` bundles
`send` and unsubscribe as `{ send, close }`.

## Source maps at the boundary

```js
import { capture, parseSourceMap } from 'faultline';

const map = {
  version: 3,
  sources: ['src/original.ts'],
  names: [],
  // generated 1:0 -> original 1:0 in src/original.ts
  mappings: 'AAAA'
};
const error = new Error('mapped failure');
error.stack = 'Error: mapped failure\n    at bundle.js:1:1';

// sourceMap accepts a raw v3 object, its JSON text, or an inline data: URL —
// not the already-parsed result of parseSourceMap().
const envelope = capture(error, { now: 0, sourceMap: JSON.stringify(map) });
console.log(envelope.frames[0].file);     // 'src/original.ts'
console.log(envelope.frames[0].line);     // 1
console.log(envelope.frames[0].original); // { source: 'src/original.ts', line: 1, column: 0 }

// parseSourceMap() is available when you need to inspect a map yourself.
console.log(parseSourceMap(map).version); // 3
```

`applySourceMap(frames, mapOrUrl, cwd)` is also exported and never mutates its input frames. If a
map is malformed, `capture()` keeps the untranslated frames instead of throwing.

## Group equivalent failures

```js
import { capture, group, fingerprint } from 'faultline';

function make(message, stack) {
  const error = new Error(message);
  error.stack = stack;
  return capture(error, { now: 0 });
}
const first = make('database unavailable', 'Error: database unavailable\n    at connect (/app/db.js:10:3)');
const second = make('database unavailable', 'Error: database unavailable\n    at connect (/app/db.js:10:3)');
const other = make('bad input', 'Error: bad input\n    at parse (/app/parse.js:2:1)');

const groups = group([first, { envelope: second }, other]);
console.log(groups.length);                              // 2
console.log(groups[0].count);                            // 2
console.log(groups[0].fingerprint === fingerprint(first)); // true
```

`fingerprint()` hashes kind, name, message and normalized frames. Pass `{ cwd }` to strip a checkout
prefix, or `{ includeLocation: true }` to include line/column. `group()` accepts envelopes or
`{ envelope }` wrappers, skips invalid entries, and sorts by count descending then fingerprint
ascending. FNV-1a is **not** a cryptographic hash: use it for deduplication, never for integrity or
authentication.

## Validate before trusting

```js
import { validateEnvelope, isEnvelope } from 'faultline';

const envelope = {
  v: 1,
  kind: 'error',
  name: 'Error',
  message: 'boom',
  frames: [],
  props: {},
  cause: null,
  realm: 'node',
  at: new Date(0).toISOString()
};
console.log(validateEnvelope(envelope));              // []
console.log(isEnvelope(envelope));                    // true
console.log(validateEnvelope({ ...envelope, v: 2 })); // [ 'v must be 1' ]
```

`restore()` validates first and degrades invalid input to a plain `Error`. `validateEnvelope()`
returns an array of strings rather than throwing, including on cyclic or hostile objects.

## CLI

The CLI reads JSON/JSONL from a file and writes deterministic output. Errors set exit code 1;
`--help`, `-h` and no command print usage with exit code 0.

```sh
faultline verify envelope.json     # {"ok":true} or {"ok":false,"errors":[...]}
faultline inspect envelope.json    # human-readable summary, including frames and cause
faultline group events.jsonl       # [{"fingerprint":"...","count":2,"first":"...","sample":{...}}]
faultline --help
```

`group` accepts one envelope per line and also unwraps `{ "envelope": ... }` records. Blank lines
are skipped; a malformed JSON line aborts with a non-zero exit code. Invalid envelopes are skipped
by `group` and reported by `verify`/`inspect`. Usage is printed to stdout and error messages to
stderr on failure.

## Security notes

Faultline is **not a security boundary**. Envelopes are untrusted data; the marker is an ordinary
truthy property that any sender can forge, and a caller-supplied receiver handler runs with the
host's privileges. There is no `eval`, no `Function` constructor and no network access. Parsing is
bounded for captured values (64 frames, 16 props, 512-character strings, depth 8) and for source
maps (1M characters, 10k lines, 100k segments, 64 characters per VLQ segment), and hostile getters,
cycles and prototype-polluting keys are handled without throwing or mutating prototypes.
See [SECURITY.md](SECURITY.md) for the full threat model and residual risks. Do not paste untrusted
envelope strings into a terminal where control sequences matter.

## Why this combination / related work

Faultline does **not** claim to have invented error serialization, source-map decoding, or stack
fingerprinting. Direct alternatives exist for each individual feature:

- [`serialize-error`](https://www.npmjs.com/package/serialize-error) — plain-object error
  serialization/deserialization with cause and custom properties.
- [`@simpill/errors.utils`](https://www.npmjs.com/package/@simpill/errors.utils) — typed errors plus
  `serializeError`/`deserializeError` with a JSON-safe envelope.
- [`@molecule/api-stack-fingerprint`](https://www.npmjs.com/package/@molecule/api-stack-fingerprint)
  — fingerprinting and grouping of parsed stack frames.
- [`source-map`](https://www.npmjs.com/package/source-map) /
  [`stacktrace-gps`](https://www.npmjs.com/package/stacktrace-gps) — source-map decoding and frame
  enhancement.

What Faultline claims is the **combination**: a zero-runtime-dependency, versioned, JSON-safe
envelope that is safe to parse as untrusted input, applies source maps at the realm boundary, and
produces deterministic groups — in one small library with a marker-based transport adapter that
does not swallow application messages. See [docs/RESEARCH.md](docs/RESEARCH.md) for the sourced
comparison and the platform gap (WHATWG structured cloning of `name`, `stack` and `cause` remains
engine-dependent).

## Development

```sh
npm test    # node --test test/
npm run bench
```

ESM only. No build step and no runtime dependencies; [`PLAN.md`](PLAN.md) defines the contract,
[`GLOSSARY.md`](GLOSSARY.md) the vocabulary, and [`PERFORMANCE.md`](PERFORMANCE.md) the benchmark
results. Licensed under MIT.
