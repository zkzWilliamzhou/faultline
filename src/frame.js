const MAX_FRAMES = 64;

function parseLocation(location) {
  if (typeof location !== 'string') return null;
  let text = location.trim();
  if (text.startsWith('eval at ')) {
    const parts = text.split(',');
    text = parts[parts.length - 1].trim();
  }
  const match = /^(.*):(\d+):(\d+)$/.exec(text);
  if (match) {
    const line = Number.parseInt(match[2], 10);
    const column = Number.parseInt(match[3], 10);
    return {
      file: match[1].trim() || null,
      line: Number.isNaN(line) ? null : line,
      column: Number.isNaN(column) ? null : column
    };
  }
  return { file: text || null, line: null, column: null };
}

export function parseStack(stack) {
  if (typeof stack !== 'string' || stack.length === 0) return [];
  const frames = [];
  for (const rawLine of stack.split(/\r?\n/)) {
    if (frames.length >= MAX_FRAMES) break;
    const line = rawLine.trim();
    const match = /^at\s+(.+)$/.exec(line);
    if (!match) continue;
    let rest = match[1].trim();
    let async = false;
    if (rest.startsWith('async ')) {
      async = true;
      rest = rest.slice(6).trim();
    }
    let fnPart = '';
    let locationPart = rest;
    const parens = /^(.*?)\s*\((.*)\)$/.exec(rest);
    if (parens) {
      fnPart = parens[1].trim();
      locationPart = parens[2].trim();
    }
    const location = parseLocation(locationPart);
    if (!location) continue;
    const fn = fnPart.length > 0 ? fnPart : null;
    let type = 'call';
    if (/^native$/.test(locationPart)) {
      type = 'native';
      location.file = null;
    } else if (location.file && /^node:/.test(location.file)) {
      type = 'module';
    } else if (fnPart === 'eval' || locationPart.startsWith('eval at ')) {
      type = 'eval';
    } else if ((fnPart && fnPart.includes('<anonymous>')) || location.file === '<anonymous>') {
      type = 'anonymous';
    }
    frames.push({ type, fn, file: location.file, line: location.line, column: location.column, async });
  }
  return frames;
}

function fileUrlToPath(value) {
  if (/^file:\/\//i.test(value)) {
    try {
      return decodeURIComponent(new URL(value).pathname);
    } catch {
      return value.replace(/^file:\/\//i, '');
    }
  }
  return value;
}

export function normalizePath(path, cwd) {
  if (typeof path !== 'string' || path.length === 0) return '<unknown>';
  let normalized = fileUrlToPath(path).replace(/\\/g, '/');
  if (normalized.startsWith('<cwd>')) return normalized;
  if (typeof cwd === 'string' && cwd.length > 0) {
    const base = fileUrlToPath(cwd).replace(/\\/g, '/').replace(/\/+$/, '');
    if (base.length > 0) {
      if (normalized === base) return '<cwd>';
      if (normalized.startsWith(base + '/')) return '<cwd>' + normalized.slice(base.length);
    }
  }
  return normalized.length > 0 ? normalized : '<unknown>';
}

function safeGet(object, key) {
  try {
    return object[key];
  } catch {
    return undefined;
  }
}

function safeText(value, fallback) {
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

export function formatFrames(frames) {
  if (!Array.isArray(frames)) return '';
  const lines = [];
  for (const frame of frames) {
    if (!frame || typeof frame !== 'object') continue;
    const prefix = safeGet(frame, 'async') ? 'async ' : '';
    const rawFn = safeGet(frame, 'fn');
    const rawFile = safeGet(frame, 'file');
    const rawLine = safeGet(frame, 'line');
    const rawColumn = safeGet(frame, 'column');
    const fn = typeof rawFn === 'string' && rawFn.length > 0 ? rawFn : null;
    let location = typeof rawFile === 'string' && rawFile.length > 0 ? rawFile : 'native';
    if (rawLine != null && rawColumn != null && typeof rawFile === 'string') {
      location += `:${safeText(rawLine, '?')}:${safeText(rawColumn, '?')}`;
    }
    let line = `    at ${prefix}${fn ? `${fn} (${location})` : location}`;
    const original = safeGet(frame, 'original');
    if (original && typeof original === 'object') {
      const source = safeText(safeGet(original, 'source') ?? '<unknown>', '<unknown>');
      const originalLine = safeText(safeGet(original, 'line') ?? '?', '?');
      const originalColumn = safeText(safeGet(original, 'column') ?? '?', '?');
      line += ` // original: ${source}:${originalLine}:${originalColumn}`;
    }
    lines.push(line);
  }
  return lines.join('\n');
}
