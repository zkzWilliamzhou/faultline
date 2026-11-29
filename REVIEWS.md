# Faultline — Independent Review Log

Eight sequential review rounds performed 2026-11-29 by the independent review agent.
Baseline before round 1: `npm test` → **54 tests, 54 pass, 0 fail** on Node `v26.12.0`.
Every command below was actually executed; every observation is copied from observed output.
Edits are confined to `src/`, `test/`, `README.md` and this file. No other project and no
`PORTFOLIO.md` was touched.

## Round 1 — Functional defects vs `PLAN.md`

**Focus.** Acceptance criteria and semantics for capture / restore / fingerprint / group / transport
/ CLI: cross-realm round trip with `cause`, bounded props, source-map application, path-normalized
fingerprints, deterministic group ordering, and validation of untrusted envelopes before restore.
Compared `PLAN.md:9-15,36-45` and `docs/superpowers/specs/2026-11-29-faultline-design.md:35-42`
against the implementation.

**Exact commands run.**
```
# Created a temporary probe harness `.review-probe.mjs` in the project (removed at end of review).
node .review-probe.mjs 2>&1
node .review-probe.mjs 2>&1 && echo "=== npm test ===" && npm test 2>&1
npm test 2>&1 | tail -20
```
(All commands were run with working directory
`/Users/zkz/Library/CloudStorage/OneDrive-Personal/termiai2026/November-end/1/projects/faultline`.)

**Actually observed (first probe, before fixes).**
```
R1.1 true ForeignError oops ForeignError: oops
    at f (http://x/app.js:5:1)
R1.1 cause of captured errorlike: { v: 1, kind: 'errorlike', name: 'Y', message: 'y', ... }
R1.2 {
  name: 'evil',
  message: 'evil',
  stack: 'evil',
  cause: { evil: true },
  code: 'OK'
}
R1.3 validate: [] restored cause: Error: undefined
R1.4 validate: []
R1.4 restore THREW: evil toString
R1.5 groups: [{"fingerprint":"947661937f5499d4","count":2,"first":"t1",...},
               {"fingerprint":"948063937f5cf1bf","count":2,"first":"t2",...}]
R1.5 fingerprint stable: true cwd-independent: true
R1.6 isEnvelope: true
```
Baseline suite before changes: `ℹ tests 54 / ℹ pass 54 / ℹ fail 0`.

**Real defects found (3).**
1. **FL-01 (PM-reported):** `restore()` copied attacker-controlled `props` onto the reconstructed
   `Error` after setting `name`, `message`, `stack` and `cause`. `RESERVED_KEYS` was filtered only in
   `capture()` (`src/envelope.js:185`), so the probe envelope produced `name === 'evil'`,
   `message === 'evil'`, `stack === 'evil'` and `cause === { evil: true }`. This breaks
   `PLAN.md:11` ("restore a faithful error") for untrusted envelopes and is the defect independently
   reported by the security agent as unmitigated in `SECURITY.md:30`.
2. **`cause: undefined`:** `validateEnvelope()` explicitly allows `cause === undefined`
   (`src/envelope.js:258`), but `restore()` checked only `!== null`. A *valid* envelope therefore
   restored with a spurious cause: `Error: undefined` whose stack pointed into `restore()`.
3. **Throwing coercion in `frame.original`:** `validateEnvelope()` does not validate
   `frames[i].original` and `formatFrames()` interpolated it with template literals. A valid
   envelope whose `original.source`/`line`/`column` throws on coercion made `restore()` throw
   `evil toString` (matches `SECURITY.md:31`, FL-02).

**Fixes applied.**
- `src/envelope.js` — in `restore()`: (a) guard the cause branch with both `!== null` and
  `!== undefined`; (b) skip `RESERVED_KEYS` as well as `BLOCKED_KEYS` in the props assignment loop,
  so `name`, `message`, `stack` and `cause` can never be overwritten by envelope data.
- `src/frame.js` — added local `safeGet()`/`safeText()` helpers and used them for every field read
  in `formatFrames()` (`async`, `fn`, `file`, `line`, `column`, `original` and its `source`, `line`,
  `column`), so hostile getters and throwing/Symbol coercions degrade to `?`/`<unknown>` instead of
  escaping. Legitimate output is unchanged (verified by the pre-existing `formatFrames` tests).
- `test/envelope.test.js` — added three regression tests: hostile props cannot overwrite the four
  reserved fields (and blocked keys still cannot pollute prototypes); `cause: undefined` gives no
  cause; a hostile `original` annotation cannot make `restore()` throw.
- `test/frame.test.js` — added a regression test for throwing getters and Symbol coercion in
  `formatFrames()`.

**Result of re-running `npm test`.**
```
✔ restore() does not let hostile props overwrite name, message, stack or cause
✔ restore() treats an undefined cause as no cause
✔ restore() never throws on an original frame with hostile coercions
✔ formatFrames survives throwing getters and hostile original annotations
ℹ tests 58
ℹ suites 0
ℹ pass 58
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2282.550833
```
Note: the first post-fix run had 57/58 because my new assertion expected `<unknown>` where the
code correctly falls back to `?`; I corrected the assertion (not the source) and re-ran. The probe
after the fixes printed `R1.2 { name: 'Error', message: 'boom', stack: 'Error: boom\n',
cause: undefined, code: 'OK' }`, `R1.3 ... restored cause: undefined`, and `R1.4 restore: ok`.

## Round 2 — Edge cases: hostile getters, cycles, huge stacks, malformed maps, odd stacks, empties

**Focus.** Total-function behavior under adversarial and degenerate input: throwing getters on public
API arguments, cyclic props/envelopes, very large stacks, malformed source-map variants, non-V8
stack forms, and empty inputs. Cross-checked `SECURITY.md:30-37` (FL-06) and `PLAN.md:24`.

**Exact commands run.**
```
# Rewrote the temporary `.review-probe.mjs` harness for the round-2 cases.
node .review-probe.mjs 2>&1
node .review-probe.mjs 2>&1 | head -8 && echo "=== npm test ===" && npm test 2>&1 | tail -18
```
(Working directory as in round 1.)

**Actually observed (before fix).**
```
R2.1 fingerprint THREW: no frames
R2.1 group THREW: no envelope
R2.1 isEnvelope(validate) => [ 'envelope could not be inspected' ]
R2.2 "Error: x\n    at foo@http://host:3000/a.js:1:2" => [{"type":"call","fn":null,"file":"foo@http://host:3000/a.js","line":1,"column":2,"async":false}]
R2.2 "Error: x\n    at foo (/a.js:999999999999999999999999:2)" => [{"type":"call","fn":"foo","file":"/a.js","line":1e+24,"column":2,"async":false}]
R2.2 "Error: x\n    at foo (/a.js:NaN:2)" => [{"type":"call","fn":"foo","file":"/a.js:NaN:2","line":null,"column":null,"async":false}]
R2.2 "Error: x\n   at nested (eval at <anonymous> (/a.js:1:1), <anonymous>:2:3)" => [{"type":"eval","fn":"nested","file":"<anonymous>","line":2,"column":3,"async":false}]
R2.3 huge stack frames: 64 last: f63
R2.4 parsed {"version":3,"mappings":"AAAA...100k chars..."} lines= 1 pos= null
R2.4 rejected {"version":"3","mappings":""} Faultline: unsupported source map version 3; expected 3
R2.4 bad data url: Faultline: source map JSON is invalid
R2.5 {"parseEmpty":[],"fmtEmpty":"","emptyGroup":[],"capEmptyObj":"primitive","capNull":"primitive","restoredInvalid":"Error","validateEmpty":["v must be 1", ... 6 more]}
R2.6 cyclic props validate: [] restore safe: boom
```
After the fix: `R2.1 fingerprint => 9be30a196b51e8bb`, `R2.1 group => []`.

**Real defect found (1).** `fingerprint()` and `group()` read `envelope.kind/name/message/frames`,
`options.cwd/includeLocation`, frame fields and `entry.envelope` with plain property access. A
hostile object (explicitly in scope: `PLAN.md:19`, `SECURITY.md:13`) made both public APIs throw,
unlike `capture()`, `validateEnvelope()` and `formatFrames()`. This is `SECURITY.md:35`, FL-06.

**Not treated as defects (observed, recorded honestly):** Firefox-style `foo@url:line:col` stacks are
not recognized as frames (the parser contract in `frame.test.js` and the design spec cover V8 forms
only; adding a new format would change fingerprints and is a feature, not a regression). A
100k-character `mappings` string is accepted and parsed without a cap — a genuine bounded-parsing
gap against `PLAN.md:24`, but it is tracked as FL-03 in `SECURITY.md` and is handled as a security
finding in round 5, not silently claimed here as a fixed functional defect.

**Fix applied.**
- `src/envelope.js` — `fingerprint()` now reads every envelope/option/frame field through `safeGet()`;
  frames are traversed by clamped integer index (so a hostile array `get`/`ownKeys` cannot throw), and
  `includeLocation` values are coerced through `safeString()`. `group()` reads `entry.envelope` and
  `envelope.at` through `safeGet()`. Behavior for ordinary envelopes is unchanged.
- `test/envelope.test.js` — added `fingerprint() and group() tolerate hostile getters on untrusted
  objects`, covering throwing `frames`, `envelope` and `name` getters.

**Result of re-running `npm test`.**
```
ℹ tests 59
ℹ suites 0
ℹ pass 59
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2277.998958

## Round 3 — Compatibility: ESM shape, CJS, Node APIs, Node 20 syntax, exports/bin

**Focus.** Named-export shape via both relative path and package self-reference; CommonJS
interop; absence of unguarded Node-only APIs in the browser-facing core; syntax compatibility with
the declared `engines.node >= 20`; correctness of `package.json` `exports` and `bin`.

**Exact commands run.**
```
# Wrote `.review-probe.mjs` (ESM) and `.review-probe.cjs` (CJS) temporary harnesses.
node .review-probe.mjs 2>&1
printf '...' > .review-probe.cjs && node .review-probe.cjs 2>&1 && node --input-type=commonjs -e "..." 2>&1
grep -RInE "node:|require\(|Buffer|process\.|globalThis|__dirname|EventEmitter|fetch\(|eval\(|new Function" src/ || true
for f in src/*.js; do node --check "$f" && echo "syntax OK: $f"; done
grep -RInE "with \{|using |import .* with |/v;|\.groupBy\(|\.toSorted\(|\.toReversed\(|Promise\.withResolvers|RegExp\.escape" src/ || echo "none found"
head -1 src/cli.js && ls -l src/cli.js
```

**Actually observed.**
```
node v26.12.0
R3.1 relative exports: MARK,applySourceMap,attachReceiver,capture,decodeVLQ,fingerprint,formatFrames,group,isEnvelope,normalizePath,originalPosition,parseSourceMap,parseStack,restore,send,validateEnvelope,wrapPort
R3.1 self-reference exports: <same 17 names> same module: true
R3.3 {"type":"module","engines":{"node":">=20"},"exports":{".":{"types":"./src/index.js","default":"./src/index.js"},"./package.json":"./package.json"},"bin":{"faultline":"./src/cli.js"}}
R3.4 without Buffer/process: X browser 1 unknown
```
API scan: the only Node-specific references outside `src/cli.js` are **guarded feature probes** —
`typeof process !== 'undefined' && process.versions?.node` (`src/envelope.js:105`) and
`typeof Buffer !== 'undefined' && typeof Buffer.from === 'function'` with an `atob`/`TextDecoder`
fallback (`src/sourcemap.js:4-16`). `src/frame.js:51` merely matches the *string* `node:` in stack
text. Deleting `globalThis.Buffer` and `globalThis.process` still let capture/restore/source-map
parsing work (`R3.4`), so the core is browser-compatible. `src/cli.js` legitimately uses
`node:fs` + `process`, has the `#!/usr/bin/env node` shebang, and is mode `-rwxr-xr-x`.

**CJS `require()` — documented, not "fixed":** an initial in-ESM probe was invalid (`require is not
defined`), so I re-ran from real CommonJS. Observed on this machine:
```
R3.2 ./src/index.js => OK: MARK,applySourceMap,...,wrapPort
R3.2 faultline => OK: MARK,applySourceMap,...,wrapPort
R3.2 ./src/cli.js => OK:            (prints the CLI usage as a side effect of top-level main())
R3.2 envelope => OK
```
This is **not** the expected Node 20 behavior: this environment runs Node `v26.12.0`, which
supports synchronous `require(esm)`. The package itself remains ESM-only (`"type": "module"`, no
`require` condition in `exports`); under Node 20, `require()` is expected to throw
`ERR_REQUIRE_ESM`. The Node 20 branch could not be executed here (no Node 20 binary installed) and
is reported as unverified rather than claimed as observed. The CLI side effect on require is
inherent to a shebang bin entry point and is documented for users rather than changed.

**Node 20 syntax:** `node --check` passed for all six `src/*.js` files; the scan for post-20
syntax features found "none found". Actual execution under Node 20 was not possible here.

**Real defect found:** **no new defect.** ESM import shape, self-reference, guarded Node APIs,
exports map and bin all match the contract. (`"types": "./src/index.js"` points at JS rather than a
`.d.ts`; there are no type declarations in the package, so this is a packaging detail, not a
runtime defect — noted for the README rather than "fixed".)

**Fix applied:** none (no source change in this round).

**Result of re-running `npm test`** (`npm test 2>&1 | tail -10`):
```
ℹ tests 59
ℹ suites 0
ℹ pass 59
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2318.347541
```
No source files changed in this round.

## Round 4 — Usability: API names, error messages, CLI exit codes, README

**Focus.** Whether the public API is discoverable and self-describing, whether failures produce
actionable messages and correct exit codes, and creation of the missing `README.md` (it was absent:
`test -f README.md` → `README MISSING`).

**Exact commands run.**
```
test -f README.md && echo "README EXISTS" || echo "README MISSING"
for args in "--help" "nope" "group" "inspect" "verify"; do
  echo "--- faultline $args ---"; node src/cli.js $args >/tmp/fl.out 2>/tmp/fl.err
  echo "exit=$?"; echo "stdout: $(head -1 /tmp/fl.out)"; echo "stderr: $(cat /tmp/fl.err)"
done
# Wrote README.md, then the temporary verification harness `.review-readme.mjs`:
node .review-readme.mjs 2>&1
npm test 2>&1 | tail -10
```

**Actually observed (CLI).**
```
--- faultline --help ---   exit=0  stdout: faultline — portable error envelopes   stderr: (empty)
--- faultline nope ---     exit=1  stdout: faultline — portable error envelopes   stderr: faultline: unknown command: nope
--- faultline group ---    exit=1  stdout: faultline — portable error envelopes   stderr: faultline: group requires a file path
--- faultline inspect ---  exit=1  stdout: ...   stderr: faultline: inspect requires a file path
--- faultline verify ---   exit=1  stdout: ...   stderr: faultline: verify requires a file path
```
Error messages are consistently prefixed `faultline: ` and name the failing command/path;
`parseSourceMap` errors are prefixed `Faultline: `. Usage goes to stdout while diagnostics go to
stderr — consistent with the existing CLI tests, so documented rather than changed.

**Actually observed (README verification).**
```
found 6 javascript code blocks
block 1: PASS exit=0   stdout: MARK,applySourceMap,attachReceiver,capture,decodeVLQ,fingerprint,...
block 2: PASS exit=0   stdout: error | TypeError | bad payload | E_BAD_PAYLOAD | 8c43393741643f39 | true | bad payload | E_BAD_PAYLOAD
block 3: PASS exit=0   stdout: 1 | WorkerError | true
block 4: PASS exit=0   stdout: src/original.ts | 1 | { source: 'src/original.ts', line: 1, column: 0 } | 3
block 5: PASS exit=0   stdout: 2 | 2 | true
block 6: PASS exit=0   stdout: [] | true | [ 'v must be 1' ]
failures=0
```

**Real defect found:** **no new defect.** API names map directly to the `PLAN.md` verbs; CLI exit
codes and messages are deterministic; all README blocks executed successfully on first run.

**Fix applied.** Created `README.md` (it did not exist) documenting install, ESM/CJS behavior,
quick start, port transport, source maps, grouping, validation, CLI, security notes, API contract
and development commands. No `src/` change. The README explicitly records the sharp edge that
`capture({ sourceMap })` takes a raw map object/JSON/data URL, **not** the already-parsed result of
`parseSourceMap()` (passing the parsed result silently yields no mapping; the contract in
`sourcemap.test.js:101` confirms this is intentional). It also documents that source maps are
applied at capture time in this version; a restore-time `sourceMap` option is not exposed, which is
recorded as an interpretation/limitation rather than invented as a defect.

**Result of re-running `npm test`** (`npm test 2>&1 | tail -10`):
```
ℹ tests 59
ℹ suites 0
ℹ pass 59
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2311.975292

## Round 5 — Security: prototype pollution, dynamic execution, bounded parsing

**Focus.** Re-read `SECURITY.md` (already present) and verify its claims against the code:
`BLOCKED_KEYS` dropping on both capture and restore, absence of dynamic code execution / network
APIs in `src/`, and the hard constraint `PLAN.md:24` that *all* parsing be bounded. Specifically
tested FL-01 (fixed in round 1), FL-02 (fixed in round 1), FL-03 (unbounded source maps), FL-05/FL-08
(accepted by design).

**Exact commands run.**
```
node .review-probe.mjs 2>&1
grep -RInE "\beval\s*\(|new Function|Function\s*\(|fetch\s*\(|importScripts|require\s*\(|child_process|node:net|node:http|WebSocket" src/ || echo "no dynamic execution or network calls in src/"
npm test 2>&1 | tail -16
npm test 2>&1 | tail -14
```

**Actually observed (before fix).**
```
R5.1 capture props: {} restore safe: ok Object.prototype polluted: false
R5.2 accepted 2,000,000-char mappings; segments: 1 ms: 61.7
R5.2 accepted 200,000-char VLQ segment; values: 200000
R5.2 accepted 2MB data URL
no dynamic execution or network calls in src/
```
Prototype-polluting keys were dropped at capture and restore, and `Object.prototype` stayed clean.
But a 2 MB `mappings` string, a 200k-character VLQ segment and a 2 MB `data:` URL were all
accepted: **FL-03 was real** and contradicts `PLAN.md:24` ("All parsing must be bounded").
`eval`, `Function`, `fetch` and `require` exist as Node globals but the `src/` grep found no calls;
the Node-specific `Buffer`/`process` uses are guarded (round 3).

**Real defect found (1).** Unbounded source-map parsing in `src/sourcemap.js`: no cap on the raw
input/data-URL size, `mappings` length, line count, segment count, VLQ segment length, or
`sources`/`names` array length. A hostile `sourceMap` option or inline map could consume unbounded
CPU/memory; `capture()` would swallow a throw but could not defend against work already done.

**Fix applied.**
- `src/sourcemap.js` — added `MAX_MAP_CHARS = 1_000_000`, `MAX_MAP_URL_CHARS = 2_000_000`
  (base64 overhead), `MAX_MAP_LINES = 10_000`, `MAX_MAP_SEGMENTS = 100_000`,
  `MAX_VLQ_CHARS = 64`, `MAX_MAP_NAMES = 100_000`, with descriptive `TypeError`s. `parseSourceMap()`
  now enforces all of them on string/data-URL input, decoded text, mappings, segments and arrays.
- `test/sourcemap.test.js` — two regression tests: bounds on mappings length / segment count /
  segment length / line count / sources count / data-URL size, and `capture()` keeping untranslated
  frames when a map exceeds the bound.
- `README.md` — security note now states the source-map caps alongside the capture caps.

**Result of re-running `npm test`** (`npm test 2>&1 | tail -14`):
```
✔ ... (all transport tests)
ℹ tests 61
ℹ suites 0
ℹ pass 61
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2407.672875
```
After the fix the probe reported `R5.2 rejected: Faultline: source map mappings are too large`,
`R5.2 segment rejected: Faultline: source map segment is too long`, and
`R5.2 data URL rejected: Faultline: source map is too large`. An initial test assertion expected the
wrong message for a single 200k-character segment (it triggers "segment is too long" first); I
changed the test to use 100k short segments, not the source, and re-ran to green.

## Round 6 — Performance: benchmark and optimization decision

**Focus.** Re-read `PERFORMANCE.md` and run the shipped `bench.mjs`; check for regressions caused by
the security/hardening fixes; apply an optimization only if `npm test` stays green **and** behavior
is provably unchanged.

**Exact commands run.**
```
node bench.mjs 2>&1
node bench.mjs 2>&1 && echo "=== npm test ===" && npm test 2>&1 | tail -10
```

**Actually observed (two runs after the round-5 fixes).**
```
faultline bench — node v26.12.0 — 10000 operations per path
capture(stack)         iterations= 10000 total=328.55ms mean/ms=0.032855 ops/sec=30437
fingerprint(env)       iterations= 10000 total=225.62ms mean/ms=0.022562 ops/sec=44323
restore(env)           iterations= 10000 total=30.29ms mean/ms=0.003029 ops/sec=330099
capture+restore+fp     iterations= 10000 total=544.40ms mean/ms=0.054440 ops/sec=18369

faultline bench — node v26.12.0 — 10000 operations per path
capture(stack)         iterations= 10000 total=324.43ms mean/ms=0.032443 ops/sec=30824
fingerprint(env)       iterations= 10000 total=226.52ms mean/ms=0.022652 ops/sec=44147
restore(env)           iterations= 10000 total=30.42ms mean/ms=0.003042 ops/sec=328705
capture+restore+fp     iterations= 10000 total=540.65ms mean/ms=0.054065 ops/sec=18496
```
Compared with the recorded baseline in `PERFORMANCE.md:14-18` (capture 332.00 ms, fingerprint
284.82 ms, restore 27.94 ms, combined 532.41 ms): capture and the combined path are within noise,
`fingerprint()` is measurably faster (~226 ms), and `restore()` is ~2 ms slower in absolute terms
(30 ms vs 28 ms) because of the added safe reads. Ordering of paths is unchanged.

**Real defect found:** **no new defect.** No performance regression requiring a fix.

**Fix applied:** **no optimization applied.** The three optimizations recommended in
`PERFORMANCE.md:32-36` were considered and rejected on the "behavior unchanged" requirement:
- Rewriting BigInt FNV-1a into 32-bit lanes risks changing digests for lone surrogates and would
  invalidate stored fingerprints (`PERFORMANCE.md:38-40`).
- Caching `envelope.fingerprint` in `group()` is unsound because envelopes are untrusted input and
  the stored digest may be stale or forged (`PERFORMANCE.md:40`).
- Array/join concatenation would change only allocation behavior, not the measured hot spot
  (BigInt hashing), and is not worth a code change with the suite already green.

**Result of re-running `npm test`** (`npm test 2>&1 | tail -10`):
```
ℹ tests 61
ℹ suites 0
ℹ pass 61
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2237.318083

## Round 7 — Documentation truth and differentiation claims

**Focus.** Execute every JavaScript code block in `README.md` with `node --input-type=module`, and
verify the positioning against `docs/RESEARCH.md`: no novelty claim for individual features, only
the zero-dependency + untrusted-input-safe + versioned envelope + boundary source maps +
deterministic grouping combination, with links to the direct alternatives.

**Exact commands run.**
```
node .review-readme.mjs 2>&1
grep -InE "\b(first|novel|unique|only library|invent|pioneer|breakthrough|unprecedented|world.?s)\b" README.md || echo "no novelty claims found"
grep -InE "serialize-error|errors\.utils|api-stack-fingerprint|source-map|stacktrace-gps|docs/RESEARCH" README.md
npm test 2>&1 | tail -10
```
(`.review-readme.mjs` extracts each ` ```js ` block from `README.md` with a regex and runs it via
`spawnSync(process.execPath, ['--input-type=module'], { input: block, encoding: 'utf8', cwd })`.)

**Actually observed.**
```
found 6 javascript code blocks
block 1: PASS exit=0  stdout: MARK,applySourceMap,attachReceiver,capture,decodeVLQ,fingerprint,formatFrames,group,isEnvelope,normalizePath,originalPosition,parseSourceMap,parseStack,restore,send,validateEnvelope,wrapPort
block 2: PASS exit=0  stdout: error | TypeError | bad payload | E_BAD_PAYLOAD | 8c43393741643f39 | true | bad payload | E_BAD_PAYLOAD
block 3: PASS exit=0  stdout: 1 | WorkerError | true
block 4: PASS exit=0  stdout: src/original.ts | 1 | { source: 'src/original.ts', line: 1, column: 0 } | 3
block 5: PASS exit=0  stdout: 2 | 2 | true
block 6: PASS exit=0  stdout: [] | true | [ 'v must be 1' ]
failures=0
```
Novelty scan hits were only the variable name `first` and the phrase "validates first" — no claim
of novelty. The alternatives section links `serialize-error`, `@simpill/errors.utils`,
`@molecule/api-stack-fingerprint`, `source-map`, `stacktrace-gps` and `docs/RESEARCH.md`, and states
explicitly: "Faultline does **not** claim to have invented error serialization, source-map decoding,
or stack fingerprinting." The claim that follows is limited to the combination: zero runtime
dependency, versioned JSON-safe envelope safe to parse as untrusted input, source maps at the realm
boundary, deterministic grouping, plus the marker-based transport that leaves other messages alone.
This matches `docs/RESEARCH.md:31`.

**Real defect found:** **no new defect.** All six JS blocks pass and the positioning matches the
research conclusion.

**Fix applied:** none in this round (the README was already written in round 4 with the
differentiation section and linked alternatives; the source-map cap wording was updated in round 5
and re-verified here).

**Result of re-running `npm test`** (`npm test 2>&1 | tail -10`):
```
ℹ tests 61
ℹ suites 0
ℹ pass 61
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2753.598625

## Round 8 — Final regression

**Focus.** Full `npm test`, `npm pack --dry-run`, README smoke script, and an acceptance-criteria
probe to confirm behavior is unchanged by all fixes. Temporary review harnesses were deleted after
the run.

**Exact commands run.**
```
npm test 2>&1
npm pack --dry-run 2>&1
node .review-readme.mjs 2>&1
node .review-probe.mjs 2>&1
rm -f .review-probe.mjs .review-probe.cjs .review-readme.mjs
```

**Actually observed.**
```
ℹ tests 61
ℹ suites 0
ℹ pass 61
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2508.073875
```
`npm pack --dry-run` tarball contents: `LICENSE` (1.1 kB), `README.md` (10.2 kB),
`package.json` (801 B), `src/cli.js` (4.0 kB), `src/envelope.js` (11.3 kB), `src/frame.js`
(4.4 kB), `src/index.js` (335 B), `src/sourcemap.js` (6.2 kB), `src/transport.js` (2.2 kB);
9 files, package size 12.6 kB, unpacked 40.5 kB, shasum `1356cadf5556845a1a292293dd8dc35365fce7dd`.
No `node_modules`, no bundled dependencies, and `package.json` has no `dependencies` key — the
`PLAN.md:45` acceptance criterion holds.

README smoke: `found 6 javascript code blocks`, all `PASS exit=0`, `failures=0`, with the same
stdout as round 7 (including fingerprint `8c43393741643f39` for the quick-start example).

Acceptance probe:
```
A1 cross-realm-like round trip: true Error boom inner
A2 bounded props: 16
A3 fingerprint cwd-independent: false true
A4 group order: [[2,"59da436eb1537dff"],[1,"24390b0d83b35e8a"]]
A5 transport selective: true MARK: __faultline_envelope_v1
A6 valid envelope: true json-safe: true
A7 stable fingerprint value: 59da436eb1537dff
```
The `A3` "false" is **not** a defect: that ad-hoc probe compared the *same* frames with two
*different* `cwd` options (`/app` vs `/other`), which deliberately produces different normalized
paths. The contract case — equivalent files in different checkout prefixes with matching `cwd`
options — is asserted by the passing test `fingerprint() is stable across cwd prefixes and realms`.
`fingerprint(a) === fingerprint(b)` was `true`, group order was count-desc, and transport handled
exactly the marked message.

**Real defect found:** **no new defect.** All three final commands passed and the observed
behavior matches the pre-fix acceptance probes from round 1.

**Fix applied:** none (cleanup only: removed the three temporary `.review-*` harness files; they are
not part of the published tarball).

**Result of re-running `npm test`:** `npm test 2>&1` above → **61 tests, 61 pass, 0 fail**.

---

## Final report

**Real defects found and fixed (5):**
1. `restore()` copied `props` over `name`, `message`, `stack` and `cause` (FL-01, the PM-reported
   defect) — `src/envelope.js` now filters `RESERVED_KEYS` as well as `BLOCKED_KEYS`.
2. `cause: undefined` (accepted by validation) produced a spurious `Error: undefined` cause —
   `src/envelope.js` now treats `undefined` like `null`.
3. A valid envelope with a hostile `frame.original` could make `restore()` throw (FL-02) —
   `src/frame.js` `formatFrames()` now uses `safeGet`/`safeText` for every field.
4. `fingerprint()` and `group()` threw on hostile getters (FL-06) — `src/envelope.js` now uses
   `safeGet` throughout those public APIs.
5. Source-map parsing was unbounded (FL-03, `PLAN.md:24`) — `src/sourcemap.js` now caps input/data
   URL size, mappings length, lines, segments, VLQ segment length and sources/names counts.

**Tests and docs:** `README.md` was created (it was missing) and all six JavaScript blocks execute
successfully with `node --input-type=module`. Regression tests added: 7 (54 baseline → 61 final).

**Final counts:** `npm test` → 61 tests, 61 pass, 0 fail, 0 skipped, 0 todo.
`npm pack --dry-run` → 9 files, no runtime dependencies.

**Could not verify / explicitly noted:**
- Actual execution under Node 20 (only Node `v26.12.0` installed). The documented Node 20
  `require()` → `ERR_REQUIRE_ESM` expectation is therefore unverified here; on this Node 26 machine
  `require('faultline')` succeeds, which is recorded rather than denied.
- No TypeScript type declarations ship; `exports.types` points at `src/index.js`.
- Firefox-style `foo@url:line:col` stacks are not recognized as frames (contract covers V8 forms;
  documented as a limitation, not silently called a defect).
- `restore()` exposes no restore-time `sourceMap` option; source maps are applied at capture time.
- `SECURITY.md` residual risks FL-05 (forgeable marker), FL-07 (raw terminal output) and FL-08
  (non-cryptographic fingerprint) remain accepted by design, as does FL-04 (no size cap on wire
  envelopes / JSONL files, which is outside the capture/source-map parsing bounds).
```
```
```

```
