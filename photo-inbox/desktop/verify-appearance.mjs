import {_electron} from 'playwright-core';
import executablePath from 'electron';
import {mkdtemp,writeFile,readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';

const root=await mkdtemp(path.join(os.tmpdir(),'appearance31-'));
const output=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'.git/appearance31');
await mkdir(output,{recursive:true});
const image=path.join(root,'photo.png'),pack=path.join(root,'offline.json');
const canvas=createCanvas(70,40);
canvas.getContext('2d').fillRect(0,0,30,32);
await writeFile(image,await canvas.encode('png'));
// 僅在合成驗證程序擷取實際交給 Tray 的選單，正式程式不加測試入口。
const entry=path.join(root,'tray.cjs');
await writeFile(entry,`
 const {Tray}=require('electron');
 const set=Tray.prototype.setContextMenu;
 Tray.prototype.setContextMenu=function(menu){globalThis.trayMenu=menu;return set.call(this,menu);};
 import('${pathToFileURL(path.resolve('photo-inbox/desktop/main.mjs')).href}');
`);
const env={...process.env};
delete env.ELECTRON_RUN_AS_NODE;
const errors=[],requests=[];
async function run(name,task){
  const app=await _electron.launch({executablePath,args:[entry,'--synthetic-verification','--verification-root='+path.join(root,name)],env});
  try{
    const w=await app.firstWindow();
    w.setDefaultTimeout(7000);
    w.on('pageerror',err=>{errors.push(err.message);console.log(err.message);});
    w.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.method());});
    await w.getByText('最後收到資料',{exact:true}).waitFor();
    await w.context().setOffline(true);
    await app.evaluate(({dialog},{image,pack})=>{
      dialog.showOpenDialog=async(_window,options)=>({filePaths:[options.title==='選擇圖片'?image:pack]});
      dialog.showSaveDialog=async()=>({filePath:pack});
    },{image,pack});
    await task(w,app);
  }finally{await app.close();}
}
async function edit(w){
  await w.click('[data-page="全體設定"]');
  await w.click('#open-appearance');
}
async function keep(w){
  await w.click('#ap-apply');
  await w.locator('.theme-question button').filter({hasText:'保留'}).click();
  await w.waitForFunction(()=>!document.querySelector('.theme-question')&&document.querySelector('#appearance-name').textContent==='工地橘');
  await w.waitForFunction(async()=> (await window.photoInbox.invoke('appearance',{op:'read'})).active==='工地橘');
}
await run('one',async w=>{
  await edit(w);
  for(const base of ['dark','warm','light','blank']){
    await w.selectOption('#ap-art',base);
    if(base!=='blank'){
      assert.equal(await w.inputValue('[data-key="paper"]'),{dark:'#142234',warm:'#f3ebd8',light:'#f3f8fd'}[base]);
    }
  }
  await w.fill('#ap-name','工地橘');
  await w.fill('#ap-color','#eb7418');
  await w.click('[data-image="portrait"]');
  await w.locator('#ap-pictures img').waitFor();
  await w.selectOption('#ap-mode','advanced');
  await w.locator('#ap-advanced summary').last().click();
  await w.fill('[data-label="refresh"]','更新一下');
  await w.locator('#ap-advanced summary').last().click();
  await w.locator('#appearance').evaluate(el=>el.scrollTop=0);
  await w.screenshot({path:path.join(output,'editor.png')});
  await w.click('#ap-export');
  await w.keyboard.press('Enter');
  await w.waitForTimeout(300);
  assert.equal(JSON.parse(await readFile(pack,'utf8')).name,'工地橘');
  await keep(w);
  assert.equal(await w.textContent('#refresh'),'更新一下');
  assert.equal(await w.getAttribute('#refresh','title'),'原名：重新整理');
  await w.click('#refresh');
  await w.waitForSelector('.theme-question',{state:'detached'});
  console.log('export ok');
});
await run('clean',async w=>{
  await edit(w);
  await w.click('#ap-import');
  await w.locator('#ap-pictures img').waitFor();
  await keep(w);
  console.log('import ok');
});
await run('clean',async(w,app)=>{
  assert.equal(await w.textContent('#refresh'),'更新一下');
  const snapshot=()=>w.evaluate(()=>window.photoInbox.invoke('appearance',{op:'read'}));
  const before=await snapshot();
  assert.deepEqual(before.list[0],JSON.parse(await readFile(pack,'utf8')));
  for(const color of ['#eb7418','#101010','#ee77bb']){
   await edit(w);
   await w.fill('#ap-color',color);
   if(color==='#101010')await w.check('#ap-dark');
   await keep(w);
   for(const page of await w.locator('[data-page]').all()){
    await page.click();
    await w.waitForTimeout(100);
    const check=await w.evaluate(()=>{
      const style=getComputedStyle(document.documentElement);
      return {blank:getComputedStyle(document.querySelector('aside'),'::before').backgroundImage,
        paper:style.getPropertyValue('--paper').trim(),wide:document.documentElement.scrollWidth>innerWidth};
    });
    assert.equal(check.blank,'none');
    assert.equal(check.paper,(await snapshot()).list[0].colors.paper);
    assert(!check.wide);
   }
  }
  const last=await snapshot();
  await edit(w);
  await w.fill('#ap-name','不保留');
  await w.click('#ap-apply');
  await w.locator('.theme-question').waitFor();
  await w.locator('.theme-question').waitFor({state:'detached',timeout:18000});
  await w.waitForFunction(()=>!document.querySelector('.theme-question')&&document.querySelector('#appearance-name').textContent==='工地橘');
  assert.deepEqual(await snapshot(),last);
  await edit(w);
  await w.locator('#appearance details').last().locator('summary').click();
  await w.fill('#ap-ai','{"version":1}');
  await w.click('#ap-paste');
  await w.locator('#ap-error').filter({hasText:'已維持原本外觀'}).waitFor();
  assert.deepEqual(await snapshot(),last);
  await w.fill('[data-key="warning"]','#882244');
  await w.fill('[data-key="success"]','#882244');
  await w.fill('[data-key="error"]','#882244');
  assert.match(await w.textContent('#ap-check'),/狀態色近似/);
  assert.match(await w.textContent('#ap-preview'),/✕ 錯誤.*⚠ 警告.*✓ 完成/s);
  await w.fill('[data-key="ink"]',await w.inputValue('[data-key="paper"]'));
  assert.match(await w.textContent('#ap-check'),/ink.*4.5/);
  await w.click('#ap-adjust');
  assert.equal(await w.locator('#appearance [aria-invalid=true]').count(),0);
  await w.click('#ap-remove');
  await w.keyboard.press('Escape');
  await w.waitForTimeout(100);
  assert.deepEqual(await snapshot(),last);
  await app.evaluate(async()=>globalThis.trayMenu.items.find(x=>x.label==='恢復預設外觀').click());
  await w.waitForFunction(()=>!document.documentElement.hasAttribute('data-custom'));
  assert.equal((await snapshot()).official,'light');
  await edit(w);
  await w.click('#ap-reset');
  await w.waitForFunction(()=>!document.documentElement.hasAttribute('data-custom'));
  assert.equal(await w.textContent('#refresh'),'重新整理');
  console.log('restart / timeout / cancel / reset ok');
});
assert.deepEqual(errors,[]);
assert.deepEqual(requests,[]);
console.log('renderer HTTP(S)',requests.length);
