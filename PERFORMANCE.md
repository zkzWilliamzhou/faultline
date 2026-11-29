# Faultline — Performance

## Command run

```
cd projects/faultline && node bench.mjs
```

Node `v26.12.0`, ESM, zero runtime dependencies. The benchmark builds a pool of 256 real `Error` objects with real stacks, pre-captures their envelopes outside the timed region, then runs 10,000 operations per measured path. No source files were modified for this task.

## Measured output (observed)

```
faultline bench — node v26.12.0 — 10000 operations per path
capture(stack)         iterations= 10000 total=332.00ms mean/ms=0.033200 ops/sec=30120
fingerprint(env)       iterations= 10000 total=284.82ms mean/ms=0.028482 ops/sec=35110
restore(env)           iterations= 10000 total=27.94ms mean/ms=0.002794 ops/sec=357870
capture+restore+fp     iterations= 10000 total=532.41ms mean/ms=0.053241 ops/sec=18782
```

Total wall time for the benchmark was about 1.2 s. Timings vary a few percent between runs (an earlier run measured 339.24 ms for capture and 284.04 ms for fingerprint); the ordering of the paths is stable.

## Hot path

`fingerprint()` is the dominant cost: 28.5 µs/op, or 86% of `capture()`'s 33.2 µs. It is implemented in `src/envelope.js:138-154`, with the hashing loop at `src/envelope.js:129-135` (`fnv1a64`). Two things make it expensive:

1. `src/envelope.js:145-151` builds the canonical string with repeated `data += ...` concatenation over every frame (up to `MAX_FRAMES = 64` in `src/frame.js:1`).
2. `src/envelope.js:131-134` performs one BigInt xor plus one BigInt multiply per UTF-16 code unit. A stack with ~10 frames is several hundred characters, so each fingerprint does hundreds of BigInt operations.

`capture()` always pays this cost at `src/envelope.js:219-221` even when the caller will fingerprint again, and `group()` recomputes it at `src/envelope.js:316` despite `envelope.fingerprint` already being populated by `capture()`. `restore()` is comparatively cheap (2.8 µs/op) because it only validates and reformats frames.

## Optimization (recommended, not applied)

- Replace the BigInt FNV-1a loop in `src/envelope.js:129-135` with two 32-bit lanes using `Math.imul`, recombined into the same 64-bit hex digest. FNV-1a is associative over 32-bit halves, so bit-identical output is achievable with ordinary integers.
- Build the canonical input as an array of pieces joined once instead of repeated `+=` at `src/envelope.js:145-151`.
- Let `group()` at `src/envelope.js:310-325` reuse `envelope.fingerprint` when present (and when `options` are the defaults), instead of calling `fingerprint()` again at line 316.

## Tradeoff

A 32-bit-lane rewrite must be verified against the BigInt reference over the full UTF-16 input range — the current code hashes `charCodeAt()` values, including lone surrogates — because any digest change invalidates previously stored fingerprints and grouped reports, requiring a version bump and migration of stored data. Array/join reduces rope concat but adds a short-lived array allocation per call. Reusing `envelope.fingerprint` is only sound for envelopes produced by `capture()`; envelopes are explicitly treated as untrusted data (`PLAN.md:19`), so a caller-supplied envelope could carry a stale or forged fingerprint. Any cache path must therefore be restricted to envelopes this process created, or must revalidate the cached digest against the current fields.
