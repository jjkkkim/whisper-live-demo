export const CHAT_MESSAGE_LIMIT=4000;
export const CHAT_CONTEXT_TURNS=5;

export class Resampler {
  constructor(rate) { this.rate=rate; this.phase=0; this.sum=0; this.count=0; }
  feed(input,emit) {
    for(const sample of input) {
      this.sum+=sample; this.count++; this.phase+=16000;
      if(this.phase>=this.rate) { emit(this.sum/this.count); this.phase-=this.rate; this.sum=0; this.count=0; }
    }
  }
}
export function isSpeechFrame(frame) {
  return frame.reduce((energy, sample) => energy + sample * sample, 0) >= .012 ** 2 * frame.length;
}

export class Segmenter {
  id=0; chunks=[]; lead=[]; length=0; quiet=0; voiced=0; last=0;
  constructor({partials=true}={}) { this.partials=partials; }
  feed(frame, voice=isSpeechFrame(frame)) {
    if(!this.length && !voice) { this.lead.push(frame); if(this.lead.length>2) this.lead.shift(); return []; }
    if(!this.length) { this.id++; this.chunks=this.lead; this.lead=[]; this.length=this.chunks.reduce((s,x)=>s+x.length,0); }
    this.chunks.push(frame); this.length+=frame.length;
    this.quiet=voice?0:this.quiet+frame.length;
    if(voice) this.voiced+=frame.length;
    if(this.quiet>=9600 || this.length>=128000) return this.finish();
    if(this.partials && voice && this.voiced>=24000 && this.length-this.last>=24000) { this.last=this.length; return [this.event('partial')]; }
    return [];
  }
  event(kind) {
    const size=kind==='final'?this.length-Math.max(0,this.quiet-3200):this.length;
    const audio=new Float32Array(size); let off=0;
    for(const chunk of this.chunks) { const part=chunk.subarray(0,size-off); audio.set(part,off); off+=part.length; if(off===size) break; }
    return { id:this.id, kind, audio };
  }
  finish() {
    const out=this.voiced>=3200?[this.event('final')]:[];
    this.chunks=[]; this.lead=[]; this.length=this.quiet=this.voiced=this.last=0;
    return out;
  }
}
export class Queue {
  finals=[]; partial=null; latest=0; closed=0;
  add(item) {
    this.latest=Math.max(this.latest,item.id);
    if(item.kind==='final') { this.closed=Math.max(this.closed,item.id); this.finals.push(item); if(this.partial?.id<=this.closed) this.partial=null; }
    else if(item.id>this.closed) this.partial=item;
  }
  next() { if(this.finals.length) return this.finals.shift(); const out=this.partial; this.partial=null; return out; }
  show(item) { return item.kind==='final'||(item.id===this.latest && item.id>this.closed); }
}

export class CaptionSession {
  #lines=[];
  #exportedCount=0;
  add(text) { this.#lines.push(text); }
  get text() { return this.#lines.join('\n'); }
  get hasCaptions() { return this.#lines.length>0; }
  get hasUnsaved() { return this.#lines.length>this.#exportedCount; }
  markExported() { this.#exportedCount=this.#lines.length; }
}

// Prefer a quiet quarter-second near the edge; never pass more than 20s to Whisper.
export function fileChunkEnd(samples,start,seconds=20){
  const end=Math.min(samples.length,start+Math.floor(16000*seconds));
  if(end===samples.length)return end;
  let best=end, minEnergy=.008**2;
  const half=2000;
  for(let center=end-half;center>=Math.max(start,end-48000)+half;center-=half){
    let energy=0;
    for(let i=center-half;i<center+half;i++)energy+=samples[i]**2;
    energy/=2*half;
    if(energy<minEnergy){best=center;minEnergy=energy;}
  }
  return best;
}

export function fileCaptionCues(chunks,offset,duration){
  return (chunks??[]).flatMap((chunk,index,list)=>{
    const text=chunk.text?.trim();
    const [from,to]=chunk.timestamp??[];
    if(!text||!Number.isFinite(from))return [];
    const start=Math.max(0,from);
    const next=()=>list.slice(index+1).find(c=>Number.isFinite(c.timestamp?.[0])&&c.timestamp[0]>start)?.timestamp[0];
    const end=Math.min(duration,Number.isFinite(to)?to:(next()??duration));
    return end>start?[{start:start+offset,end:end+offset,text}]:[];
  });
}

export function videoPlaybackAction({requested,paused,currentTime,readyUntil,complete}){
  if(!requested)return 'none';
  if(complete)return paused?'play':'none';
  const buffered=readyUntil-currentTime;
  if(paused)return buffered>=2?'play':'none';
  return buffered<=.35?'pause':'none';
}

export function hasAudibleAudio(samples){
  for(let start=0;start<samples.length;start+=320){
    const end=Math.min(samples.length,start+320);
    let energy=0;
    for(let i=start;i<end;i++)energy+=samples[i]**2;
    if(energy>.002**2*(end-start))return true;
  }
  return false;
}
