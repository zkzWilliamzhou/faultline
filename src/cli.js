#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { group, validateEnvelope, formatFrames } from './index.js';

const USAGE = `faultline — portable error envelopes

Usage:
  faultline group <file.jsonl>    Group envelopes and print JSON to stdout
  faultline inspect <file.json>   Print a human-readable envelope summary
  faultline verify <file.json>    Validate an envelope and print { ok, errors }
  faultline --help                Print this help
`;

function fail(message) {
  process.stderr.write(`faultline: ${message}\n`);
  process.exitCode = 1;
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    fail(`cannot read ${path}: ${error?.message ?? String(error)}`);
    return null;
  }
}

function unwrap(value) {
  if (value && typeof value === 'object' && value.envelope && typeof value.envelope === 'object') {
    return value.envelope;
  }
  return value;
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${label}: invalid JSON: ${error?.message ?? String(error)}`);
    return undefined;
  }
}

function commandGroup(path) {
  const text = readText(path);
  if (text === null || process.exitCode === 1) return;
  const envelopes = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line.length === 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      fail(`${path}: invalid JSON on line ${index + 1}: ${error?.message ?? String(error)}`);
      return;
    }
    envelopes.push(unwrap(parsed));
  }
  process.stdout.write(`${JSON.stringify(group(envelopes))}\n`);
}

function commandInspect(path) {
  const text = readText(path);
  if (text === null || process.exitCode === 1) return;
  const parsed = parseJson(text, path);
  if (parsed === undefined || process.exitCode === 1) return;
  const envelope = unwrap(parsed);
  const errors = validateEnvelope(envelope);
  if (errors.length > 0) {
    fail(`${path}: invalid envelope: ${errors.join('; ')}`);
    return;
  }
  const cause = envelope.cause;
  const output = [
    `Envelope v${envelope.v}`,
    `  kind:        ${envelope.kind}`,
    `  name:        ${envelope.name}`,
    `  message:     ${envelope.message}`,
    `  realm:       ${envelope.realm}`,
    `  at:          ${envelope.at}`,
    `  fingerprint: ${envelope.fingerprint ?? '(none)'}`,
    `  frames:      ${envelope.frames.length}`
  ];
  if (envelope.frames.length > 0) output.push(formatFrames(envelope.frames));
  if (Object.keys(envelope.props).length > 0) output.push(`  props:       ${JSON.stringify(envelope.props)}`);
  if (cause) output.push(`  cause:       ${cause.name}: ${cause.message} (${cause.fingerprint ?? 'no fingerprint'})`);
  process.stdout.write(`${output.join('\n')}\n`);
}

function commandVerify(path) {
  const text = readText(path);
  if (text === null || process.exitCode === 1) return;
  const parsed = parseJson(text, path);
  if (parsed === undefined || process.exitCode === 1) return;
  const errors = validateEnvelope(unwrap(parsed));
  if (errors.length > 0) {
    process.stdout.write(`${JSON.stringify({ ok: false, errors })}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
}

function main(argv) {
  const [command, path] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(USAGE);
    return;
  }
  if (command === 'group' || command === 'inspect' || command === 'verify') {
    if (!path) {
      fail(`${command} requires a file path`);
      process.stdout.write(USAGE);
      return;
    }
    if (command === 'group') commandGroup(path);
    else if (command === 'inspect') commandInspect(path);
    else commandVerify(path);
    return;
  }
  fail(`unknown command: ${command}`);
  process.stdout.write(USAGE);
}

main(process.argv.slice(2));
