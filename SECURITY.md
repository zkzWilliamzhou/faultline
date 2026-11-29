# Faultline — Security Review

## Scope

Reviewed for version 0.1.0 (`package.json`): `src/index.js`, `src/frame.js`, `src/sourcemap.js`, `src/envelope.js`, `src/transport.js`, `src/cli.js`, and `PLAN.md`. ESM only, Node >= 20, zero runtime dependencies. Not reviewed: tests, README, `docs/RESEARCH.md`.

The library captures an error-like value into a JSON-safe envelope, restores it to an `Error`, fingerprints/groups envelopes, decodes source-map v3 (including inline `data:` URLs), transports envelopes over `postMessage`-style ports, and exposes `faultline group|inspect|verify` CLI commands that read JSONL/JSON from a caller-supplied path.

## Threat model

**Trusted:** the value passed to `capture()`, the caller's `options` object (including `sourceMap`, `cwd`, `realm`, `now`, limits), and the `handler` passed to `attachReceiver()`. These are supplied by the embedding application.

**Untrusted:** envelopes arriving from another realm over a port, envelopes in JSON/JSONL files passed to the CLI, source maps (`parseSourceMap` accepts arbitrary strings/objects/data URLs), and every nested `props`, `frames`, `cause`, and `original` object inside such data.

**Attacker goals considered:** make parsing throw unexpectedly via throwing getters or proxies; pollute `Object.prototype`; exhaust memory/CPU with oversized or cyclic structures; overwrite security-relevant fields on a restored error; forge grouping output; leak filesystem paths or envelope content through diagnostics.

**What this library does NOT protect against:**

- It is explicitly **not a security boundary** (`PLAN.md:19`); envelopes are data only. There is no `eval`, `Function` constructor, or network access (`PLAN.md:20`).
- `fingerprint()` is FNV-1a (`envelope.js:12-14,129-135`), a non-cryptographic hash; collisions are possible and it is suitable only for deduplication, never for integrity or authentication.
- The transport marker `__faultline_envelope_v1` (`transport.js:3`) is an ordinary truthy property with no signature; any sender on the channel can forge a well-formed envelope.
- A caller-supplied `handler` (`transport.js:28`) runs with the host's privileges. The library wraps it in `try/catch` but does not sandbox it.
- Capture-time limits (`MAX_STRING`, `MAX_PROPS`, `MAX_DEPTH`, `MAX_ENTRIES`, `MAX_FRAMES`) do **not** constrain envelopes arriving from the wire or CLI; structurally valid but very large inputs are not rejected.
- It does not sanitize envelope strings for terminal output; `inspect` writes `message` and `props` verbatim to stdout.

## Findings

| ID | Severity | Location | Risk | Mitigation status |
|---|---|---|---|---|
| FL-01 | Medium | `src/envelope.js:277-307` (assignment loop at 297-306; compare `RESERVED_KEYS` filter at 9,185) | `restore()` copies `props` onto the `Error` *after* setting `name`, `message`, `stack`, and `cause` (288-295). Only `__proto__`, `constructor`, `prototype` are blocked at 299; `stack`, `name`, `message`, `cause` are not. An attacker-controlled envelope can overwrite the reconstructed fields with arbitrary strings, producing misleading evidence in logs/UI. | **Unmitigated** |
| FL-02 | Medium | `src/envelope.js:292-293` with `src/frame.js:100-103` | `validateEnvelope()` checks only `frames[i].line`/`column` types (`envelope.js:248-255`); it never validates `frame.original`. `formatFrames()` coerces `original.source` with `??` inside a template literal (line 102). A "valid" envelope whose `original.source` is an object with a throwing `toString`/`Symbol.toPrimitive` makes `restore()` throw outside any `try/catch`. | **Partial** — validation is defensive for known fields; this path is not. |
| FL-03 | Medium | `src/sourcemap.js:3-16,36-75`; `decodeVLQ` at 18-34 | No cap on the length of a `mappings` string, number of `;`-lines, number of `,` segments, number of `sources`/`names`, or the size of a `data:` URL. `Buffer.from(text, 'base64')` (5) decodes whatever it is given. A hostile source map option can consume CPU/memory. | **Partial** — `JSON.parse` is wrapped (43-47) and `decodeVLQ` is bounded per segment by the segment's own length (23); total input is unbounded. |
| FL-04 | Medium | `src/envelope.js:245-256,310-325`; `src/cli.js:44-61` | No length cap on `frames`, `name`, `message`, or the number of envelopes. `validateEnvelope()` iterates all frames with `forEach` (248), `group()` iterates all entries (313), and `commandGroup()` reads the entire file with `readFileSync` and splits every line into memory (45-61). Large JSONL files or large envelopes exhaust memory/CPU. | **Partial** — capture-time caps (4-7,157-158) do not apply to restore/validation/CLI. |
| FL-05 | Low | `src/transport.js:3,11-16,18-32` | `payloadOf()` accepts any truthy value at the MARK property (13-15). Any sender on the port can forge a valid envelope and invoke the registered `handler`. Shape is validated but authenticity is not. | **Partial** — shape validation at 27 and a `try/catch` around the listener at 22-31; forgery is unmitigated by design (no signing). |
| FL-06 | Low | `src/envelope.js:138-154,310-325` | Public `fingerprint()` and `group()` read fields (`envelope.frames`, `entry.envelope`) with plain property access and no `safeGet`/`try`. A hostile object with a throwing getter escapes as an exception, unlike the capture path. | **Unmitigated** for these public APIs (the capture path is guarded at 16-39). |
| FL-07 | Low | `src/cli.js:19-25,35-42,54-57,72,87-88` | Native error messages (which can contain filesystem paths) and envelope `message`/`props` are echoed to stderr/stdout. `inspect` writes raw `message` and `JSON.stringify(props)` (81-88); ANSI/control sequences in envelope strings reach the terminal. | **Partial** — `verify` emits JSON via `JSON.stringify` (99,103); `inspect` emits raw text. |
| FL-08 | Informational | `src/envelope.js:12-14,129-135` | FNV-1a fingerprints are non-cryptographic and intentionally path/line tolerant (`PLAN.md:13,41`). They must not be used as integrity checks or security identities. | **N/A** — by design. |

## Mitigations actually present in the code

- **Hostile-object hardening:** `safeGet`, `safeKeys`, `safeString` wrap property access, `Object.keys`, and `String()` in `try/catch` (`envelope.js:16-39`) and are used throughout `capture`, validation, and cause traversal.
- **Prototype-pollution filter:** `BLOCKED_KEYS = {__proto__, constructor, prototype}` (`envelope.js:8`) is enforced in `jsonSafe` (93), `captureValue` (185), and `restore` (299).
- **Bounded serialization:** `MAX_STRING = 512` (4,42), `MAX_PROPS = 16` (5), `MAX_DEPTH = 8` (6,77,259), `MAX_ENTRIES = 16` (7,83,92), circular detection via `seen` (78-99). `optionInteger` clamps caller limits to `maxProps <= 64` and `maxDepth <= 32` (125-127,157-158).
- **Bounded stack parsing:** `MAX_FRAMES = 64` (`frame.js:1,27`); non-matching lines are skipped (29-30,45); `file:` URLs are decoded defensively (63-72).
- **Envelope validation:** `validateEnvelope()` checks version/kind/name/message/frames/props/at and cause depth (`envelope.js:239-265`), detects cycles (236), and wraps the whole routine in `try/catch` (232-270), so hostile data yields error strings rather than exceptions.
- **Source-map failure containment:** `applySourceMap()` failures are swallowed during capture (`envelope.js:200-206`), keeping untranslated frames; `originalPosition()` validates generated line/column and segment shapes (`sourcemap.js:79-100`).
- **Transport safety:** the listener never throws back into the port (`transport.js:22-31`); `send()` validates before posting (55) and catches `postMessage` errors (57-62); unsubscription is best-effort (41-51).
- **CLI failure behavior:** malformed JSON, invalid envelopes, and unreadable files set `process.exitCode = 1` (`cli.js:14-17,39,56,72,100-101`).

## Residual risks

The most important remaining exposures are FL-01 (restored error fields can be overwritten by attacker-controlled `props`), FL-02 (a validated envelope can still throw during `restore()` via `frame.original.source`), and FL-03/FL-04 (no size bounds on source maps, envelopes, frame counts, or JSONL files). Transport messages are unauthenticated (FL-05), and `fingerprint()`/`group()` are not hardened against hostile objects (FL-06). Diagnostics may disclose paths or raw envelope content (FL-07). Do not treat grouping/fingerprinting as a security decision, and do not feed untrusted input to the CLI in a context where terminal escape sequences matter.

## Reporting

Please report suspected vulnerabilities privately through this repository's private security-advisory / vulnerability-reporting facility, or via the maintainer contact published with the repository. Do not open a public issue for an exploitable bug. Include the affected version, a minimal reproduction (envelope/JSON/source map), Node version, and the impact you observed.
