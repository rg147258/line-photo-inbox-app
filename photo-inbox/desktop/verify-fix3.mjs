import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import {mkdtemp,mkdir,writeFile,readFile,rename,open,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createPhotoService} from '../service.mjs';
import {DESTINATION_RECHECK_MS} from '../destination.mjs';

const evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/stage2-fix3');
await mkdir(evidence,{recursive:true});
const root=await mkdtemp(path.join(tmpdir(),'pi-fix3-gui-')),folder=path.join(root,'app'),destination=path.join(root,'destination');
await writeFile(destination,'synthetic destination blocker');
const payloads={image:Buffer.from('Synthetic complete original image bytes\0\xff'),file:Buffer.from('Synthetic complete original file bytes\0\xfe')};
const digest=value=>createHash('sha256').update(value).digest('hex');
const line={async download(message){return new Response(payloads[message.id]);},async reply(){throw Error('No reply expected');}};
const service=createPhotoService({appData:folder,destination,allowNetwork:false,line});
service.core.setUser('synthetic-user',{name:'合成使用者',state:'approved'});
const events=['image','file'].map(type=>({webhookEventId:'synthetic-staged-'+type,timestamp:Date.now(),type:'message',source:{type:'user',userId:'synthetic-user'},message:{type,id:type,...(type==='file'?{fileName:'synthetic.bin'}:{})}}));
assert.deepEqual(service.core.ingest(events),{accepted:2});await service.core.drain();
assert.equal(service.status().staged,2);assert.equal((await readdir(path.join(folder,'staging'))).filter(n=>n.endsWith('.ready')).length,2);
await service.close();
const result={synthetic:true,checks:[],screenshots:[],errors:[]};
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-root='+root,'--verification-destination='+destination],env,timeout:60000});
try{
 const win=await app.firstWindow();win.on('pageerror',error=>result.errors.push(error.message));
 const staged=win.getByRole('alert').filter({hasText:'已暫存 2 筆，恢復後補存'});await staged.waitFor();
 const shot=async name=>{await win.evaluate(()=>window.scrollTo(0,0));await win.screenshot({path:path.join(evidence,name),fullPage:true});result.screenshots.push(name);};
 await shot('paused-staged-home.png');result.checks.push('paused image and file downloaded locally; real Electron reload displays 已暫存 2 筆，恢復後補存');
 // Observe actual paused destination inspections, including the live desktop timer.
 await app.evaluate(({},target)=>{
  const fs=process.getBuiltinModule('fs'),originalStat=fs.statSync,originalWrite=fs.writeFileSync;
  globalThis.fix3Start=Date.now();globalThis.fix3Checks=[];globalThis.fix3ProbeWrites=[];
  fs.statSync=function(file,...args){if(String(file)===target)globalThis.fix3Checks.push(Date.now()-globalThis.fix3Start);return originalStat.call(this,file,...args);};
  fs.writeFileSync=function(file,...args){if(String(file).includes('.photo-inbox-check-'))globalThis.fix3ProbeWrites.push(Date.now()-globalThis.fix3Start);return originalWrite.call(this,file,...args);};
  process.getBuiltinModule('module').syncBuiltinESMExports();
 },destination);
 await new Promise(resolve=>setTimeout(resolve,50000));
 const pausedChecks=await app.evaluate(()=>globalThis.fix3Checks);
 assert.ok(pausedChecks.length>=2,JSON.stringify(pausedChecks));
 const intervals=pausedChecks.slice(1).map((time,index)=>time-pausedChecks[index]);
 for(const interval of intervals)assert.ok(interval>=10000&&interval<=30000,`重檢間隔 ${interval} ms`);
 assert.equal(DESTINATION_RECHECK_MS,15000);
 result.paused={durationMs:50000,configuredIntervalMs:DESTINATION_RECHECK_MS,inspectionElapsedMs:pausedChecks,intervalsMs:intervals};
 result.checks.push('real paused desktop timer rechecks at intervals between 10 and 30 seconds');
 // Logical 1 GB padding with sparse file allocation; no real media or 1 GB payload.
 const padding=path.join(folder,'synthetic-quota-padding');await writeFile(padding,'');
 if(process.platform==='win32')execFileSync('fsutil',['sparse','setflag',padding],{windowsHide:true});
 const paddingHandle=await open(padding,'r+');await paddingHandle.truncate(1024**3);await paddingHandle.close();
 await win.getByRole('alert').filter({hasText:'本機暫存已達上限（1 GB），已停止接受新附件'}).waitFor();
 const blocked=await win.evaluate(()=>window.photoInbox.invoke('state'));assert.equal(blocked.status.quota.limit,1024**3);assert.equal(blocked.status.quota.blocked,true);
 await shot('staging-limit-home.png');result.quota={limitBytes:blocked.status.quota.limit,usedBytes:blocked.status.quota.used,blocked:true,padding:'synthetic sparse file, logical size 1 GB'};
 result.checks.push('real production 1 GB limit warning visible on home page');
 // Free local quota and restore precisely the original snapshot destination.
 const preservedPadding=path.join(root,'synthetic-quota-padding-preserved');await rename(padding,preservedPadding);
 const released=await open(preservedPadding,'r+');await released.truncate(0);await released.close();
 await rename(destination,destination+'.blocker-preserved');await mkdir(destination);
 await win.getByRole('button',{name:'重新檢查',exact:true}).click();
 await win.waitForFunction(async()=>{const state=await window.photoInbox.invoke('state'),receipts=await window.photoInbox.invoke('receipts.list',{page:1,pageSize:10});return !state.status.receiving.paused&&receipts.rows.length===2&&receipts.rows.every(row=>row.status==='saved');},{},{timeout:30000});
 let recovered=await win.evaluate(async()=>({state:await window.photoInbox.invoke('state'),rows:(await window.photoInbox.invoke('receipts.list',{page:1,pageSize:10})).rows}));
 assert.equal(recovered.state.status.quota.blocked,false);assert.equal(recovered.state.status.staged,0);
 result.recovered=[];
 for(const row of recovered.rows){const actual=digest(await readFile(row.original_path));assert.equal(actual,digest(payloads[row.kind]));result.recovered.push({id:row.id,kind:row.kind,sha256:actual,status:row.status});}
 const originalPaths=recovered.rows.map(row=>row.original_path);
 await win.getByRole('button',{name:'重新檢查',exact:true}).click();recovered=await win.evaluate(async()=>({state:await window.photoInbox.invoke('state'),rows:(await window.photoInbox.invoke('receipts.list',{page:1,pageSize:10})).rows}));assert.deepEqual(recovered.rows.map(row=>row.original_path),originalPaths);
 async function files(directory){const result=[];for(const entry of await readdir(directory,{withFileTypes:true})){const name=path.join(directory,entry.name);if(entry.isDirectory())result.push(...await files(name));else result.push(name);}return result;}
 assert.deepEqual((await files(destination)).sort(),originalPaths.slice().sort());
 assert.equal((await readdir(path.join(folder,'staging'))).length,0);
 result.checks.push('manual recheck restores both immutable destinations; SHA-256 matches originals; repeated recheck creates no duplicates; staging released');
 await shot('recovered-home.png');
 await app.evaluate(()=>{globalThis.fix3ProbeWrites=[];globalThis.fix3Start=Date.now();});
 await new Promise(resolve=>setTimeout(resolve,6650));
 const healthyProbes=await app.evaluate(()=>globalThis.fix3ProbeWrites);assert.equal(healthyProbes.length,0);
 result.healthy={durationMs:6650,createdProbeFiles:healthyProbes.length};result.checks.push('actual healthy Electron desktop creates zero destination probes in 6650 ms');
 assert.deepEqual(result.errors,[]);result.passed=true;
}finally{await app.close();await writeFile(path.join(evidence,'fix3-gui-results.json'),JSON.stringify(result,null,2)+'\n');}
console.log(JSON.stringify(result,null,2));
