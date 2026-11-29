const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_MAP_CHARS = 1_000_000;
const MAX_MAP_URL_CHARS = MAX_MAP_CHARS * 2; // base64 overhead
const MAX_MAP_LINES = 10_000;
const MAX_MAP_SEGMENTS = 100_000;
const MAX_VLQ_CHARS = 64;
const MAX_MAP_NAMES = 100_000;

function decodeBase64(text) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(text, 'base64').toString('utf8');
  }
  if (typeof atob === 'function') {
    const binary = atob(text);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    let result = '';
    for (const byte of bytes) result += String.fromCharCode(byte);
    return result;
  }
  throw new TypeError('Faultline: no base64 decoder is available');
}

export function decodeVLQ(segment) {
  if (typeof segment !== 'string') return [];
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    if (digit < 0) break;
    value += (digit & 31) * 2 ** shift;
    shift += 5;
    if (digit & 32) continue;
    values.push(value & 1 ? -(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }
  return values;
}

export function parseSourceMap(input) {
  let source = input;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (trimmed.length > MAX_MAP_URL_CHARS) throw new TypeError('Faultline: source map is too large');
    const dataUrl = /^data:application\/json(?:;charset=utf-8)?;base64,([\s\S]*)$/i.exec(trimmed);
    if (dataUrl) source = decodeBase64(dataUrl[1].trim());
    if (typeof source === 'string') {
      if (source.length > MAX_MAP_CHARS) throw new TypeError('Faultline: source map is too large');
      try {
        source = JSON.parse(source);
      } catch {
        throw new TypeError('Faultline: source map JSON is invalid');
      }
    }
  }
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Faultline: source map must be a JSON string, object, or data URL');
  }
  if (source.version !== 3) {
    throw new TypeError(`Faultline: unsupported source map version ${String(source.version)}; expected 3`);
  }
  const sources = Array.isArray(source.sources) ? source.sources : [];
  const names = Array.isArray(source.names) ? source.names : [];
  if (sources.length > MAX_MAP_NAMES || names.length > MAX_MAP_NAMES) {
    throw new TypeError('Faultline: source map has too many sources or names');
  }
  const mappings = [];
  let segmentCount = 0;
  if (typeof source.mappings === 'string') {
    if (source.mappings.length > MAX_MAP_CHARS) throw new TypeError('Faultline: source map mappings are too large');
    for (const line of source.mappings.split(';')) {
      if (mappings.length >= MAX_MAP_LINES) throw new TypeError('Faultline: source map has too many lines');
      const segments = [];
      for (const raw of line.split(',')) {
        if (raw.length === 0) continue;
        if (raw.length > MAX_VLQ_CHARS) throw new TypeError('Faultline: source map segment is too long');
        if (segmentCount >= MAX_MAP_SEGMENTS) throw new TypeError('Faultline: source map has too many segments');
        segmentCount++;
        const decoded = decodeVLQ(raw);
        if (decoded.length > 0) segments.push(decoded);
      }
      mappings.push(segments);
    }
  }
  return {
    version: 3,
    sources: sources.slice(),
    sourcesContent: Array.isArray(source.sourcesContent) ? source.sourcesContent.slice() : null,
    names: names.slice(),
    mappings
  };
}

export function originalPosition(map, generatedLine, generatedColumn) {
  if (!map || !Array.isArray(map.mappings)) return null;
  if (!Number.isInteger(generatedLine) || generatedLine < 1) return null;
  if (!Number.isInteger(generatedColumn) || generatedColumn < 0) return null;
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let nameIndex = 0;
  let result = null;
  const lines = map.mappings;
  const limit = Math.min(generatedLine, lines.length);
  for (let lineIndex = 0; lineIndex < limit; lineIndex++) {
    const segments = lines[lineIndex];
    if (!Array.isArray(segments)) continue;
    const isTarget = lineIndex + 1 === generatedLine;
    let generatedColumnOffset = 0;
    for (const segment of segments) {
      if (!Array.isArray(segment) || segment.length === 0) continue;
      if (segment.length !== 1 && segment.length !== 4 && segment.length !== 5) continue;
      if (!Number.isInteger(segment[0]) || segment[0] < 0) continue;
      generatedColumnOffset += segment[0];
      if (isTarget && generatedColumnOffset > generatedColumn) break;
      if (segment.length === 1) continue;
      if (!Number.isInteger(segment[1]) || !Number.isInteger(segment[2]) || !Number.isInteger(segment[3])) continue;
      sourceIndex += segment[1];
      originalLine += segment[2];
      originalColumn += segment[3];
      if (segment.length === 5 && Number.isInteger(segment[4])) nameIndex += segment[4];
      if (isTarget) {
        const source = Array.isArray(map.sources) ? map.sources[sourceIndex] : undefined;
        if (typeof source !== 'string') {
          result = null;
          continue;
        }
        const name = segment.length === 5 && Array.isArray(map.names) ? map.names[nameIndex] ?? null : null;
        result = { source, line: originalLine + 1, column: originalColumn, name };
      }
    }
  }
  return result;
}

export function applySourceMap(frames, mapOrUrl, cwd) {
  const map = parseSourceMap(mapOrUrl);
  if (!Array.isArray(frames)) return [];
  return frames.map((frame) => {
    if (!frame || typeof frame !== 'object' || !Number.isInteger(frame.line) || !Number.isInteger(frame.column)) {
      return { ...frame };
    }
    const original = originalPosition(map, frame.line, frame.column);
    if (!original) return { ...frame };
    return {
      ...frame,
      original: { source: original.source, line: original.line, column: original.column },
      file: original.source,
      line: original.line,
      column: original.column
    };
  });
}
