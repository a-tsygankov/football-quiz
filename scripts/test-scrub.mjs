import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const dir=mkdtempSync(join(tmpdir(),'clip-scrub-'));
const videoFile=join(dir,'Frame sequence.mp4');
const width=320, height=240, fps=25;
const level=n=>20+(47*n)%200;
const frames=Buffer.concat(Array.from({length:75},(_,n)=>Buffer.alloc(width*height,level(n))));
let browser;
try {
  execFileSync('ffmpeg',['-v','error','-f','rawvideo','-pixel_format','gray','-video_size','320x240',
    '-framerate',String(fps),'-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p',videoFile],{input:frames});
  browser=await chromium.launch({channel:process.env.CLIP_BROWSER_CHANNEL || undefined});
  const page=await browser.newPage({viewport:{width:1528,height:828}});
  await page.goto('http://127.0.0.1:8765/');
  await page.locator('#file').setInputFiles(videoFile);
  await page.waitForFunction(()=>document.querySelector('video').readyState>=2);
  assert.equal(await page.locator('#clipName').inputValue(),'frame-sequence');
  for(const id of ['video','markStart','markEnd','fineScrub','cut']){
    const box=await page.locator('#'+id).boundingBox();
    assert.ok(box.y>=0 && box.y+box.height<=828,id+' outside desktop viewport');
  }
  async function verify(n){
    await page.waitForFunction(({n,expected})=>{
      const v=document.querySelector('video');
      if(v.seeking || !document.querySelector('#position').textContent.includes('frame '+(n+1)+' /'))return false;
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(v,0,0,1,1);
      return Math.abs(ctx.getImageData(0,0,1,1).data[0]-expected)<=4;
    },{n,expected:level(n)});
  }
  await page.locator('#nextFrame').click();
  await verify(1);
  await page.locator('#nextFrame').blur();
  await page.keyboard.press('Shift+ArrowRight');
  await verify(26);
  await page.keyboard.press('ArrowLeft');
  await verify(25);
  await page.locator('#fineScrub').fill('17');
  await verify(17);
  await page.locator('#centerFine').click();
  assert.equal(await page.locator('#fineScrub').getAttribute('max'),'42');
  await page.evaluate(()=>{document.querySelector('video').currentTime=18.75/25});
  await verify(18);
  await page.locator('#markStart').click();
  assert.equal(Number(await page.locator('#start').inputValue()),18/fps);
  await page.locator('#exportSeparate').click();
  await page.getByRole('link',{name:'Download frame-sequence -- 01.mp4'}).waitFor();
  await page.locator('#filter').selectOption('gray');
  await page.locator('#exportSeparate').click();
  await page.getByRole('link',{name:'Download frame-sequence -- 02.mp4'}).waitFor();
  await Promise.all([page.waitForResponse(r=>r.url().includes('/import?') && r.ok()),
    page.locator('#file').setInputFiles(videoFile)]);
  await page.locator('#exportSeparate').click();
  await page.getByRole('link',{name:'Download frame-sequence -- 01.mp4'}).nth(1).waitFor();
  await page.route('**/editor-version.json',r=>r.fulfill({json:{ui:'0.4.0'}}));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('#updateNotice').waitFor();
  assert.equal(await page.locator('#clipFiles a').count(),3);
  console.log('Decoded frames, viewport, shortcuts, fine scrub, source reset and safe update passed');
} finally {
  await browser?.close();
  rmSync(dir,{recursive:true,force:true});
}
