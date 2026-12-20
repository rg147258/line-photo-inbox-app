// 合成 Windows Electron 驗收：大型原件／浮水印預覽與目前收件資料夾開啟。
import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const argument=name=>process.argv.find(value=>value.startsWith('--'+name+'='))?.slice(name.length+3);
const evidence=path.resolve(argument('evidence')||'verification/fix5/desktop');await mkdir(evidence,{recursive:true});
const root=await mkdtemp(path.join(tmpdir(),'pi-fix5-')),destination=path.join(root,'receipts'),env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const result={scope:'合成資料；Windows Electron 真實預覽視窗；未連正式 LINE',testName:'後台大型原件與浮水印不經 data URL',images:[],text:null,folder:null,security:null,errors:[],passed:false};
const app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-buttons','--verification-root='+root,'--verification-destination='+destination],env,timeout:60000});
let win;
try{
 win=await app.firstWindow();win.on('pageerror',error=>result.errors.push(error.message));await win.getByText('最後收到資料',{exact:true}).waitFor({timeout:60000});
 await win.locator('[data-page="收件瀏覽"]').click();await win.locator('h1').filter({hasText:'收件瀏覽'}).waitFor();
 for(const sizeMb of [3,9,19])for(const extension of ['jpg','png'])for(const variant of ['original_path','watermark_path']){
  const id=`large-${sizeMb}mb-${extension}`,next=app.waitForEvent('window',{timeout:20000});
  await win.locator(`[data-open="${id}"][data-variant="${variant}"]`).click();const preview=await next;
  await preview.locator('img').waitFor({timeout:20000});const dimensions=await preview.locator('img').evaluate(image=>({naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight}));
  assert.ok(dimensions.naturalWidth>0&&dimensions.naturalHeight>0,`${sizeMb} MB ${extension} ${variant} 圖片未解碼`);
  if(!result.security){
   const preferences=await app.evaluate((electron,title)=>electron.BrowserWindow.getAllWindows().find(window=>window.getTitle()===title)?.webContents.getLastWebPreferences(),await preview.title());
   const pageSecurity=await preview.evaluate(()=>({requireUnavailable:typeof require==='undefined',bridgeUnavailable:typeof window.photoInbox==='undefined',csp:document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content||''}));
   const before=(await app.windows()).length;await preview.evaluate(()=>window.open('https://example.com'));await preview.waitForTimeout(100);assert.equal((await app.windows()).length,before);
   const authorizedUrl=preview.url();await preview.evaluate(()=>{const link=document.createElement('a');link.href='https://example.com';document.body.append(link);link.click();});await preview.waitForTimeout(100);assert.equal(preview.url(),authorizedUrl);
   assert.deepEqual({sandbox:preferences.sandbox,contextIsolation:preferences.contextIsolation,nodeIntegration:preferences.nodeIntegration,webSecurity:preferences.webSecurity},{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true});
   assert.equal(pageSecurity.requireUnavailable,true);assert.equal(pageSecurity.bridgeUnavailable,true);assert.match(pageSecurity.csp,/default-src 'none'/);result.security={...pageSecurity,preferences:{sandbox:preferences.sandbox,contextIsolation:preferences.contextIsolation,nodeIntegration:preferences.nodeIntegration,webSecurity:preferences.webSecurity},newWindowBlocked:true,navigationBlocked:true};
  }
  result.images.push({sizeMb,extension,variant,...dimensions,urlLength:preview.url().length});await preview.close();
 }
 {
  const next=app.waitForEvent('window',{timeout:20000});await win.locator('[data-open="large-3mb-txt"][data-variant="original_path"]').click();const preview=await next;
  await preview.locator('pre').waitFor({timeout:20000});const startsCorrectly=(await preview.locator('pre').innerText()).startsWith('大型文字預覽驗收');assert.equal(startsCorrectly,true);
  result.text={sizeMb:3,startsCorrectly,urlLength:preview.url().length};await preview.close();
 }
 await app.evaluate(({shell})=>{globalThis.__fix5OpenPaths=[];shell.openPath=async target=>{globalThis.__fix5OpenPaths.push(target);return '';};});
 await win.locator('[data-page="全體設定"]').click();await win.locator('h1').filter({hasText:'全體設定'}).waitFor();await win.getByRole('button',{name:'開啟檔案位置'}).click();
 await win.locator('#notice').filter({hasText:'已開啟目前生效的收件資料夾'}).waitFor();const openPaths=await app.evaluate(()=>globalThis.__fix5OpenPaths);
 assert.deepEqual(openPaths,[destination]);result.folder={requested:destination,openPathArgument:openPaths[0],exact:true};
 await app.evaluate(({shell})=>{shell.openPath=async()=> '合成檔案總管錯誤';});await win.getByRole('button',{name:'開啟檔案位置'}).click();await win.locator('#notice').filter({hasText:'無法開啟收件資料夾：合成檔案總管錯誤'}).waitFor();result.folder.failureMessage='無法開啟收件資料夾：合成檔案總管錯誤';
 result.passed=true;
}catch(error){result.error=error.stack;throw error;}
finally{await writeFile(path.join(evidence,'fix5-gui-results.json'),JSON.stringify(result,null,2)+'\n');await app.close();}
console.log(JSON.stringify(result,null,2));
