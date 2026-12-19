import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const errors=[]; page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:8765/');
 await page.locator('#url').fill('https://example.com/video');
 assert.equal(await page.locator('#load').isDisabled(),true);
 await page.locator('#url').fill('https://www.youtube.com/watch?v=0mHZcc65iKc');
 assert.equal(await page.locator('#load').isDisabled(),true);
 await page.locator('#authorized').check();
 assert.equal(await page.locator('#load').isEnabled(),true);
 await page.route('**/import?job=*',async route=>{await new Promise(r=>setTimeout(r,900));await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Test video unavailable'})})});
 await page.locator('#load').click();
 await page.locator('#operation').waitFor({state:'visible'});
 await page.locator('#importStatus').filter({hasText:'Test video unavailable'}).waitFor();
 assert.equal(await page.locator('#load').isEnabled(),true);
 assert.equal(await page.locator('#operation').isHidden(),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.goto('http://127.0.0.1:8765/quiz/');
 await page.locator('#start').click();
 await page.locator('input[name=a0]').fill('Ronaldinho');
 await page.getByRole('button',{name:'Lock answers'}).click();
 await page.locator('#result').filter({hasText:'4 / 10'}).waitFor();
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
