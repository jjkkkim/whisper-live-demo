import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {setupChat} from './chat.mjs';

const page = 'https://jjkkkim.github.io/whisper-live-demo/';
const endpoint = 'https://worker.example.workers.dev/api/chat';
const inviteCode = 'fake-browser-invite_123456';
const signal = new AbortController().signal;

function setup(t, content, location = page) {
  const calls = [], elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', checked: false, disabled: true, hidden: id !== 'chat-local-help', append() {}
    });
    return elements.get(id);
  };
  const window = Object.assign(new EventTarget(), {location: new URL(location)});
  const globals = {
    document: {getElementById: element, querySelector: () => ({content}), createElement: () => ({append() {}})},
    window,
    fetch: async (url, options) => {
      calls.push({url, options});
      return Response.json({answer: 'answer'});
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const chat = setupChat();
  return {chat, calls, element, window, invite: element('chat-invite'), consent: element('chat-consent')};
}

test('ships the approved public endpoint and a password input', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<meta name="whisper-chat-endpoint" content="https://whisper-live-chat.whisper-live-demo.workers.dev/api/chat">'));
  assert.match(html, /<input id="chat-invite" type="password" autocomplete="off"/);
});

test('public chat needs consent and an invite, then sends only text to the exact endpoint', async t => {
  const {chat, calls, element, window, invite, consent} = setup(t, endpoint);
  assert.equal(element('chat-local-help').hidden, true);
  assert.equal(element('chat-invite-row').hidden, false);
  assert.equal(element('chat-consent-row').hidden, false);
  assert.equal(consent.disabled, true);
  assert.equal(chat.canSend(), false);
  await chat.complete('private transcript', true, signal);
  assert.deepEqual(calls, []);
  invite.value = inviteCode;
  invite.oninput();
  assert.equal(consent.disabled, false);
  assert.equal(chat.canSend(), false);
  consent.checked = true;
  assert.equal(chat.canSend(), true);
  chat.setBusy(true);
  assert.equal(invite.disabled, true);
  await chat.complete('transcribed text', true, signal);
  assert.equal(calls.length, 1);
  const [{url, options}] = calls;
  assert.equal(url, endpoint);
  assert.equal(options.method, 'POST');
  assert.equal(options.mode, 'cors');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${inviteCode}`);
  assert.deepEqual(JSON.parse(options.body), {messages: [{role: 'user', content: 'transcribed text'}]});
  chat.setBusy(false);
  invite.value = `${inviteCode}2`;
  invite.oninput();
  assert.equal(chat.canSend(), false);
  consent.checked = true;
  await chat.complete('new session question', true, signal);
  assert.deepEqual(JSON.parse(calls[1].options.body), {messages: [{role: 'user', content: 'new session question'}]});
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(invite.value, '');
  assert.equal(chat.canSend(), false);
});

test('unconfigured, malformed and off-origin public chat stays local-only', async t => {
  for (const [content, location] of [
    ['', page], [endpoint.replace('https:', 'http:'), page], [`${endpoint}?x`, page],
    [`${endpoint}#x`, page], [endpoint.replace('workers.dev', 'workers.dev.example'), page],
    [endpoint.replace('worker.example', 'user@worker.example'), page],
    [endpoint.replace('workers.dev', 'workers.dev:444'), page],
    [endpoint.replace('workers.dev', 'workers.dev:443'), page],
    [endpoint.replace('/api/chat', '/path/../api/chat'), page], [endpoint, 'https://example.org/']
  ]) {
    await t.test(`${content || '(empty)'} at ${location}`, async t => {
      const {chat, calls, element, invite, consent} = setup(t, content, location);
      assert.equal(element('chat-local-help').hidden, false);
      assert.equal(element('chat-invite-row').hidden, true);
      invite.value = inviteCode;
      consent.checked = true;
      assert.equal(chat.canSend(), false);
      await chat.complete('private transcript', true, signal);
      assert.deepEqual(calls, []);
    });
  }
});
