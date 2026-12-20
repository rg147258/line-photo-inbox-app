import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createPhotoInbox,MAX_IMAGE_PIXELS} from '../photo-inbox/core.mjs';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
import {quotaWarning} from '../photo-inbox/desktop/quota-warning.mjs';
import {readProductVersion} from '../photo-inbox/version.mjs';

const UID='synthetic-issue39-user';
function setup({line,renderer,now=()=>1806336000000}={}){
 const root=mkdtempSync(path.join(os.tmpdir(),'issue39-')),appData=path.join(root,'data'),destination=path.join(root,'out');mkdirSync(destination);
 const adapter=line||{download:async()=>new Response(Buffer.from('synthetic')),reply:async()=>{},profile:async()=>({displayName:'Synthetic User'})};
 const core=createPhotoInbox({appData,destination,line:adapter,renderer,now});core.setUser(UID,{name:'Synthetic User',state:'approved'});
 const start=id=>({type:'postback',webhookEventId:id,replyToken:id+'-token',timestamp:now(),source:{type:'user',userId:UID},postback:{data:'photo:start'}});
 const image=id=>({type:'message',webhookEventId:id,replyToken:id+'-token',timestamp:now(),source:{type:'user',userId:UID},message:{id:id+'-message',type:'image',contentProvider:{type:'line'}}});
 return {root,appData,destination,adapter,core,start,image,now};
}

test('#39 #4 upgrades old database and persists active photo mode across restart',async()=>{
 const f=setup();f.core.db.exec('DROP TABLE inbox_mode_assignments; DROP TABLE inbox_modes;');f.core.close();
 let rendered=false;const upgraded=createPhotoInbox({appData:f.appData,destination:f.destination,line:f.adapter,now:f.now,renderer:async({outputPath})=>{rendered=true;writeFileSync(outputPath,'synthetic-rendered');}});
 assert.equal(upgraded.getUser(UID).state,'approved');upgraded.ingest([f.start('upgrade-start')]);const before=upgraded.mode(UID);assert.ok(before);upgraded.close();
 const restarted=createPhotoInbox({appData:f.appData,destination:f.destination,line:f.adapter,now:f.now,renderer:async({outputPath})=>{rendered=true;writeFileSync(outputPath,'synthetic-rendered');}});restarted.ingest([f.image('after-restart')]);await restarted.drain();
 const row=restarted.record('after-restart');assert.equal(row.mode,1);assert.equal(row.status,'saved');assert.equal(rendered,true);assert.ok(existsSync(row.watermark_path));assert.deepEqual(restarted.mode(UID),before);restarted.close();
});

test('#39 #4 restart never reuses an in-memory reply token',async()=>{
 let replies=0;const f=setup({line:{download:async()=>new Response('x'),reply:async()=>{replies++;}}});f.core.ingest([f.start('token-before-restart')]);f.core.close();
 const restarted=createPhotoInbox({appData:f.appData,destination:f.destination,line:f.adapter,now:f.now});await restarted.drain();assert.equal(restarted.record('token-before-restart').reply_status,'missing_token');assert.equal(replies,0);restarted.close();
});

test('#39 #6 quota warning starts at 80 percent and becomes critical at 95 percent',()=>{
 const MB=1024**2,limit=100*MB;assert.equal(quotaWarning({used:79*MB,limit}),null);
 const warning=quotaWarning({used:80*MB,limit});assert.equal(warning.level,'warning');assert.match(warning.text,/已使用 80\.0 MB，上限 100 MB.*查看失敗收件.*存檔位置/);
 const critical=quotaWarning({used:95*MB,limit});assert.equal(critical.level,'critical');assert.match(critical.text,/已使用 95\.0 MB，上限 100 MB.*立即處理失敗收件.*存檔位置/);
});

test('#39 #7 15 MB file and video are limited only by total staging quota',async()=>{
 const bytes=Buffer.alloc(15*1024**2,1);let downloads=0;const f=setup({line:{reply:async()=>{},profile:async()=>({displayName:'Synthetic User'}),download:async()=>{downloads++;return new Response(bytes);}}});
 const message=(id,type,extra={})=>({type:'message',webhookEventId:id,timestamp:f.now(),source:{type:'user',userId:UID},message:{id:id+'-message',type,contentProvider:{type:'line'},...extra}});
 f.core.ingest([message('large-file','file',{fileName:'drawing.pdf',fileSize:bytes.length}),message('large-video','video')]);await f.core.drain();
 for(const id of ['large-file','large-video']){const row=f.core.record(id);assert.equal(row.status,'saved');assert.ok(row.original_path);assert.equal(readFileSync(row.original_path).length,bytes.length);}assert.equal(downloads,2);f.core.close();
});

test('#39 #7 50 megapixels passes and 20000x20000 is rejected before decode',async()=>{
 let dimensions=[10000,5000],renders=0;const line={reply:async()=>{},profile:async()=>({displayName:'Synthetic User'}),download:async()=>{const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(dimensions[0],16);png.writeUInt32BE(dimensions[1],20);return new Response(png);}};
 const f=setup({line,renderer:async({outputPath})=>{renders++;writeFileSync(outputPath,'synthetic-rendered');}});f.core.ingest([f.start('pixel-start'),f.image('phone-original')]);await f.core.drain();assert.equal(f.core.record('phone-original').status,'saved');assert.equal(renders,1);
 dimensions=[20000,20000];f.core.ingest([f.start('malicious-start'),f.image('malicious-image')]);await f.core.drain();const malicious=f.core.record('malicious-image');assert.equal(malicious.status,'failed');assert.equal(malicious.error,'IMAGE_PIXEL_LIMIT');assert.match(malicious.reason,new RegExp(MAX_IMAGE_PIXELS.toLocaleString('zh-TW')+'.*解碼.*記憶體.*未存檔'));assert.equal(malicious.original_path,null);assert.equal(renders,1);f.core.close();
});

test('#39 #8 failed download restores mode count and retry consumes it once',async()=>{
 let fail=true,downloads=0;const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(1,16);png.writeUInt32BE(1,20);
 const f=setup({line:{reply:async()=>{},profile:async()=>({displayName:'Synthetic User'}),download:async()=>{downloads++;if(fail)throw Error('synthetic download failure');return new Response(png);}},renderer:async({outputPath})=>writeFileSync(outputPath,'synthetic-rendered')});f.core.settings.updatePreferences('local',UID,{mode:{count:1}});
 const event=f.image('one-photo');f.core.ingest([f.start('one-start'),event]);await f.core.drain();assert.equal(f.core.record('one-photo').status,'failed');assert.equal(f.core.mode(UID).remaining,1);assert.equal(f.core.ingest([event]).accepted,0);assert.equal(downloads,1);
 fail=false;f.core.retry('one-photo');await f.core.drain();assert.equal(f.core.record('one-photo').status,'saved');assert.equal(f.core.mode(UID),null);assert.equal(downloads,2);assert.equal(f.core.records().filter(row=>row.id==='one-photo').length,1);f.core.close();
});

test('#39 #3 status uses aggregate SQL instead of loading all receipts',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'issue39-status-')),destination=path.join(root,'out');mkdirSync(destination);const service=createPhotoService({appData:path.join(root,'data'),destination,line:{download:async()=>new Response('x'),reply:async()=>{}}});service.core.records=()=>{throw Error('must not load all receipts');};assert.doesNotThrow(()=>service.status());await service.close();
});

test('#39 #10 --version=9.9.9 writes payload version and backend displays 9.9.9',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'issue39-version-')),payload=path.join(root,'package.json'),built=spawnSync(process.execPath,['photo-inbox/installer/build.mjs','--version=9.9.9','--payload-package-output='+payload],{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8'});assert.ifError(built.error);assert.equal(built.status,0,built.stderr||built.stdout);
 const builtVersion=readProductVersion(pathToFileURL(payload));const f=setup();const controller=createController({service:{core:f.core,status:()=>({}),exportErrors:()=>[]},folder:f.appData,version:builtVersion});const state=await controller.invoke('state');assert.equal(JSON.parse(readFileSync(payload,'utf8')).version,'9.9.9');assert.equal(state.version,'9.9.9');f.core.close();
});
