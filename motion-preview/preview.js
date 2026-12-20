import {FPS,FRAMES,draw} from './composition.mjs';
const $=id=>document.getElementById(id),ctx=$('stage').getContext('2d');let running=false,start=0,base=0;
function paint(){const f=Number($('frame').value);draw(ctx,$('kind').value,f);$('readout').value=f+' / '+(FRAMES-1)+' · '+(f/FPS).toFixed(2)+'s'}
function stop(){running=false;$('play').textContent='Play'}
$('frame').oninput=()=>{stop();paint()};$('kind').onchange=()=>{stop();paint()};
$('play').onclick=()=>{if(running){stop();return}if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;running=true;base=Number($('frame').value);if(base===FRAMES-1)base=0;start=performance.now();$('play').textContent='Pause';requestAnimationFrame(tick)};
function tick(now){if(!running)return;const f=Math.min(FRAMES-1,base+Math.floor((now-start)*FPS/1000));$('frame').value=f;paint();if(f===FRAMES-1)stop();else requestAnimationFrame(tick)}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()});
$('save').onclick=()=>{$('stage').toBlob(blob=>{if(!blob)return;const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='quiz-'+$('kind').value+'-'+String($('frame').value).padStart(3,'0')+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)},'image/png')};paint();
