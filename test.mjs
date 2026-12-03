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
