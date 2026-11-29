import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MARK, attachReceiver, send, wrapPort } from '../src/transport.js';

function envelope(message = 'boom') {
  return {
    v: 1,
    kind: 'error',
    name: 'Error',
    message,
    frames: [],
    props: {},
    cause: null,
    realm: 'node',
    at: '2020-01-01T00:00:00.000Z',
    fingerprint: '0000000000000000'
  };
}

function emitterPort() {
  const emitter = new EventEmitter();
  const port = {
    emitter,
    sent: [],
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    postMessage(...args) { port.sent.push(args); }
  };
  return port;
}

function listenerPort() {
  const port = {
    listeners: new Set(),
    sent: [],
    started: 0,
    addEventListener(type, listener) {
      if (type === 'message') port.listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') port.listeners.delete(listener);
    },
    start() { port.started++; },
    postMessage(...args) { port.sent.push(args); }
  };
  port.emit = (event) => {
    for (const listener of [...port.listeners]) listener(event);
  };
  return port;
}

test('MARK is the v1 marker constant', () => {
  assert.equal(MARK, '__faultline_envelope_v1');
});

test('attachReceiver on an EventEmitter port handles only tagged valid envelopes', () => {
  const port = emitterPort();
  const received = [];
  const unsubscribe = attachReceiver(port, (value) => received.push(value));

  const otherListenerValues = [];
  port.emitter.on('message', (value) => otherListenerValues.push(value));

  const valid = { [MARK]: envelope(), id: 'app-1' };
  port.emitter.emit('message', { hello: 'world' });
  port.emitter.emit('message', { [MARK]: 'not an object' });
  port.emitter.emit('message', { [MARK]: { ...envelope(), v: 2 } });
  port.emitter.emit('message', valid);

  assert.equal(received.length, 1);
  assert.equal(received[0].message, 'boom');
  assert.equal(otherListenerValues.length, 4);

  unsubscribe();
  port.emitter.emit('message', valid);
  assert.equal(received.length, 1);
});

test('attachReceiver supports addEventListener ports, start(), and event.data payloads', () => {
  const port = listenerPort();
  const received = [];
  const unsubscribe = attachReceiver(port, (value) => received.push(value));

  assert.equal(port.started, 1);
  port.emit({ data: { unrelated: true } });
  port.emit({ data: { [MARK]: envelope('from data') } });
  port.emit({ [MARK]: envelope('direct') });
  assert.deepEqual(received.map((value) => value.message), ['from data', 'direct']);

  unsubscribe();
  assert.equal(port.listeners.size, 0);
  port.emit({ data: { [MARK]: envelope('after') } });
  assert.equal(received.length, 2);
  unsubscribe();
});

test('attachReceiver isolates handler exceptions and tolerates missing handler', () => {
  const port = emitterPort();
  const throwing = attachReceiver(port, () => { throw new Error('handler failed'); });
  assert.doesNotThrow(() => port.emitter.emit('message', { [MARK]: envelope() }));
  throwing();

  const noHandler = attachReceiver(port);
  assert.doesNotThrow(() => port.emitter.emit('message', { [MARK]: envelope() }));
  noHandler();
});

test('attachReceiver works on ports with only on/removeListener', () => {
  const emitter = new EventEmitter();
  const port = {
    on: emitter.on.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter)
  };
  const received = [];
  const unsubscribe = attachReceiver(port, (value) => received.push(value));
  emitter.emit('message', { [MARK]: envelope() });
  assert.equal(received.length, 1);
  unsubscribe();
  emitter.emit('message', { [MARK]: envelope() });
  assert.equal(received.length, 1);
});

test('send() validates the envelope before posting', () => {
  const port = emitterPort();
  assert.equal(send(null, port), false);
  assert.equal(send({}, port), false);
  assert.equal(send({ ...envelope(), v: 2 }, port), false);
  assert.equal(send(envelope(), {}), false);
  assert.equal(port.sent.length, 0);

  const throwingPort = { postMessage() { throw new Error('closed'); } };
  assert.equal(send(envelope(), throwingPort), false);
});

test('send() forwards payload, id and transfer list', () => {
  const port = emitterPort();
  const transfer = [new ArrayBuffer(8)];

  assert.equal(send(envelope(), port, { id: 'fixed', transfer }), true);
  const [payload, passedTransfer] = port.sent[0];
  assert.equal(payload[MARK].message, 'boom');
  assert.equal(payload.id, 'fixed');
  assert.equal(passedTransfer, transfer);

  assert.equal(send(envelope(), port), true);
  assert.match(port.sent[1][0].id, /^[0-9a-z]+-[0-9a-z]+$/);
  assert.deepEqual(port.sent[1][1], []);
});

test('wrapPort() connects send() and unsubscribe through the wrapped port', () => {
  const port = emitterPort();
  const received = [];
  const wrapped = wrapPort(port, (value) => received.push(value));

  assert.equal(wrapped.send(envelope(), { id: 'w' }), true);
  const [payload] = port.sent[0];
  assert.equal(payload.id, 'w');

  port.emitter.emit('message', payload);
  assert.equal(received.length, 1);
  wrapped.close();
  port.emitter.emit('message', payload);
  assert.equal(received.length, 1);
});
