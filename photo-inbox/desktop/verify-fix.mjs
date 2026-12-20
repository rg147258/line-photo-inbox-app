// Isolated stage-2 regression acceptance. No credentials, LINE or network listener.
import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import assert from 'node:assert/strict';

const evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/stage2-fix');
await mkdir(evidence,{recursive:true});
const results={checks:[],contrast:[],screenshots:[],errors:[]};
function luminance(rgb){return rgb.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);}
function ratio(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
for(const invalid of [path.parse(path.resolve('.')).root+'x'.repeat(130),'relative/receipts']){
 const root=await mkdtemp(path.join(tmpdir(),'pi-err-')),destination=path.join(root,'fixed');await mkdir(destination);
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 let app;
 try{
  app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-root='+root,'--verification-destination='+invalid],env,timeout:60000});
  const win=await app.firstWindow();win.on('pageerror',e=>results.errors.push(e.message));
  await win.getByRole('alert').filter({hasText:'背景收件已暫停'}).waitFor();
  const state=()=>win.evaluate(()=>window.photoInbox.invoke('state'));
  const before=await state(),receipts=await win.evaluate(()=>window.photoInbox.invoke('receipts.list',{page:1,pageSize:10}));assert.equal(before.global.destination,invalid);assert.equal(before.status.receiving.paused,true);assert.match(before.status.receiving.error,/收件根目錄/);assert.equal(receipts.rows.length,0);
  const shot=async name=>{await win.screenshot({path:path.join(evidence,name+'.png')});results.screenshots.push(name+'.png');};
  if(path.isAbsolute(invalid))await shot('invalid-root-home');
  await win.locator('[data-page="全體設定"]').click();await win.getByRole('alert').filter({hasText:'背景收件已暫停'}).waitFor();assert.equal((await state()).status.receiving.paused,true);
  assert.equal(await win.locator('[data-key="destination"]').inputValue(),invalid);
  assert.equal(await win.evaluate(async()=>{const s=await window.photoInbox.invoke('state');try{await window.photoInbox.invoke('settings.preview',s.global);return false;}catch{return true;}}),true);
  if(path.isAbsolute(invalid))await shot('invalid-root-settings');
  win.on('dialog',d=>d.accept());
 await win.evaluate(()=>{
  new MutationObserver(()=>{
   const d=document.querySelector('.theme-question[open]');
   if(d)d.querySelector('button').click();
  }).observe(document.body,{childList:true});
 });
await win.locator('[data-key="destination"]').fill(destination);await win.locator('[data-action="settings.save"]').click();
  await win.getByRole('status').filter({hasText:'設定已儲存'}).waitFor();assert.deepEqual((await state()).status.receiving,{paused:false,error:null});assert.equal(await win.getByRole('alert').count(),0);
  results.checks.push((path.isAbsolute(invalid)?'overlong':'relative')+': Electron opened, home/settings API error, paused, actual GUI save recovered in same process');
  if(path.isAbsolute(invalid)){
   for(const [label,num] of [['首頁','01'],['浮水印設計器','06']]){
    await win.locator(`[data-page="${label}"]`).click();
 if(num==='06')await win.waitForFunction(()=>document.querySelector('#preview')?.src.startsWith('data:image/jpeg'));
    const badge=win.locator('nav button.active .badge-num');assert.equal(await badge.textContent(),num);
    for(const hover of [false,true]){
     if(hover)await badge.hover();else await win.locator('h1').hover();
     const colors=await badge.evaluate(el=>{const s=getComputedStyle(el);return {color:s.color,background:s.backgroundColor};});
     const contrast=ratio(colors.color,colors.background);assert.ok(contrast>=4.5,JSON.stringify({colors,contrast}));results.contrast.push({page:num,hover,...colors,ratio:contrast});
    }
    await shot('nav-active-'+num);
   }
  }
 }finally{if(app)await app.close();await rm(root,{recursive:true,force:true});}
}
assert.deepEqual(results.errors,[]);results.passed=true;
await writeFile(path.join(evidence,'fix-gui-results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
