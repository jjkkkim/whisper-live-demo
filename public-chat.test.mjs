import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {setupChat} from './chat.mjs';
import {CHAT_MESSAGE_LIMIT} from './core.mjs';

const page = 'https://jjkkkim.github.io/whisper-live-demo/';
const endpoint = 'https://worker.example.workers.dev/api/chat';
const inviteCode = 'fake-browser-invite_123456';
const signal = new AbortController().signal;

function setup(t, content, location = page) {
  const calls = [], elements = new Map();
  let reply = () => Response.json({answer: 'answer'});
  class Element {
    children = [];
    append(...children) {
      this.children.push(...children);
      for (const child of children) child.parentElement = this;
    }
    remove() {
      if (!this.parentElement) return;
      const siblings = this.parentElement.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentElement = null;
    }
  }
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new Element(), {
      value: '', checked: false, disabled: true, hidden: id !== 'chat-local-help'
    }));
    return elements.get(id);
  };
  element('conversation').append(element('chat-history'));
  const window = Object.assign(new EventTarget(), {location: new URL(location)});
  const globals = {
    document: {getElementById: element, querySelector: () => ({content}), createElement: () => new Element()},
    window,
    fetch: async (url, options) => {
      calls.push({url, options});
      return reply();
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const chat = setupChat();
  return {
    chat, calls, element, window, invite: element('chat-invite'), consent: element('chat-consent'),
    setReply: handler => { reply = handler; }
  };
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

test('shows a pending reply only for an authorized request and removes it on failure or abort', async t => {
  const {chat, calls, element, invite, consent, setReply} = setup(t, endpoint);
  const history = element('chat-history');
  const conversation = element('conversation');
  conversation.scrollHeight = 240;
  conversation.scrollTop = 0;
  const pendingReplies = () => history.children.filter(entry => entry.children[1].textContent === '답변 중…');
  const cancelled = new AbortController();
  cancelled.abort();

  await chat.complete('before consent', true, signal);
  invite.value = inviteCode;
  invite.oninput();
  consent.checked = true;
  await chat.complete('recorded in local mode', false, signal);
  await chat.complete('already cancelled', true, cancelled.signal);
  await chat.complete('x'.repeat(CHAT_MESSAGE_LIMIT + 1), true, signal);
  assert.equal(calls.length, 0);
  assert.equal(pendingReplies().length, 0);

  let resolveReply;
  setReply(() => new Promise(resolve => { resolveReply = resolve; }));
  conversation.scrollTop = 0;
  const failed = chat.complete('request fails', true, signal);
  assert.equal(calls.length, 1);
  assert.equal(pendingReplies().length, 1);
  assert.equal(conversation.scrollTop, conversation.scrollHeight);
  resolveReply(Response.json({error: 'unavailable'}, {status: 503}));
  assert.equal(await failed, 'unavailable');
  assert.equal(pendingReplies().length, 0);

  setReply(() => { throw new Error('network error'); });
  const rejected = chat.complete('network fails', true, signal);
  assert.equal(pendingReplies().length, 1);
  assert.match(await rejected, /AI 답변을 받지 못했습니다/);
  assert.equal(pendingReplies().length, 0);

  setReply(() => new Promise(resolve => { resolveReply = resolve; }));
  const controller = new AbortController();
  const aborted = chat.complete('request cancelled', true, controller.signal);
  assert.equal(pendingReplies().length, 1);
  controller.abort();
  assert.equal(pendingReplies().length, 0);
  resolveReply(Response.json({answer: 'late reply'}));
  assert.equal(await aborted, '');
  assert.ok(history.children.every(entry => /\bchat-message-user\b/.test(entry.className)));

  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Object.defineProperty(AbortSignal, 'any', {...original, value: undefined});
  try {
    const before = calls.length;
    assert.match(await chat.complete('older browser', true, signal), /AI 답변을 받지 못했습니다/);
    assert.equal(pendingReplies().length, 0);
    assert.equal(calls.length, before);
  } finally {
    Object.defineProperty(AbortSignal, 'any', original);
  }
});
