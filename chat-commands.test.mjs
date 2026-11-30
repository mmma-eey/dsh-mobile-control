import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
const behavior = source.slice(source.indexOf('function clearPending('), source.indexOf('function connect('))
  + source.slice(source.indexOf("recheckMessage.addEventListener('click'"), source.indexOf("ui['load-older'].addEventListener('click'"))
  + '\nglobalThis.observe = observe;';

function setup() {
  const node = () => ({
    value: '', textContent: '', firstElementChild: {}, listeners: {},
    setAttribute() {}, toggleAttribute() {},
    addEventListener(kind, action) { this.listeners[kind] = action; },
  });
  const ui = Object.fromEntries(['composer', 'chat-message', 'run-state', 'stop', 'send', 'prompt'].map(key => [key, node()]));
  const chat = { id: 'one', connected: true, running: false, items: new Map(), latestSeq: 0 };
  const state = { chat, pending: new Map(), drafts: new Map([['one', 'example']]) };
  const requests = [];
  const timers = new Map();
  const recheckMessage = node();
  let id = 0;
  let rechecks = 0;
  ui.prompt.value = 'example';
  const context = {
    ui, state, recheckMessage,
    api: (url, body) => new Promise((resolve, reject) => requests.push({ url, body, resolve, reject })),
    pathFor: (_chat, action) => action,
    setTimeout: (callback, ms) => { const key = Symbol(); timers.set(key, { callback, ms }); return key; },
    clearTimeout: key => timers.delete(key),
    crypto: { randomUUID: () => 'request-' + ++id },
    scrollEnd() {}, settlesAttempt: () => false, refresh() {},
    connect: () => { rechecks++; },
  };
  runInNewContext(behavior, context);
  return {
    ui, chat, state, requests, timers, recheckMessage, rechecks: () => rechecks,
    submit: () => ui.composer.listeners.submit({ preventDefault() {} }),
    stop: () => ui.stop.listeners.click(),
    confirm: requestId => context.observe(chat, { seq: 1, requestId }, true),
  };
}

test('negative send acknowledgement preserves the draft and unlocks sending', async () => {
  const f = setup();
  const action = f.submit();
  f.requests[0].resolve({ accepted: false });
  await action;
  assert.equal(f.state.pending.size, 0);
  assert.equal(f.ui.prompt.value, 'example');
  assert.equal(f.ui.send.disabled, false);
  assert.match(f.ui['chat-message'].textContent, /未接收/);
});

test('positive acknowledgement uses a bounded confirmation timer; recheck reads without posting', async () => {
  const f = setup();
  const action = f.submit();
  f.requests[0].resolve({ accepted: true });
  await action;
  assert.equal(f.state.pending.get('one').phase, 'accepted');
  const timer = [...f.timers.values()][0];
  assert.equal(timer.ms, 12_000);
  timer.callback();
  assert.equal(f.state.pending.get('one').phase, 'uncertain');
  assert.equal(f.recheckMessage.hidden, false);
  f.recheckMessage.listeners.click();
  assert.equal(f.rechecks(), 1);
  assert.equal(f.requests.length, 1);
});

test('timeout followed by explicit retry sends the original request ID', async () => {
  const f = setup();
  const first = f.submit();
  f.requests[0].reject(new Error('timeout'));
  await first;
  assert.equal(f.state.pending.get('one').phase, 'uncertain');
  const second = f.submit();
  assert.equal(f.requests[0].body.requestId, f.requests[1].body.requestId);
  f.requests[1].resolve({ accepted: true });
  await second;
  f.confirm(f.requests[0].body.requestId);
  assert.equal(f.timers.size, 0);
});

test('durable confirmation wins over a late HTTP response', async () => {
  const f = setup();
  const action = f.submit();
  f.confirm(f.requests[0].body.requestId);
  f.requests[0].resolve({ accepted: true });
  await action;
  assert.equal(f.state.pending.size, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.ui.prompt.value, '');
  assert.equal(f.ui['chat-message'].textContent, '');
});

test('a late result from another session leaves the current session untouched', async () => {
  const f = setup();
  const action = f.submit();
  f.state.chat = { id: 'two' };
  f.ui['chat-message'].textContent = 'other session';
  f.requests[0].resolve({ accepted: true });
  await action;
  [...f.timers.values()][0].callback();
  assert.equal(f.ui['chat-message'].textContent, 'other session');
  assert.equal(f.state.pending.get('one').phase, 'uncertain');
});

test('negative stop acknowledgement is never displayed as accepted', async () => {
  const f = setup();
  f.chat.running = true;
  const action = f.stop();
  f.requests[0].resolve({ accepted: false });
  await action;
  assert.match(f.ui['chat-message'].textContent, /未接受/);
  assert.equal(f.ui.stop.disabled, false);
});
