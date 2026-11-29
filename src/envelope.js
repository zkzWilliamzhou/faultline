import { parseStack, formatFrames, normalizePath } from './frame.js';
import { applySourceMap } from './sourcemap.js';

const MAX_STRING = 512;
const MAX_PROPS = 16;
const MAX_DEPTH = 8;
const MAX_ENTRIES = 16;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_KEYS = new Set(['name', 'message', 'stack', 'cause']);
const KINDS = new Set(['error', 'errorlike', 'primitive']);

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

function safeGet(object, key) {
  try {
    return object[key];
  } catch {
    return undefined;
  }
}

function safeKeys(object) {
  try {
    return Object.keys(object);
  } catch {
    return [];
  }
}

function safeString(value, fallback = '') {
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

function cap(text) {
  return text.length > MAX_STRING ? text.slice(0, MAX_STRING) : text;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function isNativeError(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
  } catch {
    return false;
  }
}

function isErrorLike(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  return typeof safeGet(value, 'stack') === 'string' || typeof safeGet(value, 'message') === 'string';
}

function jsonSafe(value, depth, seen) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return cap(value);
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'boolean') return value;
  if (type === 'bigint') return cap(String(value));
  if (type !== 'object') return null;
  if (depth <= 0) return '[Object]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const result = [];
      const length = Math.min(value.length, MAX_ENTRIES);
      for (let index = 0; index < length; index++) {
        result.push(jsonSafe(safeGet(value, index), depth - 1, seen));
      }
      return result;
    }
    const result = {};
    let count = 0;
    for (const key of safeKeys(value)) {
      if (count >= MAX_ENTRIES) break;
      if (typeof key !== 'string' || BLOCKED_KEYS.has(key)) continue;
      result[key] = jsonSafe(safeGet(value, key), depth - 1, seen);
      count++;
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function defaultRealm() {
  try {
    if (typeof process !== 'undefined' && process.versions?.node) return 'node';
    if (typeof window !== 'undefined' && window.document) return 'window';
    if (typeof self !== 'undefined') return 'worker';
  } catch {
    // Detection is best-effort.
  }
  return 'unknown';
}

function isoNow(now) {
  try {
    if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString();
    if (now instanceof Date) return now.toISOString();
    if (typeof now === 'string') return now;
  } catch {
    // Fall back to the current time.
  }
  return new Date().toISOString();
}

function optionInteger(value, fallback, maximum) {
  return Number.isInteger(value) && value >= 0 ? Math.min(value, maximum) : fallback;
}

function fnv1a64(text) {
  let hash = FNV_OFFSET;
  for (let index = 0; index < text.length; index++) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function fingerprint(envelope, options = {}) {
  const rawKind = safeGet(envelope, 'kind');
  const rawName = safeGet(envelope, 'name');
  const rawMessage = safeGet(envelope, 'message');
  const rawFrames = safeGet(envelope, 'frames');
  const rawCwd = safeGet(options, 'cwd');
  const kind = typeof rawKind === 'string' ? rawKind : '';
  const name = typeof rawName === 'string' ? rawName : '';
  const message = typeof rawMessage === 'string' ? rawMessage : '';
  const frames = Array.isArray(rawFrames) ? rawFrames : [];
  const cwd = typeof rawCwd === 'string' ? rawCwd : undefined;
  const includeLocation = Boolean(safeGet(options, 'includeLocation'));
  let data = `${kind}|${name}|${message}|`;
  const count = safeGet(frames, 'length');
  for (let index = 0; index < (Number.isInteger(count) ? count : 0); index++) {
    const frame = safeGet(frames, index);
    if (!frame || typeof frame !== 'object') continue;
    const rawFile = safeGet(frame, 'file');
    const rawFn = safeGet(frame, 'fn');
    const file = typeof rawFile === 'string' ? normalizePath(rawFile, cwd) : '';
    const fn = typeof rawFn === 'string' ? rawFn : '';
    data += `${file}|${fn}|`;
    if (includeLocation) {
      data += `${safeString(safeGet(frame, 'line') ?? '', '')}:${safeString(safeGet(frame, 'column') ?? '', '')}|`;
    }
  }
  return fnv1a64(data);
}

function captureValue(value, options, seen, depth) {
  const maxProps = optionInteger(safeGet(options, 'maxProps'), MAX_PROPS, 64);
  const maxDepth = optionInteger(safeGet(options, 'maxDepth'), MAX_DEPTH, 32);
  let kind;
  let name;
  let message;
  let stack = '';

  if (isNativeError(value)) {
    kind = 'error';
    name = cap(safeString(safeGet(value, 'name')) || 'Error');
    message = cap(safeString(safeGet(value, 'message')));
    stack = safeGet(value, 'stack');
  } else if (isErrorLike(value)) {
    kind = 'errorlike';
    name = cap(safeString(safeGet(value, 'name')) || 'Error');
    message = cap(safeString(safeGet(value, 'message')));
    stack = safeGet(value, 'stack');
  } else {
    kind = 'primitive';
    name = 'Primitive';
    message = cap(safeString(value));
  }

  const props = {};
  if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
    let count = 0;
    for (const key of safeKeys(value)) {
      if (count >= maxProps) break;
      if (typeof key !== 'string' || BLOCKED_KEYS.has(key) || RESERVED_KEYS.has(key)) continue;
      props[key] = jsonSafe(safeGet(value, key), 2, new Set());
      count++;
    }
  }

  let cause = null;
  const rawCause = safeGet(value, 'cause');
  if (rawCause !== null && rawCause !== undefined && depth + 1 < maxDepth && !seen.has(rawCause)) {
    seen.add(rawCause);
    cause = captureValue(rawCause, options, seen, depth + 1);
  }

  let frames = parseStack(typeof stack === 'string' ? stack : '');
  const sourceMap = safeGet(options, 'sourceMap');
  if (sourceMap !== null && sourceMap !== undefined) {
    try {
      frames = applySourceMap(frames, sourceMap, safeGet(options, 'cwd'));
    } catch {
      // Keep the untranslated frames.
    }
  }

  const realm = typeof safeGet(options, 'realm') === 'string' ? options.realm : defaultRealm();
  const envelope = {
    v: 1,
    kind,
    name,
    message,
    frames,
    props,
    cause,
    realm,
    at: isoNow(safeGet(options, 'now')),
    fingerprint: ''
  };
  envelope.fingerprint = fingerprint(envelope, options);
  return envelope;
}

export function capture(value, options = {}) {
  const seen = new Set();
  if (value !== null && (typeof value === 'object' || typeof value === 'function')) seen.add(value);
  return captureValue(value, options, seen, 0);
}

export function validateEnvelope(value, depth = 0, seen = new Set()) {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return ['envelope must be a non-null object'];
    }
    if (seen.has(value)) return ['envelope contains a cycle'];
    seen.add(value);
    const errors = [];
    if (value.v !== 1) errors.push('v must be 1');
    if (typeof value.kind !== 'string' || !KINDS.has(value.kind)) {
      errors.push('kind must be one of error, errorlike, primitive');
    }
    if (typeof value.name !== 'string') errors.push('name must be a string');
    if (typeof value.message !== 'string') errors.push('message must be a string');
    if (!Array.isArray(value.frames)) {
      errors.push('frames must be an array');
    } else {
      value.frames.forEach((frame, index) => {
        if (frame === null || typeof frame !== 'object' || Array.isArray(frame)) {
          errors.push(`frames[${index}] must be an object`);
          return;
        }
        if (frame.line !== null && typeof frame.line !== 'number') errors.push(`frames[${index}].line must be a number or null`);
        if (frame.column !== null && typeof frame.column !== 'number') errors.push(`frames[${index}].column must be a number or null`);
      });
    }
    if (!isPlainObject(value.props)) errors.push('props must be a plain object');
    if (value.cause !== null && value.cause !== undefined) {
      if (depth + 1 >= MAX_DEPTH) {
        errors.push('cause chain exceeds maximum depth');
      } else {
        for (const error of validateEnvelope(value.cause, depth + 1, seen)) errors.push(`cause: ${error}`);
      }
    }
    if (typeof value.at !== 'string') errors.push('at must be a string');
    seen.delete(value);
    return errors;
  } catch {
    return ['envelope could not be inspected'];
  }
}

export function isEnvelope(value) {
  return validateEnvelope(value).length === 0;
}

export function restore(envelope, depth = 0) {
  if (!isEnvelope(envelope)) return new Error(safeString(envelope, 'Invalid envelope'));
  const name = envelope.name;
  const message = envelope.message;
  let error;
  try {
    error = new Error(message);
  } catch {
    error = new Error('');
  }
  try {
    error.name = name;
  } catch {
    // Keep the default name if the property is not writable.
  }
  const frames = Array.isArray(envelope.frames) ? envelope.frames : [];
  error.stack = `${name}: ${message}\n${formatFrames(frames)}`;
  if (envelope.cause !== null && envelope.cause !== undefined && depth + 1 < MAX_DEPTH) {
    error.cause = restore(envelope.cause, depth + 1);
  }
  if (isPlainObject(envelope.props)) {
    for (const key of safeKeys(envelope.props)) {
      if (typeof key !== 'string' || BLOCKED_KEYS.has(key) || RESERVED_KEYS.has(key)) continue;
      try {
        error[key] = envelope.props[key];
      } catch {
        // Skip properties that cannot be assigned.
      }
    }
  }
  return error;
}

export function group(envelopes, options = {}) {
  const buckets = new Map();
  if (!Array.isArray(envelopes)) return [];
  for (const entry of envelopes) {
    const wrapped = entry !== null && typeof entry === 'object' ? safeGet(entry, 'envelope') : undefined;
    const envelope = wrapped ? wrapped : entry;
    if (!isEnvelope(envelope)) continue;
    const key = fingerprint(envelope, options);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.count++;
    } else {
      buckets.set(key, { fingerprint: key, count: 1, first: safeGet(envelope, 'at'), sample: envelope });
    }
  }
  return [...buckets.values()].sort((a, b) => b.count - a.count || (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
}
