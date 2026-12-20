// 真視窗驗證：使用前須知的預覽視窗跟著後台配色，讀到不是色碼的值時退回明亮版。
import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'pi-pv-'));const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:electronPath,args:['--force-device-scale-factor=1',path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-buttons','--verification-root='+root],env,timeout:60000});
try{const w=await app.firstWindow();await w.waitForSelector('#nav button');await w.waitForTimeout(2000);
 const open=async name=>{await w.locator('#nav button',{hasText:'使用說明'}).click();await w.waitForTimeout(500);const wait=app.waitForEvent('window');await w.getByRole('button',{name:/使用前須知/}).first().click();const d=await wait;await d.waitForSelector('h1');const r=await d.evaluate(()=>{const s=getComputedStyle(document.body);return [s.color,s.backgroundColor,getComputedStyle(document.documentElement).colorScheme,document.querySelector('pre').textContent.length]});if(process.env.PREVIEW_SHOTS)await d.screenshot({path:path.join(process.env.PREVIEW_SHOTS,`預覽-${name}.png`)});console.log(name,r.join(' | '));await d.close();return r.join()};
 const seen=new Set();for(const t of ['light','dark','warm']){await w.locator(`.themes [value=${t}]`).check({force:true});await w.waitForTimeout(300);seen.add(await open(t))}
 assert.deepEqual([...seen].map(x=>x.includes('dark')),[false,true,false]);assert.equal(seen.size,3);
 await w.evaluate(()=>document.documentElement.style.setProperty('--paper','url(http://x)'));const bad=await open('壞值');assert.ok(bad.startsWith('rgb(23, 57, 88),rgb(243, 248, 253)'));
 console.log('預覽視窗配色：通過')}finally{await app.evaluate(({app})=>app.quit()).catch(()=>{})}
