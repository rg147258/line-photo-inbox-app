import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createPhotoService} from '../photo-inbox/service.mjs';
import * as destinationModule from '../photo-inbox/destination.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t,{paused=true,...options}={}){
 const root=fs.mkdtempSync(path.join(tmpdir(),'pi-fix3-')),out=path.join(root,'out'),appData=path.join(root,'app');
 if(paused)fs.writeFileSync(out,'destination is temporarily a file');
 let clock=Date.now(),downloads=0;
 const media=Buffer.from('synthetic original bytes\0\xff','latin1');
 const service=createPhotoService({appData,destination:out,allowInvalidDestination:true,allowNetwork:false,now:()=>clock,line:{download:async()=>{downloads++;return new Response(media);},reply:async()=>{}},...options});
 t.after(()=>service.core.close());service.core.setUser('synthetic-user',{state:'approved'});
 const event=(id,kind='image')=>({type:'message',webhookEventId:id,timestamp:clock,source:{type:'user',userId:'synthetic-user'},message:{id,type:kind,...(kind==='file'?{fileName:'synthetic.pdf'}:{})}});
 return {root,out,appData,service,core:service.core,media,event,downloads:()=>downloads,advance:ms=>clock+=ms,restore(){fs.renameSync(out,out+'.old');fs.mkdirSync(out);service.core.checkDestination();}};
}
const ready=f=>fs.readdirSync(path.join(f.appData,'staging')).filter(n=>n.endsWith('.ready')).map(n=>path.join(f.appData,'staging',n));
function probes(t){
 const original=fs.writeFileSync,seen=[];
 fs.writeFileSync=function(file,...args){if(String(file).includes('.photo-inbox-check-'))seen.push(String(file));return original.call(this,file,...args);};
 syncBuiltinESMExports();t.after(()=>{fs.writeFileSync=original;syncBuiltinESMExports();});return seen;
}

test('fix3: paused photos and files stage complete bytes then save to receipt snapshot exactly once',async t=>{
 const f=fixture(t);assert.equal(f.service.status().receiving.paused,true);
 assert.equal(f.core.ingest([f.event('photo'),f.event('file','file')]).accepted,2);await f.core.drain();
 assert.equal(ready(f).length,2);assert.equal(f.service.status().staged,2);
 for(const file of ready(f))assert.equal(hash(fs.readFileSync(file)),hash(f.media));
 assert.ok(f.core.records().every(r=>r.status==='pending'&&!r.original_path));
 const other=path.join(f.root,'other');fs.mkdirSync(other);f.core.settings.updateGlobal({destination:other});
 f.restore();await Promise.all([f.core.drain(),f.core.drain()]);
 for(const row of f.core.records()){assert.equal(row.status,'saved');assert.equal(row.snapshot.destination,f.out);assert.ok(row.original_path.startsWith(f.out+path.sep));assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));}
 f.core.ingest([f.event('photo'),f.event('file','file')]);await f.core.drain();
 assert.equal(f.downloads(),2);assert.equal(f.core.records().length,2);assert.equal(ready(f).length,0);assert.deepEqual(fs.readdirSync(other),[]);
 assert.equal(fs.readdirSync(path.dirname(f.core.records()[0].original_path)).length,2);
});

test('fix3: photo mode counts photos received during pause and preserves failed return status',async t=>{
 const f=fixture(t,{renderer:async({outputPath})=>fs.writeFileSync(outputPath,'synthetic watermark')});
 f.core.settings.updateGlobal({mode:{minutes:'next',count:1}});
 f.core.ingest([{...f.event('start'),type:'postback',postback:{data:'photo:start'}},f.event('in-mode'),f.event('outside')]);
 assert.equal(f.core.records().find(r=>r.id==='in-mode').mode,1);assert.equal(f.core.records().find(r=>r.id==='outside').mode,0);assert.equal(f.core.mode('synthetic-user'),null);
 await f.core.drain();assert.equal(ready(f).length,2);f.advance(61000);f.restore();await f.core.drain();
 const row=f.core.records().find(r=>r.id==='in-mode');assert.equal(row.status,'saved');assert.equal(fs.readFileSync(row.watermark_path,'utf8'),'synthetic watermark');assert.notEqual(row.reply_status,'sent');assert.notEqual(row.reply_status,'not_attempted');
});

test('fix3: quota near cap stops new attachments and exposes a persistent home warning',async t=>{
 const f=fixture(t,{quotaBytes:1024*1024});assert.equal(f.core.quota().limit,1024*1024);
 const remaining=1024*1024-f.core.quota().used;
 fs.writeFileSync(path.join(f.appData,'synthetic-padding'),Buffer.alloc(remaining-65536+1));
 assert.throws(()=>f.core.ingest([f.event('full')]),/STAGING_LIMIT/);assert.equal(f.service.status().quota.blocked,true);assert.equal(f.core.records().length,0);assert.ok(f.core.quota().used<=f.core.quota().limit);
});

test('fix3: stream exceeding injected quota never creates a ready file or reports success',async t=>{
 const f=fixture(t,{quotaBytes:1024*1024,line:{download:async()=>new Response(Buffer.alloc(1024*1024)),reply:async()=>{}}});
 f.core.ingest([f.event('too-large')]);await f.core.drain();assert.equal(ready(f).length,0);assert.equal(f.core.records()[0].original_path,null);assert.notEqual(f.core.records()[0].status,'saved');assert.equal(f.core.records()[0].error,'STAGING_LIMIT');assert.equal(f.service.status().quota.blocked,true);assert.ok(f.core.quota().used<=f.core.quota().limit);
 assert.throws(()=>f.core.ingest([f.event('must-stop')]),/STAGING_LIMIT/);
});

test('fix3: freeing staged bytes after recovery permits new receipts without polling status',async t=>{
 let downloads=0;
 const f=fixture(t,{quotaBytes:1024*1024,line:{download:async()=>new Response(Buffer.alloc(++downloads===2?1024*1024:200000)),reply:async()=>{}}});
 f.core.ingest([f.event('small'),f.event('over-limit')]);await f.core.drain();
 assert.equal(f.core.records()[0].status,'pending');assert.equal(f.core.records()[1].error,'STAGING_LIMIT');
 f.restore();await f.core.drain();assert.equal(f.core.records()[0].status,'saved');
 // No quota() or service.status() call may be required to release the ingest gate.
 assert.equal(f.core.ingest([f.event('after-free')]).accepted,1);await f.core.drain();assert.equal(f.core.records().at(-1).status,'saved');
});

test('fix3: healthy state polling and drains across many periods create zero probe files',async t=>{
 const f=fixture(t,{paused:false}),seen=probes(t);
 assert.equal(f.core.quota().limit,1024**3,'production default remains 1 GB');
 for(let i=0;i<40;i++){f.advance(2000);f.service.status();await f.core.drain();}
 assert.equal(seen.length,0);assert.equal(f.service.status().receiving.paused,false);
});

test('fix3: actual receipt write failure enters pause; auto recheck is limited to 10-30 seconds',async t=>{
 const interval=destinationModule.DESTINATION_RECHECK_MS;assert.ok(interval>=10000&&interval<=30000);
 const f=fixture(t,{paused:false}),seen=probes(t);fs.renameSync(f.out,f.out+'.offline');
 assert.equal(f.service.status().receiving.paused,false,'normal polling does not probe destination');
 f.core.ingest([f.event('disconnected')]);await f.core.drain();assert.equal(f.service.status().receiving.paused,true);assert.equal(ready(f).length,1);
 fs.renameSync(f.out+'.offline',f.out);const before=seen.length;
 f.advance(interval-1);await f.core.drain();assert.equal(seen.length,before);assert.equal(f.core.records()[0].status,'pending');
 f.advance(1);await f.core.drain();assert.ok(seen.length>before);assert.equal(f.core.records()[0].status,'saved');
 const after=seen.length;for(let i=0;i<10;i++){f.advance(interval);f.service.status();await f.core.drain();}assert.equal(seen.length,after);
});

for(const [label,response] of [
 ['empty',()=>new Response('')],
 ['truncated',()=>new Response('short',{headers:{'content-length':'100'}})],
 ['interrupted',()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array([1,2,3]));controller.error(new Error('synthetic interrupted download'));}}))],
])test('fix3: '+label+' download cannot become successful staged or saved media',async t=>{
 const f=fixture(t,{line:{download:async()=>response(),reply:async()=>{}}});f.core.ingest([f.event(label)]);await f.core.drain();
 assert.equal(ready(f).length,0);assert.equal(f.core.records()[0].original_path,null);assert.notEqual(f.core.records()[0].status,'saved');assert.ok(f.core.records()[0].error);
 f.restore();await f.core.drain();assert.notEqual(f.core.records()[0].status,'saved');
});

test('fix3/fix4: invalid destination format stages attachments then records reroute to corrected destination',async t=>{
 const f=fixture(t,{destination:'relative destination'});assert.equal(f.service.status().receiving.paused,true);
 f.core.ingest([f.event('invalid-format')]);await f.core.drain();assert.equal(ready(f).length,1);assert.equal(hash(fs.readFileSync(ready(f)[0])),hash(f.media));
 const repaired=path.join(f.root,'repaired');fs.mkdirSync(repaired);f.core.settings.updateGlobal({destination:repaired});f.core.checkDestination();await f.core.drain();
 const row=f.core.records()[0];assert.equal(row.snapshot.destination,'relative destination');assert.equal(row.status,'saved');assert.equal(row.destination_actual,repaired);assert.equal(row.destination_reason,'INVALID_SNAPSHOT_ROOT');assert.ok(row.original_path.startsWith(repaired+path.sep));assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));assert.equal(ready(f).length,0);
});

for(const [variant,code] of [['original','ENOSPC'],['watermark','ENOSPC'],['original','EIO'],['watermark','ENETUNREACH']])test('fix3: '+variant+' '+code+' copy interrupted after partial destination write stays pending and recovers complete SHA once',async t=>{
 const watermark=Buffer.from('complete synthetic watermark bytes'),f=fixture(t,{paused:false,renderer:async({outputPath})=>fs.writeFileSync(outputPath,watermark)});
 const originalCopy=fs.copyFileSync;let injected=false,partialPath;
 fs.copyFileSync=function(source,target,...args){
  const isWatermark=String(source).endsWith('.watermark.part.jpg');
  if(!injected&&isWatermark===(variant==='watermark')){
   injected=true;partialPath=String(target);fs.writeFileSync(target,'partial');throw Object.assign(new Error('synthetic interrupted copy'),{code});
  }
  return originalCopy.call(this,source,target,...args);
 };
 syncBuiltinESMExports();t.after(()=>{fs.copyFileSync=originalCopy;syncBuiltinESMExports();});
 const receipt=f.event('partial-'+variant);
 f.core.ingest(variant==='watermark'?[{...f.event('start'),type:'postback',postback:{data:'photo:start'}},receipt]:[receipt]);
 await f.core.drain();assert.equal(injected,true);
 let row=f.core.records().find(r=>r.id===receipt.webhookEventId);assert.equal(row.status,'pending');assert.equal(row.error,code);assert.equal(f.service.status().receiving.paused,true);assert.equal(fs.existsSync(partialPath),false);
 const planned=JSON.parse(f.core.db.prepare('SELECT paths FROM inbox_files WHERE account=? AND event_id=?').get('local',row.id).paths);
 const finalPath=variant==='watermark'?planned.watermarkPath:planned.originalPath;
 assert.equal(fs.existsSync(finalPath),false,'partial bytes must never have the final successful filename');assert.equal(row.saved_at,null);
 f.core.checkDestination();await f.core.drain();await f.core.drain();
 row=f.core.records().find(r=>r.id===receipt.webhookEventId);assert.equal(row.status,'saved');assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));
 if(variant==='watermark')assert.equal(hash(fs.readFileSync(row.watermark_path)),hash(watermark));
 assert.equal(f.downloads(),1);assert.equal(fs.readdirSync(path.dirname(row.original_path)).length,variant==='watermark'?2:1);assert.equal(ready(f).length,0);
});

test('fix3: recheck releases oversize-stream warning after destination recovery even without completed staging',async t=>{
 const f=fixture(t,{quotaBytes:1024*1024,line:{download:async()=>new Response(Buffer.alloc(1024*1024)),reply:async()=>{}}});
 f.core.ingest([f.event('oversize')]);await f.core.drain();assert.equal(f.core.quota().blocked,true);assert.equal(ready(f).length,0);
 f.restore();assert.equal(f.core.quota().blocked,false);assert.equal(f.core.ingest([f.event('next')]).accepted,1);
});

test('fix3: recovery after archive publication before database update releases duplicate staging bytes',async t=>{
 const f=fixture(t);const receipt=f.event('publication-crash');f.core.ingest([receipt]);await f.core.drain();
 const preserved=fs.readFileSync(ready(f)[0]);f.restore();await f.core.drain();const row=f.core.records()[0];
 // Reconstruct the durable state at the crash boundary without changing the archive.
 const staged=path.join(f.appData,'staging',hash(Buffer.from('local'+row.id))+'.part.ready');fs.writeFileSync(staged,preserved);
 f.core.db.prepare("UPDATE inbox_events SET status='pending',original_path=NULL,watermark_path=NULL WHERE id=?").run(row.id);
 await f.core.drain();assert.equal(f.core.records()[0].status,'saved');assert.equal(hash(fs.readFileSync(row.original_path)),hash(f.media));assert.equal(ready(f).length,0);assert.equal(f.downloads(),1);
});
