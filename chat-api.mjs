import {CHAT_CONTEXT_TURNS, CHAT_MESSAGE_LIMIT} from './core.mjs';

export const MAX_BODY_BYTES = 272 * 1024;
export const DEFAULT_MODEL = 'gpt-4.1-mini';
const MAX_MESSAGES = CHAT_CONTEXT_TURNS * 2 + 1;

export function messagesFrom(body) {
  const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body));
  const messages = data?.messages;
  if (!Array.isArray(messages) || Object.keys(data).length !== 1 ||
      messages.length < 1 || messages.length > MAX_MESSAGES || messages.length % 2 !== 1 ||
      !messages.every((message, index) =>
        message && Object.keys(message).length === 2 &&
        message.role === (index % 2 ? 'assistant' : 'user') &&
        typeof message.content === 'string' && message.content.length <= CHAT_MESSAGE_LIMIT &&
        message.content.trim())) {
    return null;
  }
  return messages;
}

export async function requestAnswer(messages, {apiKey, model = DEFAULT_MODEL, fetchUpstream, signal}) {
  const upstream = await fetchUpstream('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({model, input: messages, store: false, max_output_tokens: 600}),
    redirect: 'error',
    signal
  });
  if (!upstream.ok) {
    void upstream.body?.cancel().catch(() => {});
    throw new Error();
  }
  const data = await upstream.json();
  const answer = Array.isArray(data?.output) ? data.output
    .flatMap(item => Array.isArray(item?.content) ? item.content : [])
    .filter(part => part?.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n').trim() : '';
  if (!answer || answer.length > CHAT_MESSAGE_LIMIT) throw new Error();
  return answer;
}
