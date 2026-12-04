import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {setupChat} from './chat.mjs';
import {CHAT_MESSAGE_LIMIT} from './core.mjs';
import {createChatWorker} from './worker.mjs';

const page = 'https://jjkkkim.github.io/whisper-live-demo/';
const endpoint = 'https://worker.example.workers.dev/api/chat';
const authEndpoint = 'https://worker.example.workers.dev/api/auth';
const inviteCode = 'fake-browser-invite_123456';
const signal = new AbortController().signal;

function setup(t, content, location = page) {
  const calls = [], elements = new Map();
  let reply = () => Response.json({answer: 'answer'});
  class Element {
    children = [];
    open = false;
    replaceChildren() { this.children = []; }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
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
      value: '', disabled: true, hidden: id !== 'chat-local-help'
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
      return reply(url, options);
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const chat = setupChat();
  const dialog = element('chat-consent-dialog');
  return {
    chat, calls, element, window, dialog, invite: element('chat-invite'),
    acceptConsent: () => {
      chat.requestRecording();
      assert.equal(dialog.open, true);
      element('chat-consent-accept').onclick();
      assert.equal(dialog.open, false);
    },
    login: () => element('chat-login-form').onsubmit(new Event('submit', {cancelable: true})),
    setReply: handler => { reply = handler; }
  };
}

test('ships the approved public endpoint, password input and accessible consent dialog', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<meta name="whisper-chat-endpoint" content="https://whisper-live-chat.whisper-live-demo.workers.dev/api/chat">'));
  assert.match(html, /<input id="chat-invite" type="password" autocomplete="off"/);
  assert.match(html, /<form id="chat-login-form"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>로그인<\/button>/);
  assert.doesNotMatch(html, /type="checkbox"/);
  assert.match(html, /<dialog id="chat-consent-dialog" aria-labelledby="chat-consent-heading" aria-describedby="chat-consent-description">/);
  assert.match(html, /id="chat-consent-description"[^>]*>[^<]*전사 텍스트[^<]*최대 5턴[^<]*OpenAI[^<]*마이크 원본 음성은 브라우저에서만 처리/);
  assert.match(html, /id="chat-consent-cancel"[^>]*autofocus>취소<\/button>/);
  assert.match(html, /id="chat-consent-accept"[^>]*>동의하고 시작<\/button>/);
});

test('public studio waits for backend verification and keeps consent and conversation tied to login', async t => {
  const {chat, calls, element, invite, dialog, acceptConsent, login, setReply} = setup(t, endpoint);
  const worker = createChatWorker({fetchUpstream: async () =>
    Response.json({output: [{content: [{type: 'output_text', text: 'answer'}]}]})});
  const env = {
    WHISPER_INVITE_CODE: inviteCode, OPENAI_API_KEY: 'test-only',
    INVITE_LIMIT: {limit: async () => ({success: true})}, CHAT_LIMIT: {limit: async () => ({success: true})}
  };
  const send = (url, options) => worker.fetch(new Request(url, {
    ...options, headers: {...options.headers, Origin: new URL(page).origin}
  }), env);
  setReply(send);
  assert.equal(element('chat-local-help').hidden, true);
  assert.equal(element('chat-login').hidden, false);
  assert.equal(element('conversation').hidden, true);
  assert.equal(element('question').hidden, true);
  chat.requestRecording();
  assert.equal(dialog.open, false);
  assert.equal(chat.canSend(), false);
  await chat.complete('private transcript', true, signal);
  assert.equal(element('chat-history').children.length, 0);
  assert.deepEqual(calls, []);

  invite.value = `${inviteCode}wrong`;
  await login();
  assert.equal(element('chat-login').hidden, false);
  assert.equal(element('conversation').hidden, true);
  assert.match(element('chat-login-status').textContent, /초대 코드/);

  let verify;
  setReply((url, options) => new Promise(resolve => { verify = () => resolve(send(url, options)); }));
  invite.value = inviteCode;
  const verifying = login();
  assert.equal(invite.disabled, true);
  assert.equal(element('chat-login-button').disabled, true);
  assert.equal(element('question').hidden, true);
  await login();
  assert.equal(calls.length, 2);
  verify();
  await verifying;
  const {url: authUrl, options: authOptions} = calls[1];
  assert.equal(authUrl, authEndpoint);
  assert.equal(authOptions.method, 'POST');
  assert.equal(authOptions.mode, 'cors');
  assert.equal(authOptions.credentials, 'omit');
  assert.equal(authOptions.redirect, 'error');
  assert.equal(new Headers(authOptions.headers).get('Authorization'), `Bearer ${inviteCode}`);
  assert.equal(authOptions.body, undefined);
  assert.equal(invite.value, '');
  assert.equal(element('chat-login').hidden, true);
  assert.equal(element('conversation').hidden, false);
  assert.equal(element('question').hidden, false);
  assert.equal(element('chat-logout').hidden, false);
  assert.equal(dialog.open, false);
  assert.equal(chat.canSend(), false);
  await chat.complete('recorded without consent', true, signal);
  assert.equal(calls.length, 2);

  setReply(send);
  acceptConsent();
  assert.equal(chat.canSend(), true);
  chat.setBusy(true);
  assert.equal(element('chat-logout').disabled, true);
  element('chat-logout').onclick();
  assert.equal(element('conversation').hidden, false);
  await chat.complete('transcribed text', true, signal);
  assert.equal(calls.length, 3);
  const {url, options} = calls[2];
  assert.equal(url, endpoint);
  assert.equal(options.method, 'POST');
  assert.equal(options.mode, 'cors');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${inviteCode}`);
  assert.deepEqual(JSON.parse(options.body), {messages: [{role: 'user', content: 'transcribed text'}]});
  chat.setBusy(false);
  element('chat-logout').onclick();
  assert.equal(invite.value, '');
  assert.equal(dialog.open, false);
  assert.equal(element('chat-history').children.length, 0);
  assert.equal(element('chat-login').hidden, false);
  assert.equal(element('conversation').hidden, true);
  assert.equal(chat.canSend(), false);
  invite.value = inviteCode;
  await login();
  assert.equal(chat.canSend(), false);
  acceptConsent();
  await chat.complete('new session question', true, signal);
  assert.deepEqual(JSON.parse(calls[4].options.body), {messages: [{role: 'user', content: 'new session question'}]});
  const freshChat = setupChat();
  assert.equal(element('chat-login').hidden, false);
  assert.equal(element('question').hidden, true);
  assert.equal(freshChat.canSend(), false);
});

test('pagehide aborts pending verification and replies and prevents late results from restoring a session', async t => {
  const {chat, calls, element, window, invite, acceptConsent, login, setReply} = setup(t, endpoint);
  let resolveReply;
  setReply(() => new Promise(resolve => { resolveReply = resolve; }));
  invite.value = inviteCode;
  const verifying = login();
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(calls[0].options.signal.aborted, true);
  resolveReply(new Response(null, {status: 204}));
  await verifying;
  assert.equal(element('chat-login').hidden, false);
  assert.equal(invite.value, '');

  setReply(() => new Response(null, {status: 204}));
  invite.value = inviteCode;
  await login();
  acceptConsent();
  chat.setBusy(true);
  setReply(() => new Promise(resolve => { resolveReply = resolve; }));
  const answering = chat.complete('private transcript', true, signal);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(calls[2].options.signal.aborted, true);
  resolveReply(Response.json({answer: 'late reply'}));
  assert.equal(await answering, '');
  assert.equal(chat.canSend(), false);
  assert.equal(element('chat-history').children.length, 0);
  assert.equal(element('chat-login').hidden, false);
  assert.equal(element('question').hidden, true);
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
      const {chat, calls, element, dialog} = setup(t, content, location);
      assert.equal(element('chat-local-help').hidden, false);
      assert.equal(element('chat-login').hidden, true);
      assert.equal(element('question').hidden, false);
      chat.requestRecording();
      assert.equal(dialog.open, false);
      assert.equal(chat.canSend(), false);
      await chat.complete('private transcript', true, signal);
      assert.deepEqual(calls, []);
    });
  }
});

test('shows a pending reply only for an authorized request and removes it on failure or abort', async t => {
  const {chat, calls, element, invite, acceptConsent, login, setReply} = setup(t, endpoint);
  const history = element('chat-history');
  const conversation = element('conversation');
  conversation.scrollHeight = 240;
  conversation.scrollTop = 0;
  const pendingReplies = () => history.children.filter(entry => entry.children[1].textContent === '답변 중…');
  const cancelled = new AbortController();
  cancelled.abort();

  await chat.complete('before consent', true, signal);
  setReply(() => new Response(null, {status: 204}));
  invite.value = inviteCode;
  await login();
  acceptConsent();
  await chat.complete('recorded in local mode', false, signal);
  await chat.complete('already cancelled', true, cancelled.signal);
  await chat.complete('x'.repeat(CHAT_MESSAGE_LIMIT + 1), true, signal);
  assert.equal(calls.length, 1);
  assert.equal(pendingReplies().length, 0);

  let resolveReply;
  setReply(() => new Promise(resolve => { resolveReply = resolve; }));
  conversation.scrollTop = 0;
  const failed = chat.complete('request fails', true, signal);
  assert.equal(calls.length, 2);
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

});

test('logs in and sends a question without modern AbortSignal helpers', async t => {
  const {chat, calls, element, invite, acceptConsent, login, setReply} = setup(t, endpoint);
  for (const name of ['any', 'timeout']) {
    const original = Object.getOwnPropertyDescriptor(AbortSignal, name);
    Object.defineProperty(AbortSignal, name, {...original, value: undefined});
    t.after(() => Object.defineProperty(AbortSignal, name, original));
  }
  invite.value = inviteCode;
  setReply(() => new Response(null, {status: 204}));
  await login();
  assert.equal(calls.length, 1, 'login must reach the server');
  assert.equal(element('chat-login').hidden, true);
  acceptConsent();
  setReply(() => Response.json({answer: 'test reply'}));
  assert.equal(await chat.complete('older browser', true, signal), '답변을 받았습니다.');
  assert.equal(calls.length, 2);
});
