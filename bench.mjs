#!/usr/bin/env node
// Faultline hot-path benchmark. Run with: node bench.mjs
import { performance } from 'node:perf_hooks';
import { capture, restore, fingerprint } from './src/index.js';

const ITERATIONS = 10_000;
const POOL_SIZE = 256;
const OPTIONS = Object.freeze({ realm: 'node', now: 0 });

let sink;

function measure(label, iterations, fn) {
  const warmup = Math.min(500, Math.max(1, Math.floor(iterations / 20)));
  for (let i = 0; i < warmup; i++) sink = fn(i);
  const start = performance.now();
  for (let i = 0; i < iterations; i++) sink = fn(i);
  const elapsed = performance.now() - start;
  const meanMs = elapsed / iterations;
  console.log(
    `${label.padEnd(22)} iterations=${String(iterations).padStart(6)} ` +
      `total=${elapsed.toFixed(2)}ms mean/ms=${meanMs.toFixed(6)} ops/sec=${(1000 / meanMs).toFixed(0)}`,
  );
  return { label, iterations, elapsed, meanMs };
}

// Real Error objects with real stacks, created outside the timed regions.
const errors = [];
function thrower(index) {
  function inner() {
    throw new TypeError(`faultline bench error ${index}: value was not accepted`);
  }
  try {
    inner();
  } catch (error) {
    errors.push(error);
  }
}
for (let i = 0; i < POOL_SIZE; i++) thrower(i);

const envelopes = errors.map((error) => capture(error, OPTIONS));

console.log(`faultline bench — node ${process.version} — ${ITERATIONS} operations per path`);
measure('capture(stack)', ITERATIONS, (i) => capture(errors[i % POOL_SIZE], OPTIONS));
measure('fingerprint(env)', ITERATIONS, (i) => fingerprint(envelopes[i % POOL_SIZE]));
measure('restore(env)', ITERATIONS, (i) => restore(envelopes[i % POOL_SIZE]));
measure('capture+restore+fp', ITERATIONS, (i) => {
  const envelope = capture(errors[i % POOL_SIZE], OPTIONS);
  restore(envelope);
  return fingerprint(envelope);
});

if (typeof sink !== 'string') throw new Error('unexpected benchmark sink');
