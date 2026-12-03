export class Resampler {
  constructor(rate) { this.rate=rate; this.phase=0; this.sum=0; this.count=0; }
  feed(input,emit) {
    for(const sample of input) {
      this.sum+=sample; this.count++; this.phase+=16000;
      if(this.phase>=this.rate) { emit(this.sum/this.count); this.phase-=this.rate; this.sum=0; this.count=0; }
    }
  }
}
export class Segmenter {
  id=0; chunks=[]; lead=[]; length=0; quiet=0; voiced=0; last=0;
  feed(frame) {
    const rms=Math.sqrt(frame.reduce((s,x)=>s+x*x,0)/frame.length);
    const voice=rms>=.012;
    if(!this.length && !voice) { this.lead.push(frame); if(this.lead.length>2) this.lead.shift(); return []; }
    if(!this.length) { this.id++; this.chunks=this.lead; this.lead=[]; this.length=this.chunks.reduce((s,x)=>s+x.length,0); }
    this.chunks.push(frame); this.length+=frame.length;
    this.quiet=voice?0:this.quiet+frame.length;
    if(voice) this.voiced+=frame.length;
    if(this.quiet>=9600 || this.length>=128000) return this.finish();
    if(voice && this.voiced>=24000 && this.length-this.last>=24000) { this.last=this.length; return [this.event('partial')]; }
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
