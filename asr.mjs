import {env,pipeline} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
env.allowLocalModels=false;
env.backends.onnx.wasm.numThreads=1;
let transcriber;
self.onmessage=async ({data})=>{
  try {
    if(data.type==='load') {
      transcriber ??= await pipeline('automatic-speech-recognition','Xenova/whisper-tiny',{device:'wasm',dtype:'q8',progress_callback:p=>{
        if(p.status==='progress' && Number.isFinite(p.progress)) self.postMessage({type:'progress',file:p.file,percent:Math.round(p.progress)});
      }});
      self.postMessage({type:'ready'});
    } else if(data.type==='infer') {
      const options={language:data.language,task:'transcribe',max_new_tokens:data.fileMode?256:96};
      if(data.timestamps)options.return_timestamps=true;
      const result=await transcriber(data.audio,options);
      self.postMessage({type:'text',text:result.text.trim(),chunks:result.chunks});
    }
  } catch(error) { self.postMessage({type:'failure',message:error.message||String(error)}); }
};
