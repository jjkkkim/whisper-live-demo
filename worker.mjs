import {MAX_BODY_BYTES, messagesFrom, requestAnswer} from './chat-api.mjs';

const ORIGIN = 'https://jjkkkim.github.io';
const CORS_HEADERS = ['authorization', 'content-type'];
const UNKNOWN_IP = 'missing-client-ip';
const SHARED_CHAT_KEY = 'shared-chat';
const DEADLINE = Symbol('deadline');
const encoder = new TextEncoder();

function validInvite(value) {
  return typeof value === 'string' && value.length >= 24 && !/[^A-Za-z0-9_-]/.test(value);
}

async function authorized(header, secret) {
  const candidate = header?.startsWith('Bearer ') ? header.slice(7) : '';
  if (!validInvite(candidate)) return false;
  const [presented, expected] = await Promise.all([candidate, secret].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))));
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(presented, expected);
  }
  const left = new Uint8Array(presented), right = new Uint8Array(expected);
  let difference = 0;
  for (let i = 0; i < 32; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

async function withinDeadline(ms, run) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(DEADLINE);
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([deadline, run(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}

async function isEmptyBody(body, signal) {
  if (!body) return true;
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once: true});
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return !signal.aborted;
      if (value.byteLength) {
        cancel();
        return false;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function readMessages(body, signal) {
  if (!body) return null;
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, {once: true});
  try {
    const buffer = new Uint8Array(MAX_BODY_BYTES);
    let size = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) return signal.aborted ? null : messagesFrom(buffer.subarray(0, size));
      if (size + value.byteLength > MAX_BODY_BYTES) {
        cancel();
        return 413;
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export function createChatWorker({fetchUpstream = (...args) => fetch(...args), timeoutMs = 20_000} = {}) {
  return {
    async fetch(request, env) {
      const headers = new Headers({'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin'});
      const json = (status, data) => Response.json(data, {status, headers});
      const error = (status, message) => json(status, {error: message});
      if (request.headers.get('Origin') !== ORIGIN) return error(403, '허용되지 않은 출처입니다.');
      headers.set('Access-Control-Allow-Origin', ORIGIN);
      const url = new URL(request.url);
      const auth = url.href === `${url.origin}/api/auth`;
      if (!auth && url.href !== `${url.origin}/api/chat`) return error(404, '요청 주소를 찾을 수 없습니다.');
      if (request.method === 'OPTIONS') {
        headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
        const requested = request.headers.get('Access-Control-Request-Headers');
        if (request.headers.get('Access-Control-Request-Method') !== 'POST' ||
            (requested && !requested.split(',').every(name => CORS_HEADERS.includes(name.trim().toLowerCase())))) {
          return error(403, '허용되지 않은 사전 요청입니다.');
        }
        headers.set('Access-Control-Allow-Methods', 'POST');
        headers.set('Access-Control-Allow-Headers', CORS_HEADERS.join(', '));
        return new Response(null, {status: 204, headers});
      }
      if (request.method !== 'POST') {
        headers.set('Allow', 'POST, OPTIONS');
        return error(405, '지원하지 않는 요청 방식입니다.');
      }

      const {WHISPER_INVITE_CODE: secret, OPENAI_API_KEY: configuredKey, INVITE_LIMIT, CHAT_LIMIT} = env;
      const apiKey = typeof configuredKey === 'string' && configuredKey.trim();
      const unavailable = () => error(503, 'AI 답변 서비스를 사용할 수 없습니다.');
      const limited = () => error(429, '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
      if (!validInvite(secret) || typeof INVITE_LIMIT?.limit !== 'function' ||
          (!auth && (!apiKey || typeof CHAT_LIMIT?.limit !== 'function'))) return unavailable();
      try {
        // Cloudflare supplies this header. All requests without it share a fallback bucket.
        const ip = request.headers.get('CF-Connecting-IP');
        const key = ip && /^[0-9a-f:.]{1,45}$/i.test(ip) ? ip : UNKNOWN_IP;
        if ((await INVITE_LIMIT.limit({key})).success !== true) return limited();
        if (!await authorized(request.headers.get('Authorization'), secret)) {
          return error(401, '초대 코드를 확인해 주세요.');
        }
        if (auth) {
          // An empty HTTP POST can still expose a stream in workerd.
          const empty = await withinDeadline(10_000, signal => isEmptyBody(request.body, signal));
          return empty ? new Response(null, {status: 204, headers}) :
            error(400, '로그인 요청 형식을 확인해 주세요.');
        }
        if ((await CHAT_LIMIT.limit({key: SHARED_CHAT_KEY})).success !== true) return limited();
      } catch {
        return unavailable();
      }

      if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return error(415, 'JSON 요청만 보낼 수 있습니다.');
      }
      const tooLarge = () => error(413, '요청 텍스트가 너무 깁니다.');
      if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return tooLarge();
      let messages;
      try {
        messages = await withinDeadline(10_000, signal => readMessages(request.body, signal));
      } catch (cause) {
        if (cause === DEADLINE) return error(408, '요청 시간이 초과됐습니다.');
      }
      if (messages === 413) return tooLarge();
      if (!messages) return error(400, '대화 텍스트 형식을 확인해 주세요.');

      try {
        const answer = await withinDeadline(timeoutMs, signal => requestAnswer(messages, {
          apiKey, fetchUpstream, signal
        }));
        return json(200, {answer});
      } catch (cause) {
        if (cause === DEADLINE) return error(504, '응답 시간이 초과됐습니다. 다시 시도해 주세요.');
        return error(502, 'AI 답변을 받지 못했습니다. 다시 시도해 주세요.');
      }
    }
  };
}

export default createChatWorker();
