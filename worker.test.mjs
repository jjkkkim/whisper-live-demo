import assert from 'node:assert/strict';
import {test} from 'node:test';

const origin = 'https://jjkkkim.github.io';
const url = 'https://worker.example.workers.dev/api/chat';
const authUrl = 'https://worker.example.workers.dev/api/auth';
const invite = 'fake-test-invite_1234567890';
const apiKey = 'fake-upstream-key';
const messages = [{role: 'user', content: 'hello'}];
const output = () => Response.json({output: [{content: [{type: 'output_text', text: 'answer'}]}]});

async function setup(options) {
  const {createChatWorker} = await import('./worker.mjs');
  const calls = [], limits = [];
  const limiter = name => ({async limit({key}) { limits.push([name, key]); return {success: true}; }});
  const env = {
    WHISPER_INVITE_CODE: invite, OPENAI_API_KEY: apiKey,
    INVITE_LIMIT: limiter('invite'), CHAT_LIMIT: limiter('chat')
  };
  const worker = createChatWorker({fetchUpstream: async (url, options) => {
    calls.push({url, options});
    return output();
  }, ...options});
  const send = ({headers, target = url, ...options} = {}) => worker.fetch(new Request(target, {
    method: 'POST', body: JSON.stringify({messages}), ...options,
    headers: {Origin: origin, 'Content-Type': 'application/json', Authorization: `Bearer ${invite}`, ...headers}
  }), env);
  const preflight = (overrides = {}, target = url) => worker.fetch(new Request(target, {
    method: 'OPTIONS', headers: {Origin: origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization, content-type', ...overrides}
  }), env);
  return {send, preflight, env, calls, limits};
}

test('Worker allows only the exact route and Pages origin, with a strict POST preflight', async () => {
  const {send, preflight, limits, calls} = await setup();
  const response = await preflight();
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.match(response.headers.get('Access-Control-Allow-Headers'), /authorization/i);
  assert.match(response.headers.get('Vary'), /origin/i);
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
  for (const badOrigin of ['', 'null', `${origin}.example`, `${origin}/whisper-live-demo`]) {
    for (const denied of [await preflight({Origin: badOrigin}), await send({headers: {Origin: badOrigin}})]) {
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
    }
  }
  assert.equal((await preflight({'Access-Control-Request-Method': 'GET'})).status, 403);
  assert.equal((await preflight({'Access-Control-Request-Headers': 'authorization, x-extra'})).status, 403);
  assert.equal((await preflight({}, `${url}?x=1`)).status, 404);
  assert.equal((await send({target: `${url}/`})).status, 404);
  assert.equal((await send({method: 'GET', body: undefined})).status, 405);
  assert.deepEqual(limits, []);
  assert.deepEqual(calls, []);
});

test('Worker auth verifies the invite with the same origin and IP boundary, without spending chat quota', async () => {
  const {send, preflight, calls, limits, env} = await setup();
  const headers = {'CF-Connecting-IP': '203.0.113.5', 'X-Forwarded-For': '203.0.113.99'};
  const auth = options => send({target: authUrl, body: undefined, headers, ...options});
  assert.equal((await preflight({'Access-Control-Request-Headers': 'authorization'}, authUrl)).status, 204);
  assert.equal((await preflight({'Access-Control-Request-Headers': 'x-extra'}, authUrl)).status, 403);
  assert.equal((await preflight({}, `${authUrl}?x=1`)).status, 404);
  for (const target of [`${authUrl}/`, `${authUrl}?`, `${authUrl}#x`, authUrl.replace('/auth', '/%61uth')]) {
    assert.equal((await auth({target})).status, 404);
  }
  const denied = await auth({headers: {Origin: `${origin}.example`}});
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await auth({method: 'GET'})).status, 405);
  assert.deepEqual(limits, []);

  assert.equal((await auth({headers: {...headers, Authorization: `Bearer ${invite}x`}})).status, 401);
  assert.equal((await auth({headers: {...headers, Authorization: ''}})).status, 401);
  delete env.OPENAI_API_KEY;
  delete env.CHAT_LIMIT;
  const verified = await auth();
  assert.equal(verified.status, 204);
  assert.equal(verified.headers.get('Cache-Control'), 'no-store');
  assert.equal(verified.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(await verified.text(), '');
  assert.equal((await auth({body: 'unexpected payload'})).status, 400);
  assert.deepEqual(limits, Array.from({length: 4}, () => ['invite', '203.0.113.5']));

  env.INVITE_LIMIT = {limit: async () => ({success: false})};
  assert.equal((await auth()).status, 429);
  env.INVITE_LIMIT = {limit: async () => { throw new Error(invite); }};
  const unavailable = await auth();
  assert.equal(unavailable.status, 503);
  assert.ok(!(await unavailable.text()).includes(invite));
  delete env.INVITE_LIMIT;
  assert.equal((await auth()).status, 503);
  assert.deepEqual(calls, []);
});

test('Worker auth accepts a bodyless HTTP POST represented as an empty stream', async () => {
  const {send, calls} = await setup();
  const body = new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array(0));
    controller.close();
  }});
  const response = await send({target: authUrl, body, duplex: 'half'});
  assert.equal(response.status, 204);
  assert.deepEqual(calls, []);
});

test('Worker limits attempts by trusted IP and shares one authenticated limiter key', async () => {
  const {send, calls, limits, env} = await setup();
  const headers = {'CF-Connecting-IP': '203.0.113.5', 'X-Forwarded-For': '203.0.113.99'};
  assert.equal((await send({headers: {...headers, Authorization: `Bearer ${invite.slice(0, -1)}x`}})).status, 401);
  assert.equal((await send({headers: {...headers, Authorization: ''}})).status, 401);
  assert.deepEqual(limits, [['invite', '203.0.113.5'], ['invite', '203.0.113.5']]);
  assert.deepEqual(calls, []);
  const response = await send({headers});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), {answer: 'answer'});
  assert.equal((await send({headers: {'CF-Connecting-IP': '2001:db8::5'}})).status, 200);
  assert.equal(limits[4][1], '2001:db8::5');
  assert.deepEqual(limits[3], limits[5]);
  assert.equal(limits[3][0], 'chat');
  assert.equal(limits[3][1].includes(invite), false);
  for (const value of ['203.0.113.1', '203.0.113.2']) {
    assert.equal((await send({headers: {'X-Forwarded-For': value, 'X-Real-IP': value, Authorization: ''}})).status, 401);
  }
  assert.equal(limits[6][1], limits[7][1]);
  assert.ok(!['203.0.113.1', '203.0.113.2'].includes(limits[6][1]));
  const {url: upstreamUrl, options} = calls[0];
  assert.equal(upstreamUrl, 'https://api.openai.com/v1/responses');
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${apiKey}`);
  assert.deepEqual(JSON.parse(options.body), {model: 'gpt-4.1-mini', input: messages, store: false, max_output_tokens: 600});
  const inviteLimit = env.INVITE_LIMIT;
  env.INVITE_LIMIT = {limit: async () => ({success: false})};
  assert.equal((await send()).status, 429);
  assert.equal(limits.length, 8);
  env.INVITE_LIMIT = inviteLimit;
  env.CHAT_LIMIT = {limit: async () => ({success: false})};
  assert.equal((await send()).status, 429);
  assert.equal(calls.length, 2);
});

test('Worker fails closed on missing or invalid configuration and limiter failures', async () => {
  const {env, send, calls} = await setup();
  for (const [name, values] of Object.entries({
    WHISPER_INVITE_CODE: [undefined, 'short', 'a'.repeat(24) + '+', invite + '\n'],
    OPENAI_API_KEY: [undefined, '  '], INVITE_LIMIT: [undefined, {}], CHAT_LIMIT: [undefined, {}]
  })) {
    const previous = env[name];
    for (const value of values) {
      env[name] = value;
      assert.equal((await send()).status, 503, name);
    }
    env[name] = previous;
  }
  env.CHAT_LIMIT = {limit: async () => { throw new Error(apiKey); }};
  const response = await send();
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes(apiKey));
  assert.deepEqual(calls, []);
});

test('Worker rejects oversized streams, non-JSON, and invalid message payloads before upstream', async () => {
  const {send, calls} = await setup();
  assert.equal((await send({headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await send({headers: {'Content-Length': '300000'}})).status, 413);
  const body = new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array(150_000));
    controller.enqueue(new Uint8Array(150_000));
    controller.close();
  }});
  assert.equal((await send({body, duplex: 'half'})).status, 413);
  for (const invalid of ['{', ...[
    {messages, audio: 'mic'}, {messages: [{role: 'assistant', content: 'x'}]},
    {messages: [{role: 'user', content: 'x'.repeat(4001)}]}, {messages: [...Array.from({length: 6}, () =>
      [messages[0], {role: 'assistant', content: 'a'}]).flat(), messages[0]]}
  ].map(data => JSON.stringify(data))]) {
    assert.equal((await send({body: invalid})).status, 400);
  }
  assert.deepEqual(calls, []);
});

test('Worker times out a stalled response body and hides upstream errors', async () => {
  const stalled = new ReadableStream();
  let signal;
  const {send} = await setup({timeoutMs: 25, fetchUpstream: async (_url, options) => {
    signal = options.signal;
    return new Response(stalled);
  }});
  assert.equal((await send()).status, 504);
  assert.equal(signal.aborted, true);
  for (const fetchUpstream of [async () => new Response(apiKey + invite, {status: 401}),
    async () => { throw new Error(apiKey + invite); }, async () => Response.json({output_text: apiKey})]) {
    const {send} = await setup({fetchUpstream});
    const response = await send();
    assert.equal(response.status, 502);
    assert.deepEqual(Object.keys(await response.clone().json()), ['error']);
    assert.doesNotMatch(await response.text(), new RegExp(`${apiKey}|${invite}`));
  }
});
