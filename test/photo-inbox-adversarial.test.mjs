import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createPhotoInbox} from '../photo-inbox/core.mjs';
import {createLineAdapter} from '../photo-inbox/transport.mjs';

const USER='U'+'a'.repeat(32),GROUP='C'+'b'.repeat(32);
function fixture(t,extra={}){
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-adversarial-')),destination=path.join(root,'out');mkdirSync(destination);
 const now=()=>1806336000000;
 const line={download:async()=>new Response('synthetic-photo'),reply:async()=>{}};
 const api=createPhotoInbox({appData:path.join(root,'data'),destination,line,now,renderer:async({outputPath})=>writeFileSync(outputPath,'synthetic-png'),...extra});
 t.after(()=>api.close());api.setUser(USER,{name:'合成舊名稱',state:'approved'});
 const event=(id,extra={})=>({type:'message',webhookEventId:id,timestamp:now(),source:{type:'user',userId:USER},message:{id:'1',type:'image'},...extra});
 return {api,event,root,destination,now,line};
}

test('A12 反例：入列後改人員名稱，不應改動已入列路徑',async t=>{
 const f=fixture(t);f.api.ingest([f.event('rename')]);
 f.api.setUser(USER,{name:'合成新名稱',state:'approved'});await f.api.drain();
 const row=f.api.records()[0];assert.match(row.original_path,/合成舊名稱/);assert.doesNotMatch(row.original_path,/合成新名稱/);
});

test('A12 反例：群組入列後改名，不應改動已入列路徑',async t=>{
 const f=fixture(t),source={type:'group',groupId:GROUP,userId:USER};
 f.api.ingest([f.event('join',{type:'join',source,message:undefined})]);await f.api.drain();
 f.api.setGroup(GROUP,{name:'合成舊群組',enabled:true});f.api.ingest([f.event('group-rename',{source})]);
 f.api.setGroup(GROUP,{name:'合成新群組',enabled:true});await f.api.drain();
 assert.match(f.api.records().at(-1).original_path,/合成舊群組/);
});

test('A09 反例：實際 adapter 媒體410應保留具體過期狀態',async t=>{
 const line=createLineAdapter({accessToken:'synthetic-only',fetcher:async()=>new Response('',{status:410})});
 const f=fixture(t,{line});f.api.ingest([f.event('expired')]);await f.api.drain();
 assert.equal(f.api.records()[0].error,'MEDIA_EXPIRED');
});

test('A10 反例：原圖已存但浮水印未完成時，不能提前標示saved',async t=>{
 let seen;
 const f=fixture(t,{renderer:async({outputPath})=>{seen=f.api.records().at(-1).status;writeFileSync(outputPath,'synthetic-png');}});
 f.api.ingest([f.event('start',{type:'postback',postback:{data:'photo:start'},message:undefined}),f.event('processing-photo')]);await f.api.drain();
 assert.equal(seen,'processing');
});

test('A10 反例：文字與事件索引亦須受本機1GB對應配額限制',async t=>{
 const f=fixture(t,{quotaBytes:150000});
 try{f.api.ingest([f.event('large-text',{message:{id:'2',type:'text',text:'合成文字'.repeat(20000)}})]);await f.api.drain();}catch(error){assert.match(error.message,/STAGING_LIMIT/);}
 assert.ok(f.api.quota().used<=f.api.quota().limit,'索引與暫存總量不可超過設定配額');
});
