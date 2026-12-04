import {Segmenter, isSpeechFrame} from './core.mjs';
import {setupChat} from './chat.mjs';

const $ = id => document.getElementById(id);
const start = $('start'), cancel = $('cancel'), language = $('language');
const status = $('status');
const initialStatus = status.textContent;
const chat = setupChat({
  onLogout: () => { status.textContent = initialStatus; },
  onStart: startRecording
});
const SAMPLE_RATE = 16_000;
const NO_SPEECH_SECONDS = 6;
const MAX_RECORDING_SECONDS = 45;
let worker, run;

function ui(state, message) {
  $('studio').dataset.state = state;
  status.textContent = message;
  start.disabled = language.disabled = state !== 'idle';
  cancel.hidden = !['loading', 'recording', 'transcribing'].includes(state);
  chat.setBusy(state !== 'idle');
}

function release(r) {
  if (r.mic) {
    r.mic.port.onmessage = null;
    r.mic.disconnect();
    r.mic = null;
  }
  r.stream?.getTracks().forEach(track => track.stop());
  r.stream = null;
  if (r.ctx && r.ctx.state !== 'closed') void r.ctx.close().catch(() => {});
  r.ctx = null;
}

function end(r, message, resetWorker = false) {
  if (run !== r) return;
  run = null;
  clearTimeout(r.timer);
  release(r);
  r.request.abort();
  if (resetWorker) {
    worker?.terminate();
    worker = null;
  }
  ui('idle', message);
}

function fail(r, message) {
  end(r, `실행 오류 · ${message}`, true);
}

function deadline(r, ms, onTimeout) {
  clearTimeout(r.timer);
  r.timer = setTimeout(onTimeout, ms);
}

async function capture(r) {
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('HTTPS와 마이크를 지원하는 브라우저가 필요합니다.');
    }
    ui('loading', '마이크 권한을 허용해 주세요.');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}
    });
    if (run !== r) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    r.stream = stream;
    for (const track of stream.getTracks()) {
      track.addEventListener?.('ended', () => {
        if (r.phase === 'recording' || r.phase === 'loading') fail(r, '마이크 연결이 끊겼습니다.');
      }, {once: true});
    }
    await r.ctx.audioWorklet.addModule(new URL('./mic.mjs', import.meta.url));
    if (run !== r) return;
    r.mic = new AudioWorkletNode(r.ctx, 'pcm-mic');
    r.mic.port.onmessage = ({data}) => {
      if (run === r && r.phase === 'recording') receiveAudio(r, data);
    };
    const mute = r.ctx.createGain();
    mute.gain.value = 0;
    r.ctx.createMediaStreamSource(stream).connect(r.mic).connect(mute).connect(r.ctx.destination);
    await r.ctx.resume();
    if (run !== r) return;
    r.phase = 'recording';
    ui('recording', '듣고 있습니다. 말을 마치면 자동으로 녹음을 끝냅니다.');
    deadline(r, (MAX_RECORDING_SECONDS + 2) * 1000, () => fail(r, '마이크 입력 시간이 초과됐습니다.'));
  } catch (error) {
    fail(r, error.message);
  }
}

function receiveAudio(r, frame) {
  if (!frame.length) return;
  const voice = isSpeechFrame(frame);
  const finals = r.segmenter.feed(frame, voice);
  r.finals.push(...finals);
  r.samples += frame.length;
  r.silence = voice ? 0 : r.silence + frame.length;
  r.hasSpeech ||= finals.length > 0 || r.segmenter.voiced >= SAMPLE_RATE / 5;

  if (r.hasSpeech && r.silence >= 2 * SAMPLE_RATE) {
    r.phase = 'transcribing';
    release(r);
    ui('transcribing', '마지막 발화를 정리하고 있습니다.');
    r.finals.push(...r.segmenter.finish());
    deadline(r, 45_000, () => fail(r, 'Whisper 전사 시간이 초과됐습니다.'));
  } else if (!r.hasSpeech && r.samples >= NO_SPEECH_SECONDS * SAMPLE_RATE) {
    end(r, '말소리가 감지되지 않았습니다. 다시 말하기를 눌러 주세요.');
    return;
  } else if (r.samples >= MAX_RECORDING_SECONDS * SAMPLE_RATE) {
    end(r, '녹음 시간이 초과됐습니다. 질문을 짧게 말해 주세요.', true);
    return;
  }
  pump(r);
}

function pump(r) {
  if (run !== r || r.inFlight) return;
  const next = r.finals.shift();
  if (!next) {
    if (r.phase === 'transcribing') void submit(r);
    return;
  }
  r.inFlight = true;
  try {
    worker.postMessage({type: 'infer', audio: next.audio, language: r.language}, [next.audio.buffer]);
  } catch (error) {
    fail(r, error.message);
  }
}

async function submit(r) {
  const question = r.text.join(' ');
  if (!question) {
    end(r, '전사할 말소리를 찾지 못했습니다. 다시 말해 주세요.');
    return;
  }
  clearTimeout(r.timer);
  r.phase = 'sending';
  if (r.send) ui('sending', 'AI 답변을 기다리고 있습니다.');
  const message = await chat.complete(question, r.send, r.request.signal);
  end(r, message);
}

function startRecording() {
  if (run) return;
  chat.pauseSpeech();
  const r = {
    phase: 'loading', language: language.value, send: chat.canSend(),
    segmenter: new Segmenter({partials: false}), finals: [], text: [],
    samples: 0, silence: 0, hasSpeech: false, inFlight: false,
    request: new AbortController()
  };
  run = r;
  ui('loading', 'Whisper 모델을 불러오는 중입니다.');
  deadline(r, 90_000, () => fail(r, '모델 또는 마이크 준비 시간이 초과됐습니다.'));
  try {
    r.ctx = new AudioContext();
    void r.ctx.resume().catch(() => {});
    if (worker) {
      void capture(r);
      return;
    }
    const instance = new Worker(new URL('./asr.mjs', import.meta.url), {type: 'module'});
    worker = instance;
    instance.onmessage = ({data}) => {
      const active = run;
      if (worker !== instance || !active) return;
      if (data.type === 'failure') {
        fail(active, data.message);
      } else if (data.type === 'progress' && active.phase === 'loading') {
        ui('loading', `모델 다운로드 중 · ${data.percent}%`);
      } else if (data.type === 'ready' && active.phase === 'loading') {
        void capture(active);
      } else if (data.type === 'text' && active.inFlight) {
        active.inFlight = false;
        if (data.text?.trim()) active.text.push(data.text.trim());
        pump(active);
      }
    };
    instance.onerror = event => {
      if (worker !== instance) return;
      if (run) fail(run, event.message || 'Whisper 작업자를 불러오지 못했습니다.');
      else {
        instance.terminate();
        worker = null;
      }
    };
    instance.postMessage({type: 'load'});
  } catch (error) {
    fail(r, error.message);
  }
}

start.onclick = chat.requestRecording;
cancel.onclick = () => {
  if (run && run.phase !== 'sending') end(run, '질문을 취소했습니다.', true);
};
window.addEventListener('pagehide', () => {
  if (run) end(run, '말하기를 눌러 질문하세요.', true);
  worker?.terminate();
  worker = null;
  chat.pauseSpeech();
});
