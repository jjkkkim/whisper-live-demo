import {fileCaptionCues,fileChunkEnd,hasAudibleAudio,videoPlaybackAction} from './core.mjs';

const SAMPLE_RATE=16000;
const MAX_SECONDS=300;
const MAX_BYTES=60_000_000;
const FILE_EXT=/\.(mp4|mp3|wav)$/i;
const newPlayback=()=>({requested:false,readyUntil:0,complete:false,held:false,internalPause:false,pendingPlay:false});

function readDuration(media,signal){
  const unsupported=()=>new Error('파일 형식이나 코덱을 이 브라우저에서 읽을 수 없어요.');
  if(media.error)return Promise.reject(unsupported());
  if(media.readyState>=1)return Promise.resolve(media.duration);
  return new Promise((resolve,reject)=>{
    const listeners=new AbortController();
    const end=()=>{listeners.abort();signal.removeEventListener('abort',abort);};
    const abort=()=>{end();reject(signal.reason);};
    const options={once:true,signal:listeners.signal};
    media.addEventListener('loadedmetadata',()=>{end();resolve(media.duration);},options);
    media.addEventListener('error',()=>{end();reject(unsupported());},options);
    signal.addEventListener('abort',abort,{once:true});
  });
}

async function decodeFile(file,media,signal){
  const duration=await readDuration(media,signal);
  if(!(duration>0&&duration<=MAX_SECONDS)) throw new Error('길이를 확인할 수 없거나 5분을 넘는 파일이에요.');
  const bytes=await file.arrayBuffer();
  signal.throwIfAborted();
  let audio;
  try{
    audio=await new OfflineAudioContext(1,1,SAMPLE_RATE).decodeAudioData(bytes);
  }catch{
    throw new Error('오디오를 읽을 수 없어요. 음성이 있는 MP4 또는 MP3·WAV 파일인지 확인해 주세요.');
  }
  signal.throwIfAborted();
  if(!audio.length||audio.length>MAX_SECONDS*SAMPLE_RATE) throw new Error('오디오가 없거나 5분을 넘는 파일이에요.');
  if(audio.numberOfChannels===1)return audio.getChannelData(0);
  const mono=new Float32Array(audio.length);
  for(let c=0;c<audio.numberOfChannels;c++){
    const channel=audio.getChannelData(c);
    for(let i=0;i<mono.length;i++)mono[i]+=channel[i]/audio.numberOfChannels;
  }
  return mono;
}

export function setupFileTranscription({onBusy,isActive}){
  const get=id=>document.getElementById(`file-${id}`);
  const input=get('input'), language=get('language'), start=get('start'), cancel=get('cancel');
  const status=get('status'), progress=get('progress'), result=get('result'), feedback=get('feedback');
  const copy=get('copy'), download=get('download');
  const preview=get('preview'), video=get('video'), audio=get('audio');
  const toggle=get('show-captions'), cueControls=get('subtitle-controls'), cueHint=get('cue-hint');
  const stage=get('video-stage'), caption=get('video-caption');
  let job=null, downloadName='whisper-transcript.txt', media=null, mediaUrl=null, track=null, captions=[], playback=newPlayback();

  function paintCaption(){
    const time=video.currentTime;
    const text=media===video&&toggle.checked&&!video.ended&&track?.mode!=='showing'
      ?captions.filter(c=>c.start<=time&&time<c.end).map(c=>c.text).join('\n'):'';
    if(caption.textContent!==text)caption.textContent=text;
    caption.hidden=!text;
  }
  function syncCaptionMode(){
    if(track&&captions.length)track.mode=toggle.checked&&(document.fullscreenElement===video||video.webkitDisplayingFullscreen)?'showing':'hidden';
    paintCaption();
  }

  function clearCues(){
    captions=[];
    cueHint.textContent='재생하면 자막을 자동으로 만들어요.';
    if(track){
      track.mode='hidden';
      while(track.cues.length)track.removeCue(track.cues[0]);
      track.mode='disabled';
    }
    paintCaption();
  }
  function publishCues(cues){
    if(!cues.length)return;
    captions.push(...cues);
    if(typeof VTTCue==='function'&&typeof video.addTextTrack==='function'){
      track??=video.addTextTrack('captions','Whisper');
      if(track.mode==='disabled')track.mode='hidden';
      for(const {start,end,text} of cues){
        const escaped=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        track.addCue(new VTTCue(start,end,escaped));
      }
    }
    cueHint.textContent='재생 위치에 맞춰 자막을 표시해요.';
    syncCaptionMode();
  }
  toggle.onchange=syncCaptionMode;
  video.textTracks?.addEventListener('change',paintCaption);
  document.addEventListener('fullscreenchange',syncCaptionMode);
  for(const event of ['webkitbeginfullscreen','webkitendfullscreen'])video.addEventListener(event,syncCaptionMode);
  for(const event of ['timeupdate','seeking','seeked','ended'])video.addEventListener(event,paintCaption);

  function syncVideo(){
    if(media!==video||video.ended)return;
    const {requested,readyUntil,complete}=playback;
    const action=videoPlaybackAction({requested,paused:video.paused,currentTime:video.currentTime,readyUntil,complete});
    if(action==='pause'){
      playback.held=true;
      playback.internalPause=true;
      video.pause();
      if(job?.audio)status.textContent=`다음 자막을 준비하고 있어요. (${progress.value}%)`;
    }else if(action==='play'&&playback.held&&!playback.pendingPlay&&!playback.internalPause){
      const current=playback;
      current.held=false;
      current.pendingPlay=true;
      video.play().catch(error=>{
        if(current===playback&&current.requested&&error.name!=='AbortError'){
          current.requested=false;
          status.textContent='자막이 준비됐어요. 재생 버튼을 눌러 주세요.';
        }
      }).finally(()=>{current.pendingPlay=false;});
    }
  }
  video.addEventListener('play',()=>{
    if(!isActive()||media!==video||video.paused)return;
    playback.requested=true;
    playback.held=false;
    if(!job&&!playback.complete)void begin();
    syncVideo();
  });
  video.addEventListener('pause',()=>{
    if(media!==video)return;
    if(playback.internalPause){playback.internalPause=false;syncVideo();}
    else playback.requested=playback.held=false;
  });
  video.addEventListener('seeking',syncVideo);
  video.addEventListener('timeupdate',syncVideo);
  video.addEventListener('ended',()=>{playback.requested=playback.held=false;});

  function clearPreview(){
    clearCues();
    playback=newPlayback();
    if(media){
      media.pause();
      media.hidden=true;
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(mediaUrl);
      media=null;
    }
    preview.hidden=cueControls.hidden=stage.hidden=true;
    toggle.disabled=true;
  }

  function controls(){
    const busy=job!==null;
    input.disabled=language.disabled=busy;
    start.disabled=busy||!media;
    cancel.disabled=!busy;
    copy.disabled=download.disabled=busy||!result.textContent;
    onBusy(busy);
  }
  function finish(j,message,complete=false){
    if(job!==j)return;
    job=null;
    j.abort.abort();
    j.worker?.terminate();
    status.textContent=message;
    if(complete)progress.value=100;
    if(j.video){
      playback.complete=complete;
      if(complete)syncVideo();
      else{playback.requested=playback.held=false;video.pause();}
    }
    controls();
  }
  function next(j){
    if(j.offset>=j.audio.length){
      const message=j.video&&captions.length?'영상 자막이 모두 준비됐어요.':result.textContent?(j.video?'전사는 완료됐지만 영상에 표시할 자막 시간을 찾지 못했어요.':'전사가 완료됐어요.'):'전사할 음성을 찾지 못했어요.';
      finish(j,message,true);
      return;
    }
    const end=j.video?fileChunkEnd(j.audio,j.offset,j.offset===0?8:12):fileChunkEnd(j.audio,j.offset);
    const chunk=j.audio.slice(j.offset,end);
    j.chunkStart=j.offset;
    j.offset=end;
    if(j.video&&!hasAudibleAudio(chunk)){
      queueMicrotask(()=>onMessage(j,{data:{type:'text',text:''}}));
      return;
    }
    j.worker.postMessage({type:'infer',audio:chunk,language:j.language,fileMode:true,timestamps:j.video},[chunk.buffer]);
  }
  function onMessage(j,{data}){
    if(job!==j)return;
    if(data.type==='failure')return finish(j,`전사 실패: ${data.message}`);
    if(data.type==='progress')status.textContent=`Whisper 모델 다운로드 중 (${data.percent}%)`;
    if(data.type==='ready'){
      status.textContent='음성을 전사하고 있어요. (0%)';
      next(j);
    }
    if(data.type==='text'){
      if(j.video){
        const start=j.chunkStart/SAMPLE_RATE,end=j.offset/SAMPLE_RATE;
        const cues=fileCaptionCues(data.chunks,start,end-start);
        if(!cues.length&&data.text?.trim())cues.push({start,end,text:data.text.trim()});
        publishCues(cues);
        playback.readyUntil=j.offset/SAMPLE_RATE;
      }
      if(data.text){
        j.lines.push(data.text);
        result.textContent=j.lines.join('\n');
      }
      const percent=Math.floor(j.offset/j.audio.length*100);
      progress.value=percent;
      status.textContent=j.video&&playback.held&&playback.readyUntil-video.currentTime<2
        ?`다음 자막을 준비하고 있어요. (${percent}%)`
        :`음성을 전사하고 있어요. (${percent}%)`;
      if(j.video&&j.offset<j.audio.length)syncVideo();
      next(j);
    }
  }
  input.onchange=()=>{
    if(job)return;
    clearPreview();
    progress.value=0;
    result.textContent=feedback.textContent='';
    const file=input.files[0];
    start.hidden=!file||/\.mp4$/i.test(file.name);
    if(!file)status.textContent='파일을 선택하세요.';
    else if(!FILE_EXT.test(file.name)||!file.size||file.size>MAX_BYTES)status.textContent='60 MB 이하의 MP4·MP3·WAV 파일을 선택해 주세요.';
    else{
      const isVideo=/\.mp4$/i.test(file.name);
      media=isVideo?video:audio;
      mediaUrl=URL.createObjectURL(file);
      media.src=mediaUrl;
      media.hidden=preview.hidden=false;
      cueControls.hidden=stage.hidden=!isVideo;
      toggle.disabled=!isVideo;
      status.textContent=isVideo?'영상의 재생 버튼을 누르면 자막 생성이 시작돼요.':'음성을 미리 듣거나 전사를 시작할 수 있어요.';
    }
    controls();
  };
  async function begin(){
    const file=input.files[0];
    if(!file||!media||job)return;
    clearCues();
    playback.readyUntil=0;
    playback.complete=false;
    const j={abort:new AbortController(),language:language.value,video:media===video,offset:0,lines:[]};
    job=j;
    controls();
    progress.value=0;
    result.textContent=feedback.textContent='';
    status.textContent='파일에서 오디오를 읽고 있어요.';
    downloadName=`${file.name.replace(FILE_EXT,'')}-transcript.txt`;
    try{
      j.audio=await decodeFile(file,media,j.abort.signal);
      if(job!==j)return;
      status.textContent='Whisper 모델을 불러오는 중이에요.';
      j.worker=new Worker(new URL('./asr.mjs',import.meta.url),{type:'module'});
      j.worker.onmessage=event=>onMessage(j,event);
      j.worker.onerror=()=>finish(j,'전사 실패: Whisper 모델을 불러오지 못했어요.');
      j.worker.postMessage({type:'load'});
    }catch(error){
      finish(j,`전사 실패: ${error.message}`);
    }
  }
  start.onclick=begin;
  cancel.onclick=()=>{if(job)finish(job,result.textContent?'전사를 취소했어요. 완료된 구간은 아래에 남겼어요.':'전사를 취소했어요.');};
  copy.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(result.textContent);
      feedback.textContent='전사 결과를 복사했어요.';
    }catch{
      feedback.textContent='복사하지 못했어요. TXT 저장을 이용해 주세요.';
    }
  };
  download.onclick=()=>{
    const link=document.createElement('a');
    const url=URL.createObjectURL(new Blob([result.textContent+'\n'],{type:'text/plain;charset=utf-8'}));
    link.href=url;
    link.download=downloadName;
    document.body.append(link);
    try{link.click();feedback.textContent='TXT 다운로드를 요청했어요.';}
    finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
  };
  window.addEventListener('pagehide',event=>{
    if(job)finish(job,'전사를 취소했어요.');
    media?.pause();
    if(!event.persisted)clearPreview();
  });
  return {pause:()=>{playback.requested=playback.held=false;media?.pause();}};
}
