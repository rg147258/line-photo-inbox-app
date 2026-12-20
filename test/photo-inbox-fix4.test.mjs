import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {buildPaths} from '../photo-inbox/naming.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(t,old='relative/receipts',extra={}){
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'pi-fix4-'))),out=path.join(root,'out'),appData=path.join(root,'app'),media=Buffer.from('synthetic complete bytes\0\xff','latin1');fs.mkdirSync(out);
 let downloads=0;
 const options={appData,destination:old,allowInvalidDestination:true,allowNetwork:false,line:{download:async()=>{downloads++;return new Response(media);},reply:async()=>{throw Error('must not send');}}};
 Object.assign(options,extra);let service=createPhotoService(options);service.core.setUser('synthetic-user',{name:'合成人員',state:'approved'});t.after(()=>service.core.close());
 const event=id=>({type:'message',webhookEventId:id,timestamp:Date.UTC(2026,10,28,1,2,3),source:{type:'user',userId:'synthetic-user'},message:{type:'file',id,fileName:'fixture.pdf'}});
 return {root,out,appData,media,event,get service(){return service;},get c(){return service.core;},downloads:()=>downloads,reopen(){service.core.close();service=createPhotoService(options);}};
}
for(const invalid of ['relative/receipts','','C:\\'+ 'x'.repeat(130),path.parse(path.resolve('.')).root+'a/../b'])test('fix4: invalid snapshot reroutes durably without changing snapshot: '+JSON.stringify(invalid),async t=>{
 const f=fixture(t,invalid),e=f.event('synthetic');f.c.ingest([e]);await f.c.drain();assert.equal(f.c.records()[0].status,'pending');
 f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();let row=f.c.records()[0];assert.equal(row.status,'saved');assert.equal(row.snapshot.destination,invalid);assert.equal(row.destination_original,invalid);assert.equal(row.destination_actual,f.out);assert.equal(row.destination_reason,'INVALID_SNAPSHOT_ROOT');assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));
 const original=row.original_path;f.reopen();f.c.checkDestination();f.c.ingest([e]);await f.c.drain();row=f.c.records()[0];assert.equal(row.destination_actual,f.out);assert.equal(row.snapshot.destination,invalid);assert.equal(row.original_path,original);assert.equal(f.downloads(),1);assert.equal(fs.readdirSync(path.dirname(original)).length,1);
 const exported=f.service.exportErrors();assert.equal(exported.length,1);assert.equal(exported[0].destinationChange,'INVALID_SNAPSHOT_ROOT');const serialized=JSON.stringify(exported);for(const privateValue of ['synthetic-user','fixture.pdf','合成人員',f.out,invalid].filter(Boolean))assert.ok(!serialized.includes(privateValue));
 let opened;const controller=createController({service:f.service,folder:f.appData,credentials:{status:async()=>({})},dialogs:{},openFile:file=>{opened=file;return true;}});assert.equal(await controller.invoke('file.open',{id:row.id,variant:'original_path'}),true);assert.equal(opened,original);
});

test('fix4: invalid snapshot and invalid global remain pending',async t=>{
 const f=fixture(t);f.c.ingest([f.event('both-invalid')]);await f.c.drain();f.c.checkDestination();await f.c.drain();const row=f.c.records()[0];assert.equal(row.status,'pending');assert.equal(row.original_path,null);assert.equal(row.destination_actual,null);assert.equal(fs.readdirSync(path.join(f.appData,'staging')).filter(n=>n.endsWith('.ready')).length,1);assert.deepEqual(fs.readdirSync(f.out),[]);
});
for(const kind of ['missing','file'])test('fix4: valid '+kind+' snapshot never reroutes to repaired global',async t=>{
 const root=fs.mkdtempSync(path.join(tmpdir(),'pi-offline-')),old=path.join(root,'original');if(kind==='file')fs.writeFileSync(old,'synthetic blocker');
 const f=fixture(t,old); // startup may create a missing folder; simulate disconnection after initialization.
 if(kind==='missing')fs.renameSync(old,old+'.disconnected');f.c.checkDestination();f.c.ingest([f.event('offline')]);await f.c.drain();f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();let row=f.c.records()[0];assert.equal(row.status,'pending');assert.equal(row.snapshot.destination,old);assert.equal(row.destination_actual,null);assert.deepEqual(fs.readdirSync(f.out),[]);
 if(kind==='file')fs.renameSync(old,old+'.blocker');fs.mkdirSync(old);f.c.checkDestination();await f.c.drain();row=f.c.records()[0];assert.equal(row.status,'saved');assert.ok(row.original_path.startsWith(old+path.sep));assert.equal(row.destination_actual,null);assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));
});

test('fix4: new root retains receipt naming sequence and never overwrites occupied filename',async t=>{
 const f=fixture(t),e=f.event('occupied');f.c.ingest([e]);await f.c.drain();const snapshot=f.c.records()[0].snapshot;
 const expected=buildPaths({root:f.out,event:e,senderName:snapshot.senderName,receivedAt:f.c.records()[0].received,sequence:1,config:snapshot.naming});fs.mkdirSync(expected.directory,{recursive:true});fs.writeFileSync(expected.originalPath,'existing unrelated bytes');
 f.c.settings.updateGlobal({destination:f.out,naming:{parts:['sequence'],preserveFileName:false}});f.c.checkDestination();await f.c.drain();const row=f.c.records()[0];assert.equal(fs.readFileSync(expected.originalPath,'utf8'),'existing unrelated bytes');assert.notEqual(row.status,'saved');assert.equal(row.error,'EXISTING_FILE_MISMATCH');assert.equal(row.destination_actual,f.out);
 f.c.ingest([f.event('next')]);await f.c.drain();const next=f.c.records()[1];assert.equal(next.status,'saved');assert.equal(path.basename(next.original_path),'2.pdf');assert.equal(hash(fs.readFileSync(next.original_path)),hash(f.media));
 const planned=JSON.parse(f.c.db.prepare('SELECT paths FROM inbox_files WHERE event_id=?').get(e.webhookEventId).paths);assert.equal(planned.originalPath,expected.originalPath);
});

test('fix4: repaired global is unusable so invalid snapshot stays staged',async t=>{
 const f=fixture(t),bad=path.join(f.root,'blocker');fs.writeFileSync(bad,'synthetic blocker');f.c.ingest([f.event('unusable')]);await f.c.drain();f.c.settings.updateGlobal({destination:bad});f.c.checkDestination();await f.c.drain();const row=f.c.records()[0];assert.equal(row.status,'pending');assert.equal(row.destination_actual,null);assert.equal(row.original_path,null);assert.equal(f.downloads(),1);
});

test('fix4: permission IO failure on valid snapshot cannot authorize reroute',async t=>{
 const {syncBuiltinESMExports}=await import('node:module');const root=fs.mkdtempSync(path.join(tmpdir(),'pi-denied-')),old=path.join(root,'original');fs.mkdirSync(old);const f=fixture(t,old),originalStat=fs.statSync;
 fs.statSync=function(file,...args){if(String(file)===old)throw Object.assign(Error('synthetic permission denied'),{code:'EACCES'});return originalStat.call(this,file,...args);};syncBuiltinESMExports();t.after(()=>{fs.statSync=originalStat;syncBuiltinESMExports();});
 f.c.checkDestination();f.c.ingest([f.event('denied')]);await f.c.drain();f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();const row=f.c.records()[0];assert.equal(row.status,'pending');assert.equal(row.destination_actual,null);assert.equal(row.snapshot.destination,old);assert.deepEqual(fs.readdirSync(f.out),[]);
});

test('fix4: recorded reroute remains bound after crash and later global change',async t=>{
 const f=fixture(t),e=f.event('durable');f.c.ingest([e]);await f.c.drain();f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();const before=f.c.records()[0];assert.equal(before.status,'saved');const other=path.join(f.root,'other');fs.mkdirSync(other);
 // Crash boundary: original published but database completion absent; existing plan must be reused.
 f.c.db.prepare("UPDATE inbox_events SET status='pending',original_path=NULL WHERE id=?").run(e.webhookEventId);f.c.settings.updateGlobal({destination:other});f.reopen();f.c.checkDestination();await f.c.drain();const row=f.c.records()[0];assert.equal(row.status,'saved');assert.equal(row.original_path,before.original_path);assert.equal(row.destination_actual,f.out);assert.deepEqual(fs.readdirSync(other),[]);assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));assert.equal(f.downloads(),2);assert.equal(fs.readdirSync(path.dirname(row.original_path)).length,1);
});

for(const fail of [false,true])test('fix4: rerouted photo mode retains watermark '+(fail?'failure status and retry':'success and hashes'),async t=>{
 let failing=fail;const marked=Buffer.from('synthetic watermark bytes'),f=fixture(t,'relative/receipts',{renderer:async({outputPath})=>{if(failing)throw Object.assign(Error('synthetic render failure'),{safeCode:'IMAGE_FORMAT_UNSUPPORTED'});fs.writeFileSync(outputPath,marked);}});
 const image={...f.event('mode-image'),timestamp:Date.now(),message:{id:'synthetic-image',type:'image'}};f.c.ingest([{...image,webhookEventId:'start',type:'postback',postback:{data:'photo:start'}},image]);await f.c.drain();assert.equal(f.c.records().find(r=>r.id===image.webhookEventId).mode,1);
 f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();let row=f.c.records().find(r=>r.id===image.webhookEventId);assert.equal(row.status,fail?'watermark_failed':'saved');assert.equal(row.snapshot.destination,'relative/receipts');assert.equal(row.destination_actual,f.out);assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));
 if(fail){assert.equal(row.error,'浮水印失敗:IMAGE_FORMAT_UNSUPPORTED');failing=false;f.c.retry(row.id);await f.c.drain();row=f.c.records().find(r=>r.id===image.webhookEventId);assert.equal(row.status,'saved');}
 assert.equal(hash(fs.readFileSync(row.watermark_path)),hash(marked));assert.equal(f.downloads(),1);assert.equal(fs.readdirSync(path.dirname(row.original_path)).length,2);
});

test('fix4: file.open rejects archive outside recorded reroute root',async t=>{
 const f=fixture(t);f.c.ingest([f.event('open-outside')]);await f.c.drain();f.c.settings.updateGlobal({destination:f.out});f.c.checkDestination();await f.c.drain();const outside=path.join(f.root,'outside.pdf');fs.writeFileSync(outside,'synthetic outside');f.c.db.prepare('UPDATE inbox_events SET original_path=? WHERE id=?').run(outside,'open-outside');
 let opened=false;const controller=createController({service:f.service,folder:f.appData,credentials:{status:async()=>({})},dialogs:{},openFile:()=>{opened=true;}});await assert.rejects(controller.invoke('file.open',{id:'open-outside',variant:'original_path'}),/檔案不在原收件目的地/);assert.equal(opened,false);
});
