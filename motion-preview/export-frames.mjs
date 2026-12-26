// Run from repo root with playwright installed and ffmpeg on PATH.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
const root=dirname(fileURLToPath(import.meta.url));
const kind=process.argv[2]||'intro';
if(!['intro','tactic','reveal'].includes(kind))throw Error('Expected intro, tactic or reveal');
const target=resolve(process.argv[3]||('quiz-'+kind+'.mp4'));
const temp=await mkdtemp(join(tmpdir(),'quiz-motion-'));
const server=createServer(async(req,res)=>{
 const files={'/':'index.html','/preview.js':'preview.js','/composition.mjs':'composition.mjs'};
 const file=files[req.url];if(!file){res.writeHead(404).end();return}
 try{res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':'text/javascript'});res.end(await readFile(join(root,file)))}catch{res.end()}
});
let browser,encoder;
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1400,height:900},deviceScaleFactor:1});
 await page.goto('http://127.0.0.1:'+server.address().port);
 await page.evaluate(()=>document.fonts.ready);
 const out=join(temp,'output.mp4');
 encoder=spawn('ffmpeg',['-v','error','-y','-f','image2pipe','-framerate','30','-vcodec','png','-i','pipe:0','-an','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart',out],{stdio:['pipe','inherit','inherit']});
 const complete=new Promise((ok,fail)=>{encoder.on('error',fail);encoder.on('close',code=>code===0?ok():fail(Error('FFmpeg exit '+code)))});complete.catch(()=>{});
 encoder.stdin.on('error',()=>{});
 for(let frame=0;frame<180;frame++){
  if(encoder.exitCode!==null)throw Error('Encoder exited early');
  const data=await page.evaluate(async({kind,frame})=>{const {draw}=await import('/composition.mjs');const c=document.querySelector('#stage');draw(c.getContext('2d'),kind,frame);return c.toDataURL('image/png').split(',')[1]},{kind,frame});
  const bytes=Buffer.from(data,'base64');
  await Promise.race([new Promise((ok,fail)=>encoder.stdin.write(bytes,e=>e?fail(e):ok())),complete.then(()=>{throw Error('Encoder exited early')})]);
 }
 encoder.stdin.end();await complete;await rename(out,target);console.log('180 frames at 30 FPS:',target);
}finally{if(encoder&&encoder.exitCode===null)encoder.kill();await browser?.close();server.close();await rm(temp,{recursive:true,force:true})}
