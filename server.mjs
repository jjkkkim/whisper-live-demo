import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {DEFAULT_MODEL, MAX_BODY_BYTES, messagesFrom, requestAnswer} from './chat-api.mjs';

const HOST = '127.0.0.1';
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/chat.mjs', ['chat.mjs', 'text/javascript']],
  ['/asr.mjs', ['asr.mjs', 'text/javascript']],
  ['/core.mjs', ['core.mjs', 'text/javascript']],
  ['/mic.mjs', ['mic.mjs', 'text/javascript']]
]);

function json(res, status, body) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(body));
}

function rejectRequest(req, res, status, error) {
  res.setHeader('Connection', 'close');
  req.resume();
  json(res, status, {error});
}

async function handleChat(req, res, origin, {apiKey, model, fetchUpstream, timeoutMs}) {
  if (req.headers.origin !== origin) {
    return rejectRequest(req, res, 403, '같은 로컬 주소에서만 요청할 수 있습니다.');
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return rejectRequest(req, res, 415, 'JSON 요청만 보낼 수 있습니다.');
  }
  const tooLarge = () => rejectRequest(req, res, 413, '요청 텍스트가 너무 깁니다.');
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return tooLarge();
  const chunks = [];
  let bytes = 0;
  let messages;
  try {
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) return tooLarge();
      chunks.push(chunk);
    }
    messages = messagesFrom(Buffer.concat(chunks, bytes));
  } catch {
    if (res.destroyed) return;
  }
  if (!messages) return json(res, 400, {error: '대화 텍스트 형식을 확인해 주세요.'});
  if (!apiKey) return json(res, 503, {error: '로컬 서버에 OPENAI_API_KEY를 설정하고 다시 시작해 주세요.'});

  const timeout = AbortSignal.timeout(timeoutMs);
  const disconnect = new AbortController();
  const abortOnClose = () => disconnect.abort();
  res.once('close', abortOnClose);
  try {
    const answer = await requestAnswer(messages, {
      apiKey, model, fetchUpstream,
      signal: AbortSignal.any([timeout, disconnect.signal])
    });
    if (!res.destroyed) json(res, 200, {answer});
  } catch {
    if (res.destroyed) return;
    if (timeout.aborted) return json(res, 504, {error: '응답 시간이 초과됐습니다. 다시 시도해 주세요.'});
    json(res, 502, {error: 'OpenAI 응답을 받지 못했습니다. 로컬 서버의 API 설정을 확인하고 다시 시도해 주세요.'});
  } finally {
    res.off('close', abortOnClose);
  }
}

export async function startLocalServer({
  port = 8080,
  apiKey = process.env.OPENAI_API_KEY?.trim(),
  model = process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL,
  fetchUpstream = globalThis.fetch,
  timeoutMs = 20_000
} = {}) {
  const server = createServer({
    headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000
  }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const host = `${HOST}:${server.address().port}`;
      if (req.headers.host !== host) return rejectRequest(req, res, 403, '로컬 서버 주소를 사용해 주세요.');
      const chat = req.url === '/api/chat';
      const asset = assets.get(req.url);
      if (!chat && !asset) return rejectRequest(req, res, 404, '페이지를 찾을 수 없습니다.');
      const methodAllowed = chat ? req.method === 'POST' : ['GET', 'HEAD'].includes(req.method);
      if (!methodAllowed) {
        res.setHeader('Allow', chat ? 'POST' : 'GET, HEAD');
        return rejectRequest(req, res, 405, '지원하지 않는 요청 방식입니다.');
      }
      if (chat) return await handleChat(req, res, `http://${host}`, {apiKey, model, fetchUpstream, timeoutMs});
      const [file, type] = asset;
      const body = await readFile(new URL(file, import.meta.url));
      if (file === 'index.html' && apiKey) res.setHeader('X-Whisper-Local-Chat', '1');
      res.writeHead(200, {'Content-Type': `${type}; charset=utf-8`, 'Content-Length': body.length});
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      rejectRequest(req, res, 500, '로컬 서버에서 요청을 처리하지 못했습니다.');
    }
  });
  server.listen(port, HOST);
  await once(server, 'listening');
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = await startLocalServer();
    console.log(`Whisper Studio  http://${HOST}:${server.address().port}/`);
  } catch {
    console.error('로컬 서버를 시작하지 못했습니다. 8080 포트가 사용 중인지 확인해 주세요.');
    process.exitCode = 1;
  }
}
