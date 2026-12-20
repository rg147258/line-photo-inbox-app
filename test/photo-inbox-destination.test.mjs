import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,renameSync,existsSync,readFileSync,readdirSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {inspectDestination,destinationFailure} from '../photo-inbox/destination.mjs';

function fixture(t,destination,extra={}){
 const root=mkdtempSync(path.join(tmpdir(),'pi-dest-')),out=destination??path.join(root,'out');
 const service=createPhotoService({appData:path.join(root,'app'),destination:out,allowInvalidDestination:true,allowNetwork:false,line:{download:async()=>new Response('synthetic-photo'),reply:async()=>{}},...extra});
 t.after(()=>service.core.close());return {root,out,service,core:service.core};
}
const event=id=>({type:'message',webhookEventId:id,timestamp:Date.now(),source:{type:'user',userId:'synthetic-user'},message:{id,type:'image'}});
test('destination: nonexistent drive dynamically selected, startup pauses without throw and receipts stage', {skip:process.platform!=='win32'},async t=>{
 const drive=[...'ZYXWVUTSRQPONMLKJIHGFED'].find(c=>!existsSync(c+':/'));assert.ok(drive);
 const f=fixture(t,drive+':/LINE收件');assert.match(f.service.status().receiving.error,/磁碟或網路位置未連接/);assert.equal(f.service.status().receiving.paused,true);
 f.core.setUser('synthetic-user',{state:'approved'});assert.equal(f.core.ingest([event('paused')]).accepted,1);await f.core.drain();assert.equal(f.core.records().length,1);assert.equal(f.core.records()[0].status,'pending');assert.equal(readdirSync(path.join(f.root,'app','staging')).filter(n=>n.endsWith('.ready')).length,1);
});
test('destination: existing file pauses, same path restored to directory resumes',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'pi-file-')),file=path.join(root,'file');writeFileSync(file,'synthetic');
 const f=fixture(t,file);assert.match(f.service.status().receiving.error,/這個路徑是檔案不是資料夾/);
 unlinkSync(file);mkdirSync(file);f.core.checkDestination();await f.core.drain();assert.deepEqual(f.service.status().receiving,{paused:false,error:null});
});
test('destination: Windows ACL denies actual write, restores ACL and resumes',{skip:process.platform!=='win32'},async t=>{
 const folder=mkdtempSync(path.join(tmpdir(),'pi-acl-'));
 const sid=execFileSync(path.join(process.env.SystemRoot,'System32','whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8'}).match(/S-1-[\d-]+/)?.[0];assert.ok(sid);
 let denied=false;
 try{
  try{execFileSync(path.join(process.env.SystemRoot,'System32','icacls.exe'),[folder,'/deny',`*${sid}:(OI)(CI)(W)`],{encoding:'utf8'});denied=true;}
  catch(error){t.skip('icacls 無法建立拒絕寫入 ACL：'+error.status);return;}
  let blocked=false;try{writeFileSync(path.join(folder,'must-not-write'),'test');}catch(error){blocked=['EACCES','EPERM'].includes(error.code);}
  if(!blocked){t.skip('目前權限未實際阻止寫入，不能視為通過');return;}
  const f=fixture(t,folder);assert.match(f.service.status().receiving.error,/沒有寫入權限/);assert.equal(f.service.status().receiving.paused,true);
  execFileSync(path.join(process.env.SystemRoot,'System32','icacls.exe'),[folder,'/remove:d',`*${sid}`]);denied=false;f.core.checkDestination();await f.core.drain();assert.equal(f.service.status().receiving.paused,false);
 }finally{if(denied)execFileSync(path.join(process.env.SystemRoot,'System32','icacls.exe'),[folder,'/remove:d',`*${sid}`]);for(const name of readdirSync(folder))unlinkSync(path.join(folder,name));rmdirSync(folder);}
});
test('destination: disconnect during download retains staged bytes; reconnect drain exactly once',async t=>{
 let downloads=0;const f=fixture(t,undefined,{line:{download:async()=>{downloads++;renameSync(f.out,f.out+'.offline');return new Response('synthetic-photo');},reply:async()=>{}}});
 f.core.setUser('synthetic-user',{state:'approved'});f.core.ingest([event('offline')]);await f.core.drain();
 assert.equal(f.core.records()[0].status,'pending');assert.equal(f.service.status().receiving.paused,true);
 const staged=path.join(f.root,'app','staging');assert.equal(readdirSync(staged).filter(n=>n.endsWith('.ready')).length,1);
 await f.core.drain();assert.equal(downloads,1);renameSync(f.out+'.offline',f.out);
 f.core.checkDestination();await Promise.all([f.core.drain(),f.core.drain()]);const row=f.core.records()[0];assert.equal(row.status,'saved');assert.equal(readFileSync(row.original_path,'utf8'),'synthetic-photo');
 await f.core.drain();f.core.ingest([event('offline')]);await f.core.drain();assert.equal(downloads,1);assert.equal(f.core.records().length,1);assert.equal(readdirSync(path.dirname(row.original_path)).length,1);
});
test('destination: missing current directory is not silently recreated; pending snapshot waits for original root',async t=>{
 const f=fixture(t);f.core.setUser('synthetic-user',{state:'approved'});f.core.ingest([event('queued')]);renameSync(f.out,f.out+'.offline');
 await f.core.drain();assert.equal(f.core.records()[0].status,'pending');assert.equal(existsSync(f.out),false);
 const other=path.join(f.root,'other');mkdirSync(other);f.core.settings.updateGlobal({destination:other});assert.equal(f.service.status().receiving.paused,true);
 renameSync(f.out+'.offline',f.out);f.core.checkDestination();await f.core.drain();assert.equal(f.core.records()[0].status,'saved');assert.ok(f.core.records()[0].original_path.startsWith(f.out));
});
test('destination: write probe errors expose safe code, format error remains distinct',()=>{
 assert.match(inspectDestination('relative'),/收件根目錄/);assert.match(destinationFailure({code:'ENOSPC'}),/存檔位置目前無法使用.*ENOSPC/);
});
test('destination: durable pending receipt survives process-core restart while disconnected',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'pi-restart-')),out=path.join(root,'out'),appData=path.join(root,'app');let downloads=0;
 const options={appData,destination:out,allowInvalidDestination:true,allowNetwork:false,line:{download:async()=>{downloads++;return new Response('durable-bytes');},reply:async()=>{}}};
 let service=createPhotoService(options);
 try{
  service.core.setUser('synthetic-user',{state:'approved'});service.core.ingest([event('restart')]);renameSync(out,out+'.offline');await service.core.drain();service.core.close();
  service=createPhotoService(options);assert.equal(service.status().receiving.paused,true);assert.equal(existsSync(out),false);renameSync(out+'.offline',out);service.core.checkDestination();await service.core.drain();await service.core.drain();
  assert.equal(service.core.records()[0].status,'saved');assert.equal(downloads,1);assert.equal(readFileSync(service.core.records()[0].original_path,'utf8'),'durable-bytes');
 }finally{service.core.close();}
});
test('destination: shutdown drain waits for active download even after destination disconnects',async t=>{
 let release,started;const downloading=new Promise(resolve=>started=resolve),ready=new Promise(resolve=>release=resolve);
 const f=fixture(t,undefined,{line:{download:async()=>{started();await ready;return new Response('in-flight');},reply:async()=>{}}});
 f.core.setUser('synthetic-user',{state:'approved'});f.core.ingest([event('in-flight')]);
 const first=f.core.drain();await downloading;renameSync(f.out,f.out+'.offline');let finished=false;
 const shutdown=f.core.drain().then(()=>{finished=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);
 release();await Promise.all([first,shutdown]);assert.equal(f.core.records()[0].status,'pending');
 renameSync(f.out+'.offline',f.out);f.core.checkDestination();await f.core.drain();assert.equal(f.core.records()[0].status,'saved');
});
test('destination: disconnect during watermark retains original and resumes without duplicate download',async t=>{
 let renders=0,downloads=0;
 const f=fixture(t,undefined,{line:{download:async()=>{downloads++;return new Response('original');},reply:async()=>{}},renderer:async({outputPath})=>{renders++;if(renders===1)renameSync(f.out,f.out+'.offline');writeFileSync(outputPath,'synthetic-watermark');}});
 f.core.setUser('synthetic-user',{state:'approved'});
 f.core.ingest([{...event('start-mode'),type:'postback',postback:{data:'photo:start'}},event('watermark-offline')]);await f.core.drain();
 assert.equal(f.core.records().at(-1).status,'pending');assert.equal(f.service.status().receiving.paused,true);
 renameSync(f.out+'.offline',f.out);f.core.checkDestination();await f.core.drain();await f.core.drain();
 const row=f.core.records().at(-1);assert.equal(row.status,'saved');assert.equal(downloads,1);assert.equal(renders,2);
 assert.equal(readFileSync(row.original_path,'utf8'),'original');assert.equal(readFileSync(row.watermark_path,'utf8'),'synthetic-watermark');assert.equal(readdirSync(path.dirname(row.original_path)).length,2);
});
