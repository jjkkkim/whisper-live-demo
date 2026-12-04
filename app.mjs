import {CaptionSession,Segmenter,Queue} from './core.mjs';
import {setupFileTranscription} from './file.mjs';
const $=id=>document.getElementById(id);
const start=$('start'),stop=$('stop'),language=$('language'),status=$('status'),partial=$('partial'),final=$('final');
const studio=$('studio'),latest=$('latest'),wave=$('wave');
const tools=$('caption-tools'),feedback=$('caption-feedback');
const modeMic=$('mode-mic'),modeFile=$('mode-file'),micPanel=$('mic-panel'),filePanel=$('file-panel');
const bars=Array.from({length:64},()=>wave.appendChild(document.createElement('span')));
let worker, run=null, state='idle', captions=new CaptionSession();
function ui(next,text){
  state=next; studio.dataset.state=next; status.textContent=text;
  start.disabled=next!=='idle'; stop.disabled=next!=='recording'; language.disabled=next!=='idle';
  modeFile.disabled=next!=='idle';
  tools.hidden=next!=='idle'||!captions.hasCaptions;
  if(tools.hidden) feedback.textContent='';
}
function drawWave(samples){
  for(let i=0;i<bars.length;i++){
    let peak=0;
    for(let j=Math.floor(i*samples.length/bars.length);j<Math.floor((i+1)*samples.length/bars.length);j++){
      peak=Math.max(peak,Math.abs(samples[j]));
    }
    bars[i].style.setProperty('--level',`${Math.min(38,3+peak*125)}px`);
  }
}
function release(r){
  r.stream?.getTracks().forEach(t=>t.stop());
  if(r.mic){r.mic.port.onmessage=null;r.mic.disconnect();}
  if(r.ctx && r.ctx.state!=='closed') void r.ctx.close().catch(()=>{});
}
function fail(message){
  if(run) release(run); run=null; partial.textContent=''; worker?.terminate(); worker=null;
  ui('idle',`실행하지 못했습니다: ${message}`);
}
async function capture(r){
  try {
    if(!navigator.mediaDevices?.getUserMedia) throw new Error('HTTPS 및 마이크를 지원하는 브라우저가 필요합니다.');
    ui('loading','마이크 권한을 허용해 주세요.');
    r.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
    if(run!==r){release(r);return;}
    await r.ctx.audioWorklet.addModule(new URL('./mic.mjs',import.meta.url));
    r.mic=new AudioWorkletNode(r.ctx,'pcm-mic');
    r.mic.port.onmessage=({data})=>{ if(run!==r || state!=='recording')return;
      drawWave(data);
      for(const item of r.segmenter.feed(data)) enqueue(r,item);
    };
    const mute=r.ctx.createGain();mute.gain.value=0;
    r.ctx.createMediaStreamSource(r.stream).connect(r.mic).connect(mute).connect(r.ctx.destination);
    await r.ctx.resume();
    ui('recording','듣고 있습니다.');
  } catch(e){ if(run===r) fail(e.message); }
}
function enqueue(r,item){
  if(item.kind==='final') partial.textContent='';
  // Keep the UI responsive on PCs that cannot transcribe at recording speed.
  if(item.kind==='final' && r.queue.finals.length>=12){ fail('이 PC에서 자막 처리 속도가 녹음을 따라가지 못했습니다.'); return; }
  r.queue.add(item);
  pump(r);
}
function pump(r){
  if(run!==r || r.current)return;
  const item=r.queue.next();
  if(!item){ if(state==='stopping'){run=null;ui('idle','녹음을 마쳤습니다.');} return; }
  r.current=item;
  worker.postMessage({type:'infer',audio:item.audio,language:r.language},[item.audio.buffer]);
}
function onMessage({data}){
  const r=run;if(!r)return;
  if(data.type==='failure')return fail(data.message);
  if(data.type==='progress' && state==='loading')status.textContent=`모델 다운로드 중: ${data.file||''} (${data.percent}%)`;
  if(data.type==='ready') {void capture(r);return;}
  if(data.type==='text' && r.current){
    const item=r.current;r.current=null;
    if(item.kind==='final' && data.text){
      captions.add(data.text);
      if(latest.textContent){const row=document.createElement('p');row.textContent=latest.textContent;final.prepend(row);}
      latest.textContent=data.text;
    }
    else if(state==='recording' && r.queue.show(item))partial.textContent=data.text;
    pump(r);
  }
}
start.onclick=()=>{
  if(state!=='idle')return;
  run={segmenter:new Segmenter(),queue:new Queue(),current:null,language:language.value};
  partial.textContent='';
  ui('loading','Whisper 모델을 불러오는 중입니다.');
  try{
    run.ctx=new AudioContext();
    void run.ctx.resume().catch(()=>{});
    if(worker){void capture(run);return;}
    worker=new Worker(new URL('./asr.mjs',import.meta.url),{type:'module'});
    worker.onmessage=onMessage;worker.onerror=e=>fail(e.message||'Whisper 작업자를 불러오지 못했습니다.');
    worker.postMessage({type:'load'});
  } catch(e){fail(e.message);}
};
stop.onclick=()=>{
  if(state!=='recording'||!run)return;
  const r=run;
  ui('stopping','마지막 발화를 처리하고 있습니다.');
  release(r);partial.textContent='';
  for(const item of r.segmenter.finish())enqueue(r,item);
  pump(r);
};
$('copy-captions').onclick=async()=>{
  if(tools.hidden)return;
  const session=captions;
  let message;
  try{
    await navigator.clipboard.writeText(session.text);
    message='확정 자막을 모두 복사했습니다.';
  }catch{
    message='복사하지 못했습니다. 브라우저 권한을 확인하거나 TXT 저장을 이용해 주세요.';
  }
  if(captions===session&&!tools.hidden) feedback.textContent=message;
};
$('download-captions').onclick=()=>{
  if(tools.hidden)return;
  const link=document.createElement('a');
  let url;
  try{
    url=URL.createObjectURL(new Blob([captions.text+'\n'],{type:'text/plain;charset=utf-8'}));
    link.href=url;
    link.download=`whisper-${new Date().toISOString().slice(0,19).replaceAll(':','-')}.txt`;
    document.body.append(link);
    link.click();
    captions.markExported();
    feedback.textContent='TXT 다운로드를 요청했습니다. 브라우저의 다운로드 목록을 확인해 주세요.';
  }catch{
    feedback.textContent='TXT를 내려받지 못했습니다. 전체 복사를 이용해 주세요.';
  }finally{
    link.remove();
    if(url) setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
};
$('new-session').onclick=()=>{
  if(tools.hidden)return;
  if(captions.hasUnsaved&&!window.confirm('TXT로 저장하지 않은 자막이 있어요. 현재 자막을 지우고 새 녹음을 시작할까요?'))return;
  captions=new CaptionSession();
  latest.textContent=''; final.replaceChildren(); partial.textContent='';
  start.click();
};
function showFileMode(show){
  micPanel.hidden=show;
  filePanel.hidden=!show;
  modeMic.setAttribute('aria-pressed',String(!show));
  modeFile.setAttribute('aria-pressed',String(show));
  if(show){worker?.terminate();worker=null;}
  else fileMode.pause();
}
modeMic.onclick=()=>showFileMode(false);
modeFile.onclick=()=>{if(state==='idle')showFileMode(true);};
const fileMode=setupFileTranscription({isActive:()=>!filePanel.hidden,onBusy:busy=>{modeMic.disabled=busy;}});
window.addEventListener('pagehide',()=>{if(run)release(run);worker?.terminate();worker=null;run=null;ui('idle','시작을 누르면 모델을 불러옵니다.');});
