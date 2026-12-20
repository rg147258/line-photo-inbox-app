import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import {existsSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/stage2-fix2');
await mkdir(evidence,{recursive:true});
const root=await mkdtemp(path.join(tmpdir(),'pi-fix2-'));
const missing=[...'ZYXWVUTSRQPONMLKJIHGFED'].find(c=>!existsSync(c+':/'));
assert.ok(missing,'需要不存在的磁碟代號');
const file=path.join(root,'a-file');await writeFile(file,'synthetic');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const args=destination=>[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-root='+root,'--verification-destination='+destination];
const results={checks:[],screenshots:[],errors:[]};
if(process.argv.includes('--baseline')){
 for(const destination of [missing+':/LINE收件',file]){
  let outcome;
  try{const app=await electron.launch({executablePath:electronPath,args:args(destination),env,timeout:15000});await app.close();assert.fail('baseline should exit');}
  catch(error){outcome={destination,launchError:error.message};}
  assert.match(outcome.launchError,/exitCode=1/);assert.match(outcome.launchError,destination===file?/EEXIST/:/ENOENT/);results.checks.push(outcome);
  await rename(path.join(root,'app'),path.join(root,'baseline-app-'+results.checks.length));
 }
}else{
 for(const [label,destination,reason] of [['missing-drive',missing+':/LINE收件','磁碟或網路位置未連接'],['file-path',file,'這個路徑是檔案不是資料夾']]){
  const app=await electron.launch({executablePath:electronPath,args:args(destination),env,timeout:60000});
  try{
   const win=await app.firstWindow();win.on('pageerror',e=>results.errors.push(e.message));
   await win.getByRole('alert').filter({hasText:reason}).waitFor();
   const shot=async suffix=>{const name=label+'-'+suffix+'.png';await win.screenshot({path:path.join(evidence,name)});results.screenshots.push(name);};
   await shot('home');await win.locator('[data-page="全體設定"]').click();await win.getByRole('alert').filter({hasText:reason}).waitFor();
   await win.getByRole('button',{name:'重新檢查',exact:true}).click();await win.getByRole('alert').filter({hasText:reason}).waitFor();
   if(label==='missing-drive')await shot('settings');
   if(label==='file-path'){
    await rename(file,file+'.old');await mkdir(file);
    // Timer recovers without clicking or restarting. Both pages update in place.
    await win.waitForFunction(()=>!document.querySelector('[role="alert"]'),{},{timeout:35000});
   }else{
    const fixed=path.join(root,'fixed');await mkdir(fixed,{recursive:true});win.on('dialog',d=>d.accept());
 await win.evaluate(()=>{
  new MutationObserver(()=>{
   const d=document.querySelector('.theme-question[open]');
   if(d)d.querySelector('button').click();
  }).observe(document.body,{childList:true});
 });

    await win.locator('[data-key="destination"]').fill(fixed);await win.locator('[data-action="settings.save"]').click();
    await win.getByRole('status').filter({hasText:'設定已儲存'}).waitFor();
   }
   await win.locator('[data-page="首頁"]').click();await win.waitForFunction(()=>!document.querySelector('[role="alert"]'));
   assert.deepEqual((await win.evaluate(()=>window.photoInbox.invoke('state'))).status.receiving,{paused:false,error:null});await shot('recovered-home');
   results.checks.push(label+': opened, paused with reason, recheck, recovered in same process');
  }finally{await app.close();}
  // Fresh isolated state for the next launch.
  if(label==='missing-drive')await rename(path.join(root,'app'),path.join(root,'previous-app'));
 }
}
assert.deepEqual(results.errors,[]);results.passed=true;
await writeFile(path.join(evidence,process.argv.includes('--baseline')?'baseline-electron.json':'fix2-gui-results.json'),JSON.stringify(results,null,2));
console.log(JSON.stringify(results,null,2));
