import { validateEnvelope } from './envelope.js';

export const MARK = '__faultline_envelope_v1';

function makeId() {
  const random = Math.random().toString(36).slice(2);
  const time = Date.now().toString(36);
  return `${time}-${random}`;
}

function payloadOf(event) {
  if (event === null || typeof event !== 'object') return null;
  if (event.data !== null && typeof event.data === 'object' && event.data[MARK]) return event.data;
  if (event[MARK]) return event;
  return null;
}

export function attachReceiver(port, handler, options = {}) {
  let removed = false;
  const usesAddEventListener = typeof port?.addEventListener === 'function';
  const listener = (event) => {
    try {
      const payload = payloadOf(event);
      if (!payload) return;
      const envelope = payload[MARK];
      if (!envelope || typeof envelope !== 'object') return;
      if (validateEnvelope(envelope).length !== 0) return;
      if (typeof handler === 'function') handler(envelope);
    } catch {
      // Handlers must never throw back into the port.
    }
  };

  if (usesAddEventListener) {
    port.addEventListener('message', listener);
    port.start?.();
  } else if (typeof port?.on === 'function') {
    port.on('message', listener);
  }

  return function unsubscribe() {
    if (removed) return;
    removed = true;
    try {
      if (usesAddEventListener) port.removeEventListener?.('message', listener);
      else if (typeof port.off === 'function') port.off('message', listener);
      else port.removeListener?.('message', listener);
    } catch {
      // Unsubscribing is best-effort.
    }
  };
}

export function send(envelope, port, options = {}) {
  if (validateEnvelope(envelope).length !== 0) return false;
  const payload = { [MARK]: envelope, id: options?.id ?? makeId() };
  try {
    if (typeof port?.postMessage !== 'function') return false;
    port.postMessage(payload, options?.transfer ?? []);
  } catch {
    return false;
  }
  return true;
}

export function wrapPort(port, handler) {
  const unsubscribe = attachReceiver(port, handler);
  return {
    send: (envelope, options) => send(envelope, port, options),
    close: unsubscribe
  };
}
