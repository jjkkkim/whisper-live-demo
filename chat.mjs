import {CHAT_CONTEXT_TURNS, CHAT_MESSAGE_LIMIT} from './core.mjs';

export function setupChat() {
  const $ = id => document.getElementById(id);
  const history = $('chat-history'), consent = $('chat-consent');
  const conversation = history.parentElement;
  const invite = $('chat-invite');
  const configured = document.querySelector?.('meta[name="whisper-chat-endpoint"]')?.content ?? '';
  const workerUrl = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2}workers\.dev\/api\/chat$/;
  const endpoint = window.location.origin === 'https://jjkkkim.github.io' &&
    configured.match(workerUrl)?.[0] === configured ? configured : '';
  const messages = [];
  const synth = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;
  let available = false, busy = false;

  function pauseSpeech() {
    synth?.cancel();
  }

  function setBusy(value) {
    busy = value;
    consent.disabled = busy || !available || (Boolean(endpoint) && !hasInvite());
    if (endpoint) invite.disabled = busy;
  }

  function hasInvite() {
    return invite.value.length >= 24 && !/[^A-Za-z0-9_-]/.test(invite.value);
  }

  function canSend() {
    return available && consent.checked && (!endpoint || hasInvite());
  }

  function showChat() {
    $('chat-local-help').hidden = available;
    $('chat-consent-row').hidden = !available;
    setBusy(busy);
  }

  async function detectServer() {
    const {protocol, hostname} = window.location;
    if (protocol !== 'http:' || hostname !== '127.0.0.1') return;
    try {
      const response = await fetch('./index.html', {
        method: 'HEAD', cache: 'no-store', mode: 'same-origin', signal: AbortSignal.timeout(3000)
      });
      available = response.ok && response.headers.get('X-Whisper-Local-Chat') === '1';
    } catch {
      return;
    }
    showChat();
  }

  function addMessage(label, content, role, pending = false) {
    const entry = document.createElement('article');
    entry.className = `chat-message chat-message-${role}${pending ? ' chat-message-pending' : ''}`;
    const heading = document.createElement('h3');
    heading.textContent = label;
    const text = document.createElement('p');
    text.textContent = content;
    entry.append(heading, text);
    if (role === 'assistant' && !pending && synth && Utterance) {
      const read = document.createElement('button');
      read.type = 'button';
      read.textContent = '읽어주기';
      read.onclick = () => {
        if (busy) return;
        pauseSpeech();
        const utterance = new Utterance(content);
        utterance.lang = /[가-힣]/.test(content) ? 'ko-KR' : 'en-US';
        synth.speak(utterance);
      };
      entry.append(read);
    }
    history.append(entry);
    conversation.scrollTop = conversation.scrollHeight;
    return entry;
  }

  async function complete(content, send, signal) {
    send = send && canSend() && !signal.aborted;
    addMessage(send ? '내 질문' : '로컬 전사', content, 'user');
    if (!send) return '전사를 완료했습니다.';
    if (content.length > CHAT_MESSAGE_LIMIT) return '질문이 너무 깁니다. 짧게 나누어 말해 주세요.';

    const message = {role: 'user', content};
    let requestSignal, pending, data;
    const clearPending = () => pending?.remove();
    try {
      requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      pending = addMessage('AI 답변', '답변 중…', 'assistant', true);
      requestSignal.addEventListener('abort', clearPending, {once: true});
      const headers = {'Content-Type': 'application/json'};
      if (endpoint) headers.Authorization = `Bearer ${invite.value}`;
      const response = await fetch(endpoint || '/api/chat', {
        method: 'POST',
        mode: endpoint ? 'cors' : 'same-origin',
        ...(endpoint && {credentials: 'omit', redirect: 'error'}),
        headers,
        body: JSON.stringify({messages: [...messages, message]}),
        signal: requestSignal
      });
      data = await response.json();
      if (signal.aborted) return '';
      if (!response.ok) return data.error || '질문을 보내지 못했습니다.';
      if (typeof data.answer !== 'string' || !data.answer.trim()) throw new Error();
    } catch {
      return endpoint ? 'AI 답변을 받지 못했습니다. 다시 시도해 주세요.' :
        'AI 답변을 받지 못했습니다. 로컬 서버를 확인한 뒤 다시 말해 주세요.';
    } finally {
      requestSignal?.removeEventListener('abort', clearPending);
      clearPending();
    }
    addMessage('AI 답변', data.answer, 'assistant');
    messages.push(message, {role: 'assistant', content: data.answer});
    if (messages.length > CHAT_CONTEXT_TURNS * 2) messages.splice(0, 2);
    return '답변을 받았습니다.';
  }

  consent.checked = false;
  if (endpoint) {
    const resetConsent = () => {
      consent.checked = false;
      messages.length = 0;
      setBusy(busy);
    };
    invite.value = '';
    invite.oninput = resetConsent;
    window.addEventListener('pagehide', () => {
      invite.value = '';
      resetConsent();
    });
    $('chat-invite-row').hidden = false;
    available = true;
    showChat();
  } else {
    setBusy(false);
    void detectServer();
  }
  return {pauseSpeech, setBusy, canSend, complete};
}
