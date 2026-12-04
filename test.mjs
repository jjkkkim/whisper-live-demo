import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Segmenter, Queue, Resampler} from './core.mjs';
import * as core from './core.mjs';
const tone=(n,v=.1)=>new Float32Array(n).fill(v);
test('emits a partial during speech and a final after silence',()=>{
 const s=new Segmenter(); const out=[];
 for(let i=0;i<17;i++) out.push(...s.feed(tone(1600)));
 assert.equal(out[0].kind,'partial');
 for(let i=0;i<7;i++) out.push(...s.feed(tone(1600,0)));
 assert.deepEqual(out.map(x=>[x.id,x.kind]),[[1,'partial'],[1,'final']]);
 assert.equal(s.finish().length,0);
});
test('stop flushes last words only once',()=>{
 const s=new Segmenter(); s.feed(tone(1600));s.feed(tone(1600));
 assert.equal(s.finish()[0].kind,'final');assert.deepEqual(s.finish(),[]);
});
test('queue drops stale partials and prioritizes final captions',()=>{
 const q=new Queue();q.add({id:1,kind:'partial'}); const inFlight=q.next();
 q.add({id:1,kind:'final'});q.add({id:2,kind:'partial',text:'old'});q.add({id:2,kind:'partial',text:'new'});
 assert.equal(q.show(inFlight),false);assert.equal(q.next().kind,'final');assert.equal(q.next().text,'new');
});
test('shows a completed partial during the same ongoing segment even if another is pending',()=>{
 const q=new Queue();q.add({id:1,kind:'partial'});const first=q.next();q.add({id:1,kind:'partial'});
 assert.equal(q.show(first),true);
});
test('resamples continuously across Web Audio frames',()=>{
 const r=new Resampler(48000);const out=[];
 for(let i=0;i<375;i++) r.feed(tone(128,.25),x=>out.push(x));
 assert.equal(out.length,16000);assert.equal(out[15999],.25);
});
test('caption export preserves finalized lines in speech order',()=>{
 assert.equal(typeof core.CaptionSession,'function','Caption session is not implemented');
 const session=new core.CaptionSession();
 assert.equal(session.text,'');
 session.add('첫 번째 자막');
 session.add('두 번째 자막');
 assert.equal(session.text,'첫 번째 자막\n두 번째 자막');
});
test('a TXT export covers only the captions present at the time of export',()=>{
 const session=new core.CaptionSession();
 assert.equal(session.hasUnsaved,false);
 session.add('첫 번째 자막');
 assert.equal(session.hasUnsaved,true);
 session.markExported();
 assert.equal(session.hasUnsaved,false);
 session.add('두 번째 자막');
 assert.equal(session.hasUnsaved,true);
});
test('file transcription prefers a quiet cut near the end of a chunk',()=>{
 assert.equal(typeof core.fileChunkEnd,'function');
 const audio=tone(30*16000);
 audio.fill(0,18*16000,18.5*16000);
 const cut=core.fileChunkEnd(audio,0);
 assert.ok(cut>18*16000 && cut<18.5*16000);
 assert.equal(core.fileChunkEnd(audio,cut),audio.length);
});
test('file transcription keeps chunks bounded when speech has no pause',()=>{
 const audio=tone(45*16000);
 assert.equal(core.fileChunkEnd(audio,0),20*16000);
 assert.equal(core.fileChunkEnd(audio,20*16000),40*16000);
 assert.equal(core.fileChunkEnd(audio,40*16000),audio.length);
});
test('video subtitles shift local Whisper timings onto the full video timeline',()=>{
 assert.equal(typeof core.fileCaptionCues,'function');
 const chunks=[{text:' 첫 자막 ',timestamp:[0,2.5]},{text:'다음 자막',timestamp:[3,8]}];
 assert.deepEqual(core.fileCaptionCues(chunks,20,6),[
   {start:20,end:22.5,text:'첫 자막'},
   {start:23,end:26,text:'다음 자막'},
 ]);
});
test('video subtitles fill a missing end time and skip unusable cues',()=>{
 const chunks=[{text:'첫 줄',timestamp:[1,null]},{text:'둘째 줄',timestamp:[3,null]},
   {text:'시간 없음',timestamp:[null,4]},{text:'범위 밖',timestamp:[9,10]},{text:' ',timestamp:[2,3]}];
 assert.deepEqual(core.fileCaptionCues(chunks,0,5),[
   {start:1,end:3,text:'첫 줄'},
   {start:3,end:5,text:'둘째 줄'},
 ]);
});
const playbackCases=[
 ['waits for initial captions',{readyUntil:1.99},'none'],
 ['starts before the whole file is transcribed',{readyUntil:2},'play'],
 ['pauses near the prepared frontier',{paused:false,readyUntil:.35},'pause'],
 ['pauses when seeking ahead of prepared audio',{paused:false,currentTime:9,readyUntil:8},'pause'],
 ['does not override a manual pause',{requested:false,readyUntil:10},'none'],
 ['resumes at the end of transcription without needing more buffer',{complete:true},'play'],
];
for(const [name,overrides,expected] of playbackCases){
 test(`video playback ${name}`,()=>{
   assert.equal(core.videoPlaybackAction({requested:true,paused:true,currentTime:0,readyUntil:0,complete:false,...overrides}),expected);
 });
}
test('video playback can request shorter first and subsequent chunks',()=>{
 const audio=tone(30*16000);
 assert.equal(core.fileChunkEnd(audio,0,8),8*16000);
 assert.equal(core.fileChunkEnd(audio,8*16000,12),20*16000);
});
test('video playback skips silent chunks without discarding quiet speech',()=>{
 const chunk=tone(16000,0);
 assert.equal(core.hasAudibleAudio(chunk),false);
 chunk.fill(.008,6400,7200);
 assert.equal(core.hasAudibleAudio(chunk),true);
});

test('a queued video play event cannot start transcription after leaving video mode',async()=>{
 const {setupFileTranscription}=await import('./file.mjs');
 class Element extends EventTarget {
   paused=true;
   pause(){this.paused=true;}
 }
 const elements=new Map();
 const lookup=id=>{
   if(!elements.has(id))elements.set(id,new Element());
   return elements.get(id);
 };
 const previousDocument=globalThis.document, previousWindow=globalThis.window;
 globalThis.document=Object.assign(new EventTarget(),{getElementById:lookup});
 globalThis.window=new EventTarget();
 try{
   let active=true;
   const busy=[];
   const controls=setupFileTranscription({onBusy:value=>busy.push(value),isActive:()=>active});
   const input=lookup('file-input'), video=lookup('file-video');
   input.files=[new File(['fixture'],'sample.mp4',{type:'video/mp4'})];
   input.onchange();
   video.paused=false;
   active=false;
   controls.pause();
   video.dispatchEvent(new Event('play'));
   assert.deepEqual(busy,[false]);
 }finally{
   globalThis.document=previousDocument;
   globalThis.window=previousWindow;
 }
});
