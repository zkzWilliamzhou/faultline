# Faultline — PLAN

## One-line description
A zero-dependency error envelope for JavaScript realms: capture an error anywhere (page, worker, iframe, Node thread), move it as plain data, and restore a faithful error with source-mapped frames, cause chains, and stable fingerprints.

## Why (from research)
Cross-realm errors lose their prototype, stack, and cause chain. WHATWG issue #5140 documents that structured cloning of errors is still unsettled. Existing libraries parse stacks (`error-stack-parser`, `stacktrace-js`) or report clone failures (`structured-clone-preflight`) but none define a complete portable envelope with deterministic grouping.

## Goals
- `capture(value, options)` → plain-object envelope (JSON-safe).
- `restore(envelope)` → `Error` with reconstructed stack, name, message, cause, and safe custom properties.
- Zero-dep source-map v3 decoding (including inline `data:` URLs) applied at capture time or restore time.
- Stable `fingerprint(envelope)` and `group(envelopes)` for dedup, tolerant of path/line noise.
- Generic `postMessage` transport adapter that never swallows application messages.
- CLI: `faultline group|inspect|verify` reading JSONL.

## Non-goals
- Not an error-reporting service, not a sink, not a framework integration.
- Not a security boundary: envelopes are untrusted input and are treated as data only.
- No dynamic `eval`, no `Function` constructor, no network access.

## Hard constraints
- ESM only, `"type": "module"`, Node >= 20, **zero runtime dependencies**.
- All parsing must be bounded: max frames, max props, max string length, max envelope depth.
- No prototype pollution: rejected keys (`__proto__`, `constructor`, `prototype`) are dropped.

## Workflow
1. Research agent verifies closest alternatives → `docs/RESEARCH.md`.
2. Dev agent implements `src/{frame,sourcemap,envelope,transport,cli,index}.js`.
3. Testing agent writes `test/*.test.js` against this contract.
4. Security agent writes `SECURITY.md` after reading implementation.
5. Performance agent writes `bench.mjs` + `PERFORMANCE.md`.
6. PM (me) runs the full suite, rejects/fixes, then does 8 review rounds in `REVIEWS.md`.
7. Only if behavior is proven unchanged, run `improve-codebase-architecture`.

## Acceptance criteria
- `node --test test/` passes with zero failures, zero dependencies installed.
- A cross-realm error-like object `{name, message, stack}` round-trips to a real `Error` with `.cause`.
- Cyclic and oversized custom props do not throw and are bounded.
- A source-map v3 fixture maps a generated frame back to its original file/line.
- `fingerprint()` is identical for equivalent errors created in different "realms" (path prefix normalized).
- `group()` returns deterministic groups sorted by count desc, then fingerprint asc.
- Transport adapter only handles messages carrying the Faultline marker; other messages pass through untouched.
- CLI produces deterministic JSON and non-zero exit on malformed input.
- `npm pack --dry-run` shows no runtime dependencies.
