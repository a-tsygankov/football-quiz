import {FPS,FRAMES,draw} from './composition.mjs';
const $=id=>document.getElementById(id),ctx=$('stage').getContext('2d');let running=false,start=0,base=0;
function paint(){const f=Number($('frame').value);draw(ctx,$('kind').value,f);$('readout').value=f+' / '+(FRAMES-1)+' · '+(f/FPS).toFixed(2)+'s'}
function stop(){running=false;$('play').textContent='Play'}
$('frame').oninput=()=>{stop();paint()};$('kind').onchange=()=>{stop();paint()};
$('play').onclick=()=>{if(running){stop();return}if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;running=true;base=Number($('frame').value);if(base===FRAMES-1)base=0;start=performance.now();$('play').textContent='Pause';requestAnimationFrame(tick)};
function tick(now){if(!running)return;const f=Math.min(FRAMES-1,base+Math.floor((now-start)*FPS/1000));$('frame').value=f;paint();if(f===FRAMES-1)stop();else requestAnimationFrame(tick)}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()});
$('save').onclick=()=>{$('stage').toBlob(blob=>{if(!blob)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='quiz-'+$('kind').value+'-'+String($('frame').value).padStart(3,'0')+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)},'image/png')};paint();

let job=null;
$('video').onclick=async()=>{
 if(job)return;stop();
 const kind=$('kind').value,status=$('exportStatus');
 const mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/mp4'].find(m=>globalThis.MediaRecorder?.isTypeSupported(m));
 if(!mime||!$('stage').captureStream){status.textContent='Video export unsupported in this browser; PNG export remains available.';return}
 let stream,recorder,raf=0;
 const task={cancelled:false};job=task;
 for(const id of ['kind','frame','play','save','video'])$(id).disabled=true;$('cancel').disabled=false;
 try{
  draw(ctx,kind,0);stream=$('stage').captureStream(FPS);recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:4000000});
  const chunks=[];const done=new Promise((resolve,reject)=>{recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType||mime}));recorder.onerror=e=>reject(e.error||Error('Encoder failed'))});
  recorder.start();const epoch=performance.now();
  const tickExport=now=>{if(task.cancelled||now-epoch>=FRAMES/FPS*1000){if(recorder.state!=='inactive')recorder.stop();return}const f=Math.min(FRAMES-1,Math.floor((now-epoch)*FPS/1000));draw(ctx,kind,f);status.textContent='Recording '+(f+1)+' / '+FRAMES+' frames (real-time capture)';raf=requestAnimationFrame(tickExport)};
  raf=requestAnimationFrame(tickExport);task.stop=()=>{task.cancelled=true;cancelAnimationFrame(raf);if(recorder.state!=='inactive')recorder.stop()};
  const blob=await done;if(task.cancelled){status.textContent='Export cancelled.';return}
  if(!blob.size)throw Error('Empty video');
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='quiz-'+kind+(blob.type.includes('mp4')?'.mp4':'.webm');a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);status.textContent='Video ready. Real-time capture may drop frames; not a frame-exact final compositor.';
 }catch(e){status.textContent='Export failed: '+e.message}finally{cancelAnimationFrame(raf);if(recorder&&recorder.state!=='inactive')recorder.stop();stream?.getTracks().forEach(t=>t.stop());job=null;for(const id of ['kind','frame','play','save','video'])$(id).disabled=false;$('cancel').disabled=true;paint()}
};
$('cancel').onclick=()=>job?.stop?.();document.addEventListener('visibilitychange',()=>{if(document.hidden)job?.stop?.()});
