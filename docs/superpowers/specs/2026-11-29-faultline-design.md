# Faultline — Design

Date: 2026-11-29
Status: approved by the request's "immediately start and complete" instruction.

## Intent

When an error crosses a realm boundary (`postMessage`, a Worker, an iframe, a Node `worker_threads` port), it arrives as a plain object or, worse, as a string. The prototype is gone, the stack is a string that still points at generated code, and `cause` chains are gone. Debugging a production Web Worker therefore often means staring at `Error: something failed` with no frames. Faultline makes the crossing explicit and lossless.

## Goals

- Capture an error into a plain, bounded, JSON-safe Envelope in any realm.
- Move it through any Port without colliding with application messages.
- Restore a faithful `Error` in the receiving realm, including Cause Chain and mapped Frame positions.
- Produce a stable Fingerprint so identical faults group across bundles, releases and realms.

## Non-goals

- Not a reporting backend, not a Sentry replacement, not an SDK.
- Not a security boundary. An Envelope is untrusted data; parsing it must never execute code.
- No runtime dependencies, no build step, no TypeScript compiler requirement.

## Constraints

- Node >= 20 ESM; browser-compatible core (no Node-specific APIs in `src/` except CLI).
- Bounded work: frame count, prop count, string size, nesting depth, cause depth.
- Hostile input tolerance: throwing getters, cyclic props, hostile `Object.keys`, malformed source maps.

## Approaches considered

1. **Proxy-based remote error objects** (Comlink-style). Rejected: requires both sides to run Faultline code and couples error reporting to an RPC protocol; it also cannot survive being written to a log or a database.
2. **Stringify the stack and parse it later.** Rejected: this loses the Cause Chain and custom properties, and it cannot apply source maps with correct original positions in a portable way.
3. **Portable Envelope** (chosen). A versioned, validated, JSON-safe document is the unit of transfer. It works over `postMessage`, `BroadcastChannel`, a log file, a queue, or an HTTP body; no coordination beyond the marker is required. It costs one extra serialisation but buys transport independence and deterministic grouping.

## Design

- `parseStack` is a total function: any input yields an array, never throws.
- `decodeVLQ` + `parseSourceMap` implement the source map v3 spec with no dependency; invalid maps fail loudly at parse time, but `applySourceMap` is defensive and never loses the original frame.
- `capture` performs all unsafe reads behind try/catch. Cause Chain depth and property breadth are capped. Realm identity is caller-supplied or derived safely.
- `fingerprint` uses FNV-1a 64-bit over a canonical string built from normalised Frames; paths are normalised so the same source file in two checkouts yields the same Fingerprint.
- `restore` validates before reconstructing. Invalid Envelopes degrade to a plain `Error`, never an exception.
- `attachReceiver` uses a tagged marker and calls the handler only for valid Envelopes. It never intercepts or mutates application messages.

## What is left to the builder

- Exact field names and option names follow `PLAN.md`; they are API decisions, not design decisions.
- Benchmarks and the CLI output format are implementation details recorded in `PERFORMANCE.md` and the README.
