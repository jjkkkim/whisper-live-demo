import {CHAT_CONTEXT_TURNS, CHAT_MESSAGE_LIMIT} from './core.mjs';

const publicRequest = {method: 'POST', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store'};

function requestDeadline(ms, ...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, ms);
  for (const parent of parents) {
    if (parent.aborted) abort();
    else parent.addEventListener('abort', abort, {once: true});
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      for (const parent of parents) parent.removeEventListener('abort', abort);
    }
  };
}

export function setupChat({onLogout, onStart} = {}) {
  const $ = id => document.getElementById(id);
  const history = $('chat-history'), consentDialog = $('chat-consent-dialog');
  const conversation = history.parentElement;
  const login = $('chat-login'), invite = $('chat-invite'), loginButton = $('chat-login-button');
  const loginStatus = $('chat-login-status'), logout = $('chat-logout');
  const configured = document.querySelector?.('meta[name="whisper-chat-endpoint"]')?.content ?? '';
  const workerUrl = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2}workers\.dev\/api\/chat$/;
  const endpoint = window.location.origin === 'https://jjkkkim.github.io' &&
    configured.match(workerUrl)?.[0] === configured ? configured : '';
  const authEndpoint = endpoint && new URL('/api/auth', endpoint).href;
  const messages = [];
  const synth = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;
  let available = false, busy = false, consented = false, loginRequest, session;

  function pauseSpeech() {
    synth?.cancel();
  }

  function setBusy(value) {
    busy = value;
    logout.disabled = busy || !session;
  }

  function canRecord() {
    return !endpoint || Boolean(session);
  }

  function chatAvailable() {
    return endpoint ? Boolean(session) : available;
  }

  function canSend() {
    return chatAvailable() && consented;
  }

  function requestRecording() {
    if (busy || !canRecord() || consentDialog.open) return;
    if (chatAvailable() && !consented) {
      consentDialog.showModal();
      return;
    }
    onStart?.();
  }

  function resetConsent() {
    consented = false;
    if (consentDialog.open) consentDialog.close();
  }

  function showChat() {
    login.hidden = canRecord();
    conversation.hidden = $('question').hidden = !canRecord();
    logout.hidden = !session;
    $('chat-local-help').hidden = Boolean(endpoint) || available;
    setBusy(busy);
  }

  function resetSession() {
    loginRequest?.abort();
    session?.controller.abort();
    loginRequest = session = null;
    invite.value = '';
    invite.disabled = loginButton.disabled = false;
    resetConsent();
    loginStatus.textContent = '';
    messages.length = 0;
    history.replaceChildren();
    pauseSpeech();
    showChat();
    onLogout?.();
  }

  async function verifyInvite(event) {
    event.preventDefault();
    if (loginRequest || session || !invite.value) return;
    const code = invite.value;
    const controller = new AbortController();
    loginRequest = controller;
    invite.disabled = loginButton.disabled = true;
    loginStatus.textContent = '초대 코드를 확인하고 있습니다.';
    const unavailable = '로그인할 수 없습니다. 잠시 후 다시 시도해 주세요.';
    const deadline = requestDeadline(10_000, controller.signal);
    try {
      const {signal} = deadline;
      const response = await fetch(authEndpoint, {
        ...publicRequest, headers: {Authorization: `Bearer ${code}`}, signal
      });
      if (loginRequest !== controller) return;
      if (signal.aborted) throw signal.reason;
      if (response.status !== 204) {
        loginStatus.textContent = {
          401: '초대 코드를 확인해 주세요.',
          429: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
        }[response.status] ?? unavailable;
        return;
      }
      session = {invite: code, controller: new AbortController()};
      invite.value = '';
      loginStatus.textContent = '';
      showChat();
      $('start').focus();
    } catch {
      if (loginRequest === controller) loginStatus.textContent = unavailable;
    } finally {
      deadline.dispose();
      if (loginRequest === controller) {
        loginRequest = null;
        invite.disabled = loginButton.disabled = false;
        if (!session) invite.focus();
      }
    }
  }

  async function detectServer() {
    const {protocol, hostname} = window.location;
    if (protocol !== 'http:' || hostname !== '127.0.0.1') return;
    const deadline = requestDeadline(3000);
    try {
      const response = await fetch('./index.html', {
        method: 'HEAD', cache: 'no-store', mode: 'same-origin', signal: deadline.signal
      });
      available = response.ok && response.headers.get('X-Whisper-Local-Chat') === '1';
    } catch {
      return;
    } finally {
      deadline.dispose();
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
    if (!canRecord() || signal.aborted) return '';
    send = send && canSend();
    addMessage(send ? '내 질문' : '로컬 전사', content, 'user');
    if (!send) return '전사를 완료했습니다.';
    if (content.length > CHAT_MESSAGE_LIMIT) return '질문이 너무 깁니다. 짧게 나누어 말해 주세요.';

    const message = {role: 'user', content};
    const activeSession = session;
    const deadline = activeSession ? requestDeadline(25_000, signal, activeSession.controller.signal) : requestDeadline(25_000, signal);
    const requestSignal = deadline.signal;
    let pending, data;
    const clearPending = () => pending?.remove();
    try {

      pending = addMessage('AI 답변', '답변 중…', 'assistant', true);
      requestSignal.addEventListener('abort', clearPending, {once: true});
      const headers = {'Content-Type': 'application/json'};
      if (activeSession) headers.Authorization = `Bearer ${activeSession.invite}`;
      const response = await fetch(endpoint || '/api/chat', {
        ...(endpoint ? publicRequest : {method: 'POST', mode: 'same-origin'}),
        headers,
        body: JSON.stringify({messages: [...messages, message]}),
        signal: requestSignal
      });
      data = await response.json();
      if (requestSignal.aborted) throw requestSignal.reason;
      if (!response.ok) return data.error || '질문을 보내지 못했습니다.';
      if (typeof data.answer !== 'string' || !data.answer.trim()) throw new Error();
    } catch {
      if (signal.aborted || activeSession?.controller.signal.aborted) return '';
      return endpoint ? 'AI 답변을 받지 못했습니다. 다시 시도해 주세요.' :
        'AI 답변을 받지 못했습니다. 로컬 서버를 확인한 뒤 다시 말해 주세요.';
    } finally {
      deadline.dispose();
      requestSignal.removeEventListener('abort', clearPending);
      clearPending();
    }
    addMessage('AI 답변', data.answer, 'assistant');
    messages.push(message, {role: 'assistant', content: data.answer});
    if (messages.length > CHAT_CONTEXT_TURNS * 2) messages.splice(0, 2);
    return '답변을 받았습니다.';
  }

  $('chat-consent-accept').onclick = () => {
    if (!consentDialog.open || busy || !chatAvailable()) return;
    consented = true;
    consentDialog.close();
    onStart?.();
  };
  $('chat-consent-cancel').onclick = () => consentDialog.close();
  if (endpoint) {
    invite.value = '';
    invite.disabled = loginButton.disabled = false;
    $('chat-login-form').onsubmit = verifyInvite;
    logout.onclick = () => {
      if (busy || !session) return;
      resetSession();
      invite.focus();
    };
    window.addEventListener('pagehide', resetSession);
  } else {
    window.addEventListener('pagehide', resetConsent);
    void detectServer();
  }
  showChat();
  return {pauseSpeech, setBusy, requestRecording, canSend, complete};
}
