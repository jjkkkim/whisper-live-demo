import {Resampler} from './core.mjs';
class Mic extends AudioWorkletProcessor {
  constructor(){ super(); this.resampler=new Resampler(sampleRate); this.buffer=new Float32Array(1600); this.offset=0; }
  process(inputs){
    if(inputs[0]?.[0]) this.resampler.feed(inputs[0][0],v=>{
      this.buffer[this.offset++]=v;
      if(this.offset===this.buffer.length){ this.port.postMessage(this.buffer,[this.buffer.buffer]); this.buffer=new Float32Array(1600); this.offset=0; }
    });
    return true;
  }
}
registerProcessor('pcm-mic',Mic);
