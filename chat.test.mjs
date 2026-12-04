import assert from 'node:assert/strict';
import {request} from 'node:http';
import {test} from 'node:test';

const key = 'test-only-secret';
const user = content => ({role: 'user', content});
const assistant = content => ({role: 'assistant', content});
const output = text => Response.json({
  output: [{type: 'message', content: [{type: 'output_text', text}]}]
});

async function serve(t, options) {
  const {startLocalServer} = await import('./server.mjs');
  const server = await startLocalServer({port: 0, apiKey: key, ...options});
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  assert.equal(server.address().address, '127.0.0.1');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (data, overrides = {}) => fetch(origin + '/api/chat', {
    method: 'POST',
    body: JSON.stringify(data),
    ...overrides,
    headers: {'Content-Type': 'application/json', Origin: origin, ...overrides.headers}
  });
  return {origin, post};
}

test('serves one integrated voice conversation screen', async t => {
  const {origin} = await serve(t, {fetchUpstream: () => assert.fail('unexpected upstream call')});
  const response = await fetch(origin + '/index.html');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Whisper-Local-Chat'), '1');
  const html = await response.text();
  for (const id of ['start', 'cancel', 'language', 'status', 'chat-consent-dialog', 'chat-history']) {
    assert.equal(html.split(`id="${id}"`).length, 2, id);
  }
  assert.doesNotMatch(html, /id="(?:mode-[^"]+|mic-panel|file-panel|chat-panel|chat-draft|chat-send|chat-consent)"/);
  assert.ok(html.indexOf('id="chat-history"') < html.indexOf('id="start"'), 'conversation precedes the microphone');
});

test('sends contextual text to the official Responses endpoint and extracts only output_text', async t => {
  const calls = [];
  const {post} = await serve(t, {fetchUpstream: async (url, options) => {
    calls.push({url, ...options, body: JSON.parse(options.body)});
    return Response.json({
      output_text: 'SDK-only field',
      output: [
        {type: 'reasoning'},
        {type: 'message', content: [{type: 'output_text', text: '첫 줄'}, {type: 'refusal', refusal: 'skip'}]},
        {type: 'message', content: [{type: 'output_text', text: '둘째 줄'}]}
      ]
    });
  }});
  const messages = [user('서울 여행'), assistant('경복궁을 추천해요.'), user('거기서 가까운 곳은?')];
  const response = await post({messages});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {answer: '첫 줄\n둘째 줄'});
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, 'https://api.openai.com/v1/responses');
  assert.equal(call.method, 'POST');
  assert.equal(new Headers(call.headers).get('authorization'), 'Bearer ' + key);
  assert.equal(call.body.model, 'gpt-4.1-mini');
  assert.equal(call.body.store, false);
  assert.equal(call.body.tools, undefined);
  assert.deepEqual(call.body.input, messages);
});

test('serves only the exact runtime allowlist and rejects other hosts and methods', async t => {
  const {origin} = await serve(t, {fetchUpstream: () => assert.fail('unexpected upstream call')});
  const paths = ['/', '/index.html', '/style.css', '/app.mjs', '/chat.mjs', '/asr.mjs', '/core.mjs', '/mic.mjs'];
  for (const path of paths) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.ok((await response.text()).length, path);
  }
  const head = await fetch(origin + '/index.html', {method: 'HEAD'});
  assert.equal(head.headers.get('x-whisper-local-chat'), '1');
  assert.equal(await head.text(), '');
  for (const path of ['/README.md', '/file.mjs', '/server.mjs', '/.git/config', '/.env', '/%69ndex.html', '/index.html?x=1', '//index.html']) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  assert.equal((await fetch(origin + '/api/chat')).status, 405);
  assert.equal((await fetch(origin + '/index.html', {method: 'POST'})).status, 405);
  const rawStatus = (path, headers) => new Promise((resolve, reject) => {
    const req = request(new URL(origin), {path, headers}, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await rawStatus('/', {Host: 'untrusted.example'}), 403);
  assert.equal(await rawStatus('/bad/../index.html'), 404);
});

test('rejects bad origins, malformed JSON, invalid message shapes and oversized requests before upstream', async t => {
  let calls = 0;
  const {origin, post} = await serve(t, {fetchUpstream: async () => {calls++; return output('answer');}});
  const valid = {messages: [user('hello')]};
  for (const Origin of ['https://example.org', 'null', origin.replace('127.0.0.1', 'localhost')]) {
    assert.equal((await post(valid, {headers: {Origin}})).status, 403);
  }
  const noOrigin = await fetch(origin + '/api/chat', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(valid)
  });
  assert.equal(noOrigin.status, 403);
  assert.equal((await post(valid, {headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await post(valid, {body: '{'})).status, 400);
  assert.equal((await post(valid, {body: JSON.stringify(user('x'.repeat(300_000)))})).status, 413);
  const chunks = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(150_000));
      controller.enqueue(new Uint8Array(150_000));
      controller.close();
    }
  });
  assert.equal((await post(valid, {body: chunks, duplex: 'half'})).status, 413);
  for (const data of [
    null, [], {messages: []}, {messages: [user('  ')]}, {messages: [assistant('x')]},
    {messages: [user('x'), assistant('x')]}, {messages: [{role: 'system', content: 'x'}]},
    {messages: [user(['audio'])]}, {messages: [user('x'.repeat(4001))]},
    {messages: [user('x')], audio: 'x'}, {messages: [{...user('x'), extra: true}]},
    {messages: [...Array.from({length: 6}, () => [user('u'), assistant('a')]).flat(), user('u')]}
  ]) {
    assert.equal((await post(data)).status, 400, JSON.stringify(data).slice(0, 120));
  }
  assert.equal(calls, 0);
});

test('uses the configured model and returns a safe error for an upstream failure or missing text', async t => {
  const {post} = await serve(t, {model: 'test-model', fetchUpstream: async (_url, options) => {
    assert.equal(JSON.parse(options.body).model, 'test-model');
    const input = JSON.parse(options.body).input[0].content;
    if (input === 'http') return new Response(key, {status: 401});
    if (input === 'throw') throw new Error(key);
    return Response.json({output: [{type: 'message', content: [{type: 'refusal', refusal: key}]}]});
  }});
  for (const input of ['http', 'throw', 'empty']) {
    const response = await post({messages: [user(input)]});
    assert.equal(response.status, 502);
    const text = await response.text();
    assert.ok(!text.includes(key));
    assert.deepEqual(Object.keys(JSON.parse(text)), ['error']);
  }
});

test('reports missing server-side configuration without invoking upstream', async t => {
  const {post} = await serve(t, {apiKey: '', fetchUpstream: () => assert.fail('unexpected upstream call')});
  const response = await post({messages: [user('hello')]});
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /OPENAI_API_KEY/);
});

test('times out stalled upstream work', async t => {
  let signal;
  const {post} = await serve(t, {timeoutMs: 30, fetchUpstream: (_url, options) => {
    signal = options.signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  }});
  assert.equal((await post({messages: [user('hello')]})).status, 504);
  assert.equal(signal.aborted, true);
});

async function exerciseVoiceConversation(t, mode) {
  const isPublic = mode === 'public', hasBackend = mode !== 'local-only';
  const elements = new Map(), requests = [], spoken = [];
  const endpoint = 'https://worker.example.workers.dev';
  class Element {
    children = [];
    parentElement = null;
    textContent = '';
    value = '';
    dataset = {};
    hidden = false;
    open = false;
    style = {setProperty() {}};
    appendChild(child) { this.children.push(child); return child; }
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
    prepend(child) { this.children.unshift(child); }
    setAttribute() {}
    replaceChildren() { this.children = []; }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
    pressEscape() {
      const event = new Event('cancel', {cancelable: true});
      this.oncancel?.(event);
      if (!event.defaultPrevented) this.close();
    }
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  element('conversation').append(element('chat-history'));
  let worker, mic, stopped = 0, terminated = 0, audioContexts = 0, micRequests = 0, resolveFirstReply;
  const inferences = [];
  const track = {stop() { stopped++; }};
  const globals = {
    document: {
      getElementById: element, createElement: () => new Element(),
      querySelector: () => ({content: `${endpoint}/api/chat`})
    },
    window: Object.assign(new EventTarget(), {
      location: new URL(isPublic ? 'https://jjkkkim.github.io/whisper-live-demo/' : 'http://127.0.0.1:8080/'),
      speechSynthesis: {speak: utterance => spoken.push(utterance.text), cancel() {}},
      SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
    }),
    navigator: {mediaDevices: {getUserMedia: async () => {
      micRequests++;
      return {getTracks: () => [track]};
    }}},
    AudioContext: class {
      constructor() { audioContexts++; }
      audioWorklet = {addModule: async () => {}};
      resume = async () => {};
      close = async () => {};
      createGain() { return {gain: {}, connect() {}}; }
      createMediaStreamSource() { return this; }
      connect(node) { return node; }
    },
    AudioWorkletNode: class {
      constructor() { mic = this; }
      port = {};
      connect(node) { return node; }
      disconnect() {}
    },
    Worker: class {
      constructor() { worker = this; }
      postMessage({type}) {
        if (type === 'load') this.emit('ready');
        if (type === 'infer') inferences.push(type);
      }
      terminate() { terminated++; }
      emit(type, text) { this.onmessage({data: {type, text}}); }
    },
    fetch: async (url, options) => {
      if (options.method === 'HEAD') {
        return new Response(null, {headers: {'X-Whisper-Local-Chat': hasBackend ? '1' : '0'}});
      }
      if (isPublic && url === `${endpoint}/api/auth`) return new Response(null, {status: 204});
      assert.equal(url, isPublic ? `${endpoint}/api/chat` : '/api/chat');
      requests.push(JSON.parse(options.body));
      if (requests.length === 1) return new Promise(resolve => { resolveFirstReply = resolve; });
      return Response.json({answer: '답변 ' + requests.length});
    }
  };
  t.after(() => globals.window.dispatchEvent(new Event('pagehide')));
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const talk = async () => {
    element('start').onclick();
    await tick();
  };
  const feed = (count, speech = false) => {
    for (let n = 0; n < count; n++) {
      const frame = Float32Array.from({length: 1600}, (_, i) => speech
        ? .06 * Math.sin(i * .09) * (.7 + .3 * Math.cos(i * .013))
        : .001 * Math.sin(i * .11));
      mic.port.onmessage?.({data: frame});
    }
  };

  const dialog = element('chat-consent-dialog');
  const login = async () => {
    element('chat-invite').value = 'test-only-invite-code_123456';
    await element('chat-login-form').onsubmit(new Event('submit', {cancelable: true}));
    assert.equal(element('chat-login').hidden, true);
    assert.equal(dialog.open, false);
  };
  const assertNoCapture = () => {
    assert.equal(audioContexts, 0);
    assert.equal(micRequests, 0);
    assert.equal(worker, undefined);
    assert.equal(requests.length, 0);
  };

  await import(`./app.mjs?${mode}`);
  await tick();
  if (isPublic) {
    await talk();
    assert.equal(dialog.open, false);
    assertNoCapture();
    await login();
  }
  await talk();
  if (!hasBackend) {
    assert.equal(dialog.open, false);
    assert.equal(micRequests, 1);
    feed(3, true);
    feed(20);
    worker.emit('text', '로컬 전사 내용');
    await tick();
    assert.deepEqual(requests, []);
    assert.deepEqual(element('chat-history').children[0].children.map(child => child.textContent),
      ['로컬 전사', '로컬 전사 내용']);
    return;
  }
  assert.equal(dialog.open, true);
  assertNoCapture();
  element('chat-consent-cancel').onclick();
  await tick();
  assert.equal(dialog.open, false);
  assertNoCapture();

  await talk();
  assert.equal(dialog.open, true);
  dialog.pressEscape();
  await tick();
  assert.equal(dialog.open, false);
  assertNoCapture();

  await talk();
  assert.equal(dialog.open, true);
  element('chat-consent-accept').onclick();
  assert.equal(audioContexts, 1, 'AudioContext must be created in the accept click handler');
  assert.equal(dialog.open, false);
  await tick();
  assert.equal(micRequests, 1);
  feed(8, true);
  feed(9);
  assert.equal(stopped, 0);
  assert.equal(inferences.length, 1);
  feed(7, true);
  feed(19);
  assert.equal(stopped, 0);
  assert.equal(requests.length, 0);
  feed(1);
  assert.equal(stopped, 1);
  assert.equal(requests.length, 0);
  worker.emit('text', '첫 번째');
  assert.equal(requests.length, 0);
  assert.equal(inferences.length, 2);
  worker.emit('text', '질문');
  assert.deepEqual(requests, [{messages: [user('첫 번째 질문')]}]);
  assert.equal(element('start').disabled, true);
  assert.equal(element('chat-logout').disabled, true);
  const pending = element('chat-history').children.at(-1);
  assert.match(pending.className, /\bchat-message-assistant\b/);
  assert.deepEqual(pending.children.slice(1).map(child => child.textContent), ['답변 중…']);
  const previousMic = mic;
  await talk();
  assert.equal(mic, previousMic);
  resolveFirstReply(Response.json({answer: '답변 1'}));
  await tick();
  assert.ok(!element('chat-history').children.includes(pending));
  assert.deepEqual(spoken, []);
  element('chat-history').children.at(-1).children.at(-1).onclick();
  assert.deepEqual(spoken, ['답변 1']);

  await talk();
  assert.equal(dialog.open, false);
  feed(60);
  assert.equal(stopped, 2);
  assert.equal(inferences.length, 2);
  assert.equal(requests.length, 1);

  await talk();
  assert.equal(dialog.open, false);
  feed(6, true);
  feed(20);
  worker.emit('text', '후속 질문');
  await tick();
  assert.deepEqual(requests[1], {messages: [user('첫 번째 질문'), assistant('답변 1'), user('후속 질문')]});

  await talk();
  feed(6, true);
  feed(20);
  const cancelledWorker = worker;
  element('cancel').onclick();
  await talk();
  feed(6, true);
  feed(20);
  cancelledWorker.emit('text', '취소한 질문');
  assert.equal(requests.length, 2);
  worker.emit('text', '새 질문');
  await tick();
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].messages.at(-1), user('새 질문'));

  if (isPublic) {
    element('chat-logout').onclick();
    assert.equal(element('chat-login').hidden, false);
    assert.equal(element('chat-history').children.length, 0);
    await login();
    const beforeConsent = {audioContexts, micRequests};
    await talk();
    assert.equal(dialog.open, true);
    assert.deepEqual({audioContexts, micRequests}, beforeConsent);
    element('chat-consent-accept').onclick();
    await tick();
    const beforeHide = {stopped, terminated};
    assert.equal(element('chat-logout').disabled, true);
    window.dispatchEvent(new Event('pagehide'));
    assert.equal(stopped, beforeHide.stopped + 1);
    assert.equal(terminated, beforeHide.terminated + 1);
    assert.equal(mic.port.onmessage, null);
    assert.equal(element('chat-history').children.length, 0);
    assert.equal(element('chat-login').hidden, false);
    await talk();
    assert.equal(element('studio').dataset.state, 'idle');
    await login();
  } else {
    window.dispatchEvent(new Event('pagehide'));
  }

  const beforeConsent = {audioContexts, micRequests};
  await talk();
  assert.equal(dialog.open, true);
  assert.deepEqual({audioContexts, micRequests}, beforeConsent);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(dialog.open, false);
}

test('speech followed by sustained silence sends all final segments once and keeps context',
  t => exerciseVoiceConversation(t, 'local-chat'));

test('public recording requires login and pagehide tears down an active microphone session',
  t => exerciseVoiceConversation(t, 'public'));

test('no local chat backend records and transcribes without a consent dialog',
  t => exerciseVoiceConversation(t, 'local-only'));
