import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,readdirSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createPhotoInbox} from '../photo-inbox/core.mjs';
const UID='U'+'1'.repeat(32),OTHER='U'+'2'.repeat(32),GID='C'+'1'.repeat(32);
const ORIGINAL=Buffer.from('synthetic-image-download-bytes');
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
function fixture(t,options={}){
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-core-'));const destination=path.join(root,'out');mkdirSync(destination);let time=1806336000000;
 const replies=[],downloads=[];const line={download:async message=>{downloads.push(message.id);return new Response(ORIGINAL);},reply:async(token,messages)=>{replies.push({token,messages});},profile:async()=>({displayName:'合成人員'})};
 const api=createPhotoInbox({appData:path.join(root,'data'),destination,line,now:()=>time,renderer:async({outputPath,values})=>writeFileSync(outputPath,Buffer.from('synthetic-watermark:'+JSON.stringify(values))),publisher:{publish:()=>({url:'https://synthetic.invalid/images/synthetic'})},...options});
 t.after(()=>api.close());let serial=0;
 const event=(type='image',extra={})=>{const id=String(++serial);return {type:'message',webhookEventId:'synthetic-'+id,timestamp:time,replyToken:'synthetic-reply-'+id,source:{type:'user',userId:UID},message:{id,type,...(type==='text'?{text:'合成文字'}:{})},...extra};};
 const start=()=>event('image',{type:'postback',postback:{data:'photo:start'},message:undefined});
 return {api,line,replies,downloads,root,destination,event,start,setTime:v=>time=v,advance:v=>time+=v,time:()=>time};
}
test('一對一與群組每天各一個文字紀錄檔，依收到時間追加並清楚縮排多行內容',async t=>{
 const f=fixture(t);const start=Date.parse('2026-11-29T01:02:03Z');f.setTime(start);
 f.api.setUser(UID,{name:'核准人員',state:'approved'});f.api.setUser(OTHER,{name:'群組傳送者',state:'approved'});
 const personal=['第一則','第二則','第三則'];
 for(const text of personal){const e=f.event('text');e.message.text=text;f.api.ingest([e]);f.advance(1000);}
 await f.api.drain();f.advance(24*3600000-3000);const tomorrow=f.event('text');tomorrow.message.text='隔天';f.api.ingest([tomorrow]);await f.api.drain();
 const personalRows=f.api.records().filter(row=>row.kind==='text');assert.equal(new Set(personalRows.map(row=>row.original_path)).size,2);
 const today=personalRows[0].original_path,tomorrowPath=personalRows.at(-1).original_path;
 assert.ok(today.endsWith(path.join('2026-11-29','2026-11-29_文字紀錄.txt')));assert.ok(tomorrowPath.endsWith(path.join('2026-11-30','2026-11-30_文字紀錄.txt')));
 const todayText=readFileSync(today,'utf8'),tomorrowText=readFileSync(tomorrowPath,'utf8');
 assert.equal(todayText.split('\n').filter(Boolean).length,3);assert.match(todayText,/^09:02:03 核准人員：第一則\n09:02:04 核准人員：第二則\n09:02:05 核准人員：第三則\n$/);assert.match(tomorrowText,/^09:02:03 核准人員：隔天\n$/);

 const contentUser='content-edge-user';f.api.setUser(contentUser,{name:'內容測試者',state:'approved'});const contentEvent=f.event('text',{source:{type:'user',userId:contentUser}});contentEvent.message.text='emoji 😀\r\n第二行\r第三行\n'+('很長的文字'.repeat(1200));f.api.ingest([contentEvent]);await f.api.drain();const contentRow=f.api.records().find(row=>row.id===contentEvent.webhookEventId),contentText=readFileSync(contentRow.original_path,'utf8');assert.match(contentText,/內容測試者：emoji 😀\n    第二行\n    第三行\n    很長的文字/);assert.ok(contentText.length>6000);

 const source={type:'group',groupId:GID,userId:OTHER},join=f.event('text',{type:'join',source,message:undefined});f.api.ingest([join]);await f.api.drain();f.api.setGroup(GID,{name:'核准群組',enabled:true});
 for(let i=1;i<=3;i++){const e=f.event('text',{source});e.message.text=`群組${i}`;f.api.ingest([e]);f.advance(1000);}
 await f.api.drain();f.advance(24*3600000-3000);const groupTomorrow=f.event('text',{source});groupTomorrow.message.text='群組隔天';f.api.ingest([groupTomorrow]);await f.api.drain();
 const groupRows=f.api.records().filter(row=>row.kind==='text'&&row.source===GID);assert.equal(new Set(groupRows.map(row=>row.original_path)).size,2);
 assert.equal(readFileSync(groupRows[0].original_path,'utf8').split('\n').filter(Boolean).length,3);assert.equal(readFileSync(groupRows.at(-1).original_path,'utf8').split('\n').filter(Boolean).length,1);
 for(const row of groupRows.slice(0,3))assert.equal(row.original_path,groupRows[0].original_path);
});
test('文字 event 重送、追加到一半中斷與重啟皆不重複不遺漏',async()=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-text-crash-')),destination=path.join(root,'out'),appData=path.join(root,'data');mkdirSync(destination);const received=Date.parse('2026-11-29T03:04:05Z');let crash=true,api;
 const line={reply:async()=>{},download:async()=>new Response(ORIGINAL)};
 const event={type:'message',webhookEventId:'text-crash-event',timestamp:received,source:{type:'user',userId:UID},message:{id:'text-crash-message',type:'text',text:'不能重複也不能遺漏'}};
 try{
  api=createPhotoInbox({appData,destination,line,now:()=>received,textAppendFault:({phase,filePath,bytes})=>{if(crash&&phase==='after-plan'){crash=false;writeFileSync(filePath,bytes.subarray(0,Math.floor(bytes.length/2)),{flag:'a'});throw Object.assign(Error('synthetic crash'),{code:'SIMULATED_PROCESS_CRASH'});}}});
  api.setUser(UID,{name:'中斷測試者',state:'approved'});assert.deepEqual(api.ingest([event,event]),{accepted:1});await assert.rejects(api.drain(),/synthetic crash/);api.close();api=null;
  api=createPhotoInbox({appData,destination,line,now:()=>received});await api.drain();assert.deepEqual(api.ingest([event]),{accepted:0});await api.drain();
  const row=api.records().find(item=>item.id===event.webhookEventId),content=readFileSync(row.original_path,'utf8');assert.equal(content,'11:04:05 中斷測試者：不能重複也不能遺漏\n');
  assert.equal(api.db.prepare('SELECT COUNT(*) n FROM inbox_text_appends WHERE event_id=?').get(event.webhookEventId).n,1);
 }finally{if(api)api.close();rmSync(root,{recursive:true,force:true});}
});
test('文字紀錄檔被鎖定時保留為可重試 pending，恢復後才存檔',async t=>{
 let locked=true;const f=fixture(t,{textAppendFault:({phase})=>{if(locked&&phase==='after-plan')throw Object.assign(Error('synthetic OneDrive lock'),{code:'EBUSY'});}});f.api.setUser(UID,{name:'鎖定測試者',state:'approved'});
 const e=f.event('text');e.message.text='鎖定期間不能丟失';f.api.ingest([e]);await f.api.drain();let row=f.api.records().find(item=>item.id===e.webhookEventId);assert.equal(row.status,'pending');assert.equal(row.error,'EBUSY');assert.equal(row.original_path,null);
 locked=false;f.api.checkDestination();await f.api.drain();row=f.api.records().find(item=>item.id===e.webhookEventId);assert.equal(row.status,'saved');assert.match(readFileSync(row.original_path,'utf8'),/鎖定期間不能丟失/);
});
test('A04 A05 本人/其他人/群組/模式外，原始位元組保持且僅模式回圖',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.setUser(OTHER,{state:'approved'});
 f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.replies.length,0);
 f.api.ingest([f.start(),f.event(),f.event('image',{source:{type:'user',userId:OTHER}})]);await f.api.drain();
 const rows=f.api.records().filter(r=>r.kind==='image');assert.deepEqual(rows.map(r=>r.mode),[0,1,0]);
 for(const row of rows)assert.equal(hash(row.original_path),createHash('sha256').update(ORIGINAL).digest('hex'));
 assert.equal(f.replies.filter(r=>r.messages[0].type==='image').length,1);
 assert.match(f.replies[0].messages[0].text,/轉傳/);assert.equal(f.replies[0].messages[0].quickReply.items[0].action.type,'camera');
 f.api.ingest([f.event('image',{type:'join',message:undefined,source:{type:'group',groupId:GID,userId:OTHER}})]);await f.api.drain();f.api.setGroup(GID,{name:'合成群組',enabled:true});
 f.api.ingest([f.event('image',{source:{type:'group',groupId:GID,userId:OTHER}})]);await f.api.drain();assert.equal(f.api.records().at(-1).mode,0);
});
test('A06 預設超過10張、同秒並行與重送；到期瞬間不加印',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});const photos=Array.from({length:12},()=>f.event());
 f.api.ingest([f.start(),...photos,...photos]);await Promise.all([f.api.drain(),f.api.drain()]);
 assert.equal(f.api.records().filter(r=>r.mode).length,12);assert.equal(f.downloads.length,12);assert.equal(new Set(f.api.records().filter(r=>r.original_path).map(r=>r.original_path)).size,12);
 f.advance(300000);f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.api.records().at(-1).mode,0);assert.equal(f.api.records().at(-1).reason,'MODE_EXPIRED');
});
test('非拍照模式的文字、PDF、影片與照片沒有浮水印路徑，模式中的非圖片亦相同',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});
 for(const mode of [false,true]){
  if(mode)f.api.ingest([f.start()]);
  const events=['text','file','video',...(mode?[]:['image'])].map(kind=>{const event=f.event(kind);if(kind==='file')event.message.fileName='synthetic.pdf';return event;});
  f.api.ingest(events);await f.api.drain();
  for(const event of events){const row=f.api.records().find(r=>r.id===event.webhookEventId);assert.equal(row.status,'saved');assert.equal(row.mode,0);assert.equal(row.watermark_path,null);assert.ok(existsSync(row.original_path));}
 }
});
test('浮水印失敗不發布路徑；重試成功後才提供實際存在的浮水印',async t=>{
 let fail=true;
 const f=fixture(t,{renderer:async({outputPath})=>{if(fail)throw Error('synthetic render failure');writeFileSync(outputPath,'synthetic watermark');}});f.api.setUser(UID,{state:'approved'});
 const photo=f.event();f.api.ingest([f.start(),photo]);await f.api.drain();
 let row=f.api.records().find(r=>r.id===photo.webhookEventId);assert.equal(row.status,'watermark_failed');assert.equal(row.watermark_path,null);const originalHash=hash(row.original_path);
 fail=false;f.api.retry(row.id);await f.api.drain();row=f.api.records().find(r=>r.id===photo.webhookEventId);
 assert.equal(row.status,'saved');assert.ok(existsSync(row.watermark_path));assert.equal(hash(row.original_path),originalHash);assert.equal(f.downloads.length,1);
});
test('重啟清除舊版非模式浮水印假路徑，原件與收件狀態保持',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});const photo=f.event('file');f.api.ingest([photo]);await f.api.drain();
 const row=f.api.records().find(r=>r.id===photo.webhookEventId),originalHash=hash(row.original_path);
 f.api.db.prepare('UPDATE inbox_events SET watermark_path=? WHERE id=?').run(row.original_path+'.nonexistent.png',row.id);
 // An independent connection performs the same startup migration as an update.
 const restarted=createPhotoInbox({appData:path.join(f.root,'data'),destination:f.destination,line:f.line});
 try{const after=restarted.records().find(r=>r.id===row.id);assert.equal(after.watermark_path,null);assert.equal(after.status,row.status);assert.equal(after.original_path,row.original_path);assert.equal(hash(after.original_path),originalHash);}finally{restarted.close();}
});
for(const count of [1,5,10,null])test(`A06 張數 ${count??'不限'} 文字/檔案不消耗`,async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.settings.updatePreferences('local',UID,{mode:{count}});
 f.api.ingest([f.start(),f.event('text'),f.event('file'),...Array.from({length:12},()=>f.event())]);await f.api.drain();assert.equal(f.api.records().filter(r=>r.mode).length,count??12);
});
test('A06 只算下一張、30分鐘安全到期及下載失敗消耗名額',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.settings.updatePreferences('local',UID,{mode:{minutes:'next'}});
 f.api.ingest([f.start(),f.event('image',{message:{id:'1',type:'image',contentProvider:{type:'external',originalContentUrl:'http://127.0.0.1/'}}}),f.event()]);await f.api.drain();assert.deepEqual(f.api.records().filter(r=>r.kind==='image').map(r=>r.mode),[1,0]);assert.equal(f.downloads.length,1);
 f.api.ingest([f.start()]);f.advance(1800000);f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.api.records().at(-1).mode,0);
});
test('A07 核准前只留識別、不保存文字照片；停用立即取消模式',async t=>{
 const f=fixture(t);f.api.ingest([f.event(),f.event('text')]);await f.api.drain();assert.equal(f.downloads.length,0);
 for(const row of f.api.db.prepare('SELECT * FROM inbox_events').all()){assert.equal(row.body,null);assert.equal(row.message_id,null);assert.equal(row.status,'rejected');}
 f.api.setUser(UID,{state:'approved'});f.api.ingest([f.start()]);assert.ok(f.api.mode(UID));f.api.setUser(UID,{state:'disabled'});assert.equal(f.api.mode(UID),null);f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.downloads.length,0);
});
test('A08 join提醒去重、停用後重送不補收、leave保留舊檔',async t=>{
 const f=fixture(t),source={type:'group',groupId:GID,userId:OTHER};const join=f.event('image',{type:'join',source,message:undefined});
 f.api.ingest([join,join,f.event('text',{source})]);await f.api.drain();assert.equal(f.replies.length,1);assert.equal(f.api.records().at(-1).status,'rejected');
 f.api.setGroup(GID,{enabled:true,name:'合成群組'});const allowed=f.event('text',{source});f.api.ingest([allowed]);await f.api.drain();const saved=f.api.records().at(-1).original_path;
 f.api.setGroup(GID,{enabled:false});const rejected=f.event('text',{source});f.api.ingest([allowed,rejected]);await f.api.drain();f.api.setGroup(GID,{enabled:true});f.api.ingest([rejected]);assert.equal(f.api.records().at(-1).status,'rejected');
 f.api.ingest([f.event('text',{type:'leave',source,message:undefined})]);assert.equal(f.api.getGroup(GID).joined,0);assert.ok(existsSync(saved));
});
test('A10 目的地拔除/滿載/權限失敗不假成功，恢復重試',async t=>{
 for(const code of ['ENOSPC','EACCES','ENOENT']){
  let failure=code;const f=fixture(t,{storageProbe:()=>{if(failure)throw Object.assign(Error('synthetic'),{code:failure});}});f.api.setUser(UID,{state:'approved'});
  const e=f.event();f.api.ingest([e]);await f.api.drain();assert.equal(f.api.records().at(-1).status,'pending');assert.equal(f.api.records().at(-1).error,code);assert.equal(f.api.receiving().paused,true);
  failure=null;f.api.checkDestination();await f.api.drain();assert.ok(f.api.records().every(r=>r.status==='saved'));
 }
});
test('A10 暫存超限拒收、串流未知長度超限及恢復',async t=>{
 const f=fixture(t,{quotaBytes:150000});f.api.setUser(UID,{state:'approved'});writeFileSync(path.join(f.root,'data','synthetic-capacity'),Buffer.alloc(150000));assert.throws(()=>f.api.ingest([f.event()]),/STAGING_LIMIT/);assert.equal(f.api.records().length,0);
});
test('A12 入列與模式快照穩定、舊檔hash不變',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.settings.updatePreferences('local',UID,{values:{project:'合成工程甲'}});
 f.api.ingest([f.start(),f.event()]);f.api.settings.updatePreferences('local',UID,{values:{project:'合成工程乙'},mode:{count:1}});f.api.ingest([f.event(),f.event()]);await f.api.drain();
 const photos=f.api.records().filter(r=>r.mode);assert.equal(photos.length,3);assert.ok(photos.every(r=>r.snapshot.values.project==='合成工程甲'));
 const old=photos.map(r=>[r.original_path,hash(r.original_path)]);f.api.ingest([f.start(),f.event(),f.event()]);await f.api.drain();assert.equal(f.api.records().at(-2).snapshot.values.project,'合成工程乙');assert.equal(f.api.records().at(-1).mode,0);for(const [p,h]of old)assert.equal(hash(p),h);
});
test('A13 Reply token只能嘗試一次/逾時/失敗，存檔成功分開',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.line.reply=async()=>{throw Error('synthetic failure');};const start=f.start(),a=f.event(),b=f.event();b.replyToken=a.replyToken;
 f.api.ingest([start,a,b]);await f.api.drain();assert.equal(f.api.records().at(-2).status,'saved');assert.equal(f.api.records().at(-2).reply_status,'failed_or_unknown');assert.equal(f.api.records().at(-1).reply_status,'already_used');
 f.api.ingest([f.event()]);f.advance(60000);await f.api.drain();assert.equal(f.api.records().at(-1).reply_status,'expired');assert.equal(typeof f.line.push,'undefined');
});
test('A18 浮水印失敗保留原圖且下一張仍正常',async t=>{
 let fail=true;const f=fixture(t,{renderer:async({outputPath})=>{if(fail)throw Error('synthetic');writeFileSync(outputPath,'synthetic-png');}});f.api.setUser(UID,{state:'approved'});
 f.api.ingest([f.start(),f.event()]);await f.api.drain();assert.equal(f.api.records().at(-1).status,'watermark_failed');assert.match(f.api.records().at(-1).error,/浮水印失敗/);assert.ok(existsSync(f.api.records().at(-1).original_path));
 fail=false;f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.api.records().at(-1).status,'saved');
});
test('A09 重啟保留模式，舊未知重送仍不套用模式',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.ingest([f.start(),f.event('image',{deliveryContext:{isRedelivery:true}})]);await f.api.drain();assert.equal(f.api.records().at(-1).mode,0);
 const data=f.api.db.prepare('PRAGMA database_list').get().file,before=f.api.mode(UID);const second=createPhotoInbox({appData:path.dirname(data),destination:f.destination,line:f.line,now:f.time});assert.deepEqual(second.mode(UID),before);second.close();
});
for(const minutes of [10,30])test(`A06 ${minutes}分鐘邊界`,async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});f.api.settings.updatePreferences('local',UID,{mode:{minutes}});f.api.ingest([f.start()]);
 f.advance(minutes*60000-1);f.api.ingest([f.event()]);f.advance(1);f.api.ingest([f.event()]);await f.api.drain();assert.deepEqual(f.api.records().filter(r=>r.kind==='image').map(r=>r.mode),[1,0]);
});
test('A16 A17 A20 LINE設定隔離、取消開放/刪樣板後既有模式與後續設定',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});const template=f.api.settings.cloneTemplate('default','合成自訂樣板');template.fields.push({id:'custom',label:'查驗項目',showLabel:true,defaultValue:'預設查驗',enabled:true,allowUserValue:true,allowUserToggle:true});f.api.settings.saveTemplate(template);
 const command=data=>f.event('image',{type:'postback',postback:{data:JSON.stringify(data)},message:undefined});
 f.api.ingest([command({action:'template',templateId:template.id}),command({action:'value',field:'custom',value:'合成查驗'}),f.start()]);
 f.api.settings.deleteTemplate(template.id);f.api.ingest([f.event(),command({action:'template',templateId:template.id})]);await f.api.drain();
 assert.equal(f.api.records().find(r=>r.mode).snapshot.values.custom,'合成查驗');assert.match(f.replies.at(-1).messages[0].text,/失敗/);
 const def=f.api.settings.getTemplate('default');def.open=false;f.api.settings.saveTemplate(def);f.api.ingest([f.start()]);await f.api.drain();assert.match(f.replies.at(-1).messages[0].text,/未啟動/);
});
test('#24 刪除有 LINE 自填值的內建欄位後不再顯示，改名生效且進行中模式沿用快照',async t=>{
 const f=fixture(t);f.api.setUser(UID,{state:'approved'});const template=f.api.settings.getTemplate('default');template.fields.find(field=>field.id==='project').allowUserToggle=true;f.api.settings.saveTemplate(template);
 const command=data=>f.event('image',{type:'postback',postback:{data:JSON.stringify(data)},message:undefined});
 f.api.ingest([command({action:'value',field:'project',value:'使用者工程'}),command({action:'toggle',field:'project',enabled:false}),f.start()]);
 template.fields=template.fields.filter(field=>field.id!=='project');template.fields.find(field=>field.id==='receivedAt').label='拍照時間';f.api.settings.saveTemplate(template);
 f.api.ingest([command({action:'list',page:0}),f.event()]);await f.api.drain();
 const settingsReply=f.replies.find(reply=>reply.messages[0].text.includes('目前樣板：'));assert.ok(settingsReply);assert.doesNotMatch(settingsReply.messages[0].text,/工程名稱|使用者工程/);assert.match(settingsReply.messages[0].text,/拍照時間/);
 const current=f.api.settings.resolveSnapshot('local',UID);assert.equal(Object.hasOwn(current.values,'project'),false);assert.equal(Object.hasOwn(current.enabled,'project'),false);
 const photo=f.api.records().find(row=>row.mode);assert.equal(photo.snapshot.values.project,'使用者工程');assert.equal(photo.snapshot.enabled.project,false);assert.equal(photo.snapshot.template.fields.some(field=>field.id==='project'),true);
});
test('#26 進行中的拍照模式沿用 LOGO 欄位與位置設定快照',async t=>{
 let rendered;const f=fixture(t,{renderer:async options=>{rendered=options;writeFileSync(options.outputPath,'synthetic-watermark');}});f.api.setUser(UID,{state:'approved'});
 const template=f.api.settings.getTemplate('default');template.fields.find(field=>field.id==='logo').enabled=true;template.appearance.position='top-left';f.api.settings.saveTemplate(template);
 f.api.ingest([f.start()]);template.fields=template.fields.filter(field=>field.id!=='logo');template.appearance.position='bottom-right';f.api.settings.saveTemplate(template);
 f.api.ingest([f.event()]);await f.api.drain();assert.ok(rendered);assert.equal(rendered.template.fields.some(field=>field.id==='logo'&&field.enabled),true);assert.equal(rendered.template.appearance.position,'top-left');
});
test('A10 未知串流長度超限不留下part成功檔，空媒體拒絕',async t=>{
 const f=fixture(t,{quotaBytes:180000});f.api.setUser(UID,{state:'approved'});f.line.download=async()=>new Response(new ReadableStream({start(controller){controller.enqueue(Buffer.alloc(180000));controller.close();}}));
 f.api.ingest([f.event()]);await f.api.drain();assert.equal(f.api.records().at(-1).error,'STAGING_LIMIT');assert.equal(f.api.records().at(-1).original_path,null);assert.equal(readdirSync(path.join(f.root,'data','staging')).length,0);
 assert.throws(()=>f.api.ingest([f.event()]),/STAGING_LIMIT/);
 f.line.download=async()=>new Response('');f.api.retry(f.api.records().at(-1).id);await f.api.drain();assert.equal(f.api.records().at(-1).error,'EMPTY_MEDIA');
});
