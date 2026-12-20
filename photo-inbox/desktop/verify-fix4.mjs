import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createPhotoService} from '../service.mjs';
const evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/stage2-fix4/verify-fix4');await mkdir(evidence,{recursive:true});
const root=await mkdtemp(path.join(tmpdir(),'pi-fix4-gui-')),destination=path.join(root,'repaired'),old='relative/receipts',payload=Buffer.from('Synthetic rerouted original bytes');await mkdir(destination);
const service=createPhotoService({appData:path.join(root,'app'),destination:old,allowInvalidDestination:true,allowNetwork:false,line:{download:async()=>new Response(payload),reply:async()=>{throw Error('must not send');}}});
service.core.setUser('synthetic-user',{name:'合成使用者',state:'approved'});service.core.ingest([{type:'message',webhookEventId:'synthetic-rerouted',timestamp:Date.now(),source:{type:'user',userId:'synthetic-user'},message:{type:'file',id:'synthetic-file',fileName:'fixture.pdf'}}]);await service.core.drain();assert.equal(service.core.records()[0].status,'pending');await service.close();
const result={checks:[],errors:[],screenshots:[]},env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-root='+root,'--verification-destination='+old],env,timeout:60000});
try{
 const win=await app.firstWindow();win.on('pageerror',e=>result.errors.push(e.message));await win.getByRole('alert').filter({hasText:'背景收件已暫停'}).waitFor();
 await win.locator('[data-page="全體設定"]').click();win.on('dialog',d=>d.accept());
 await win.evaluate(()=>{
  new MutationObserver(()=>{
   const d=document.querySelector('.theme-question[open]');
   if(d)d.querySelector('button').click();
  }).observe(document.body,{childList:true});
 });
await win.locator('[data-key="destination"]').fill(destination);await win.locator('[data-action="settings.save"]').click();await win.getByRole('status').filter({hasText:'設定已儲存'}).waitFor();
 await win.locator('[data-page="收件瀏覽"]').click();await win.getByText('原位置格式不合格，已改存到 '+destination,{exact:true}).waitFor();
 const row=(await win.evaluate(()=>window.photoInbox.invoke('receipts.list',{page:1,pageSize:10}))).rows.find(r=>r.id==='synthetic-rerouted');assert.equal(row.status,'saved');assert.equal(row.destination_actual,destination);assert.equal(row.destination_reason,'INVALID_SNAPSHOT_ROOT');assert.deepEqual(await readFile(row.original_path),payload);
 assert.equal(row.watermark_path,null);assert.equal(await win.getByRole('button',{name:'開啟浮水印',exact:true}).count(),0);
 const kindLayout=await win.locator('#receipts-body tr').filter({hasText:'file'}).locator('td').nth(1).evaluate(cell=>{
  const text=[...cell.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.includes('file')),range=document.createRange();range.selectNodeContents(text);
  const type=range.getBoundingClientRect(),badge=cell.querySelector('.pill').getBoundingClientRect();return {typeBottom:type.bottom,badgeTop:badge.top};
 });
 assert.ok(kindLayout.badgeTop>=kindLayout.typeBottom,JSON.stringify(kindLayout));result.receiptTypeLayout=kindLayout;
 result.checks.push('non-mode PDF has no watermark path/button; media type and status badge boxes do not overlap');
 await win.screenshot({path:path.join(evidence,'rerouted-receipt.png'),fullPage:true});result.screenshots.push('rerouted-receipt.png');result.checks.push('actual GUI settings save drains invalid snapshot; receipt displays actual root; original bytes unchanged');
 // Exercise the real export IPC and keep its existing allowlist (no paths or names).
 const exported=path.join(root,'errors.json');await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},exported);
 await win.locator('[data-page="首頁"]').click();await win.locator('[data-action="errors.export"]').click();await win.getByRole('status').filter({hasText:'已匯出'}).waitFor();
 const errors=JSON.parse(await readFile(exported,'utf8'));assert.equal(errors[0].destinationChange,'INVALID_SNAPSHOT_ROOT');for(const value of [destination,old,'合成使用者','synthetic-user','fixture.pdf'])assert.ok(!JSON.stringify(errors).includes(value));result.export=errors;result.checks.push('real errors.export writes reroute code without original/actual paths, names, groups, message or URL');
 assert.deepEqual(result.errors,[]);result.passed=true;
}finally{await app.close();await writeFile(path.join(evidence,'fix4-gui-results.json'),JSON.stringify(result,null,2)+'\n');}
console.log(JSON.stringify(result,null,2));
