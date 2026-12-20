import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,writeFile,mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
import {syntheticImages} from '../photo-inbox/generate-watermark-evidence.mjs';
import {renderWatermark} from '../photo-inbox/watermark.mjs';
import {seed} from '../photo-inbox/desktop/seed.mjs';
import {createCanvas} from '@napi-rs/canvas';

test('Issue 30 後台分開顯示通道狀態、重連進度與安全白話錯誤',async()=>{
 const source=await readFile(new URL('../photo-inbox/desktop/ui.js',import.meta.url),'utf8');
 for(const text of ['未啟動','連線中','重試中（第 ','執行中','正在重新連線','對外通道還沒接上，正在自動重試。'])assert.ok(source.includes(text),`缺少狀態文案：${text}`);
 assert.match(source,/錯誤代碼：\$\{esc\(connection\.error\)\}/);
 assert.ok(!source.includes('connection.baseUrl'),'畫面不得取得或顯示 tunnel 網址');
});

async function fixture(now,initialDestination){
 const root=await mkdtemp(path.join(tmpdir(),'pi-')),destination=path.join(root,'receipts');await mkdir(destination,{recursive:true});
 const service=createPhotoService({appData:path.join(root,'app'),destination:initialDestination??destination,allowInvalidDestination:true,allowNetwork:false,now});
 let picked=null,opened=null;const controller=createController({service,folder:root,credentials:{status:async()=>({stored:false,connected:false}),save:async()=>true},dialogs:{save:async()=>picked,json:async()=>picked,png:async()=>picked,folder:async()=>destination},openFile:async f=>{opened=f;return true;}});
 return {root,destination,service,invoke:controller.invoke,pick:f=>picked=f,opened:()=>opened,async close(){await service.close();await rm(root,{recursive:true,force:true});}};
}
test('A15 desktop: actual statuses, scrubbed errors, filters source data, IPC rejects commands',{skip:process.platform!=='win32'&&'僅支援 Windows：浮水印字型來源只有 Windows 系統字型（微軟正黑體）'},async()=>{
 const f=await fixture();try{await seed(f.service);const s=await f.invoke('state'),receipts=await f.invoke('receipts.list',{page:1,pageSize:10});assert.ok(s.status.lastReceived);assert.ok(s.status.lastSaved);assert.ok(s.status.storage.total>0);assert.equal('rows' in s,false);assert.equal(receipts.rows.length,2);assert.equal(receipts.rows.filter(r=>r.retryable).length,1);assert.ok(s.fonts.includes('Microsoft JhengHei'));assert.ok(s.users[0].effective.template);await assert.rejects(f.invoke('exec',{cmd:'anything'}));await assert.rejects(f.invoke('file.open',{id:'synthetic-text',variant:'../../secrets'}));
 f.pick(path.join(f.root,'errors.json'));await f.invoke('errors.export');const bytes=await readFile(path.join(f.root,'errors.json'),'utf8');for(const forbidden of ['synthetic-approved','synthetic-group','示範','https://','accessToken','secret'])assert.ok(!bytes.includes(forbidden));assert.equal(JSON.parse(bytes).length,1);
 await f.invoke('file.open',{id:'synthetic-text',variant:'original_path'});assert.ok(f.opened().endsWith('.txt'));
 }finally{await f.close();}
});
test('desktop: approval cancels mode, unjoined group state, settings preview rejects long roots, old SHA stable',async()=>{
 const f=await fixture();try{await seed(f.service);const c=f.service.core,row=c.records().find(r=>r.original_path),hash=async()=>createHash('sha256').update(await readFile(row.original_path)).digest('hex'),before=await hash();
 c.ingest([{webhookEventId:'mode',timestamp:Date.now(),source:{type:'user',userId:'synthetic-approved'},type:'postback',postback:{data:'photo:start'}}]);assert.ok(c.mode('synthetic-approved'));await f.invoke('user.save',{id:'synthetic-approved',name:'合成名稱',state:'disabled'});assert.equal(c.mode('synthetic-approved'),null);
 await f.invoke('group.save',{id:'new-group',name:'未加入群組',enabled:true});assert.equal(c.getGroup('new-group').joined,0);assert.equal(c.getGroup('new-group').notice,'not_joined');
 const g=c.settings.getGlobal();await assert.rejects(f.invoke('settings.save',{...g,destination:'C:\\'+'a'.repeat(130)}));await f.invoke('settings.save',{...g,mode:{minutes:10,count:1}});assert.equal(await hash(),before);
 }finally{await f.close();}
});
test('舊資料的 PNG watermark_path 維持原路徑並可從後台開啟',async()=>{
 const f=await fixture();try{await seed(f.service);const c=f.service.core,row=c.records().find(r=>r.id==='synthetic-text');const legacy=path.join(path.dirname(row.original_path),'舊版_浮水印.png');await writeFile(legacy,await createCanvas(32,32).encode('png'));
 c.db.prepare('UPDATE inbox_events SET watermark_path=? WHERE account=? AND id=?').run(legacy,'local',row.id);
 assert.equal((await f.invoke('receipts.list',{page:1,pageSize:10})).rows.find(r=>r.id===row.id).watermark_path,legacy);
 await f.invoke('file.open',{id:row.id,variant:'watermark_path'});assert.equal(await realpath(f.opened()),await realpath(legacy));
 }finally{await f.close();}
});
test('開啟檔案位置只回傳服務端目前生效的收件資料夾，不接受畫面路徑',async()=>{
 const f=await fixture();try{const attacker=path.join(f.root,'畫面任意路徑');assert.equal(await f.invoke('destination.open',{destination:attacker}),f.destination);}
 finally{await f.close();}
});
test('每日文字紀錄的每筆收件都顯示並開啟同一原件，舊式單則文字檔仍可開啟',async()=>{
 const f=await fixture(()=>Date.parse('2026-11-29T04:05:06Z'));try{
  const c=f.service.core,user='daily-text-user';c.setUser(user,{name:'每日文字測試',state:'approved'});
  const make=id=>({type:'message',webhookEventId:id,timestamp:1,source:{type:'user',userId:user},message:{id,type:'text',text:id}});c.ingest([make('daily-text-1'),make('daily-text-2')]);await c.drain();
   const rows=(await f.invoke('receipts.list',{page:1,pageSize:10})).rows.filter(row=>row.id.startsWith('daily-text-'));assert.equal(rows.length,2);assert.equal(rows[0].original_path,rows[1].original_path);
  await f.invoke('file.open',{id:rows[0].id,variant:'original_path'});const dailyOpened=f.opened();await f.invoke('file.open',{id:rows[1].id,variant:'original_path'});assert.equal(f.opened(),dailyOpened);
  const legacy=path.join(path.dirname(rows[0].original_path),'2026-11-29_120000_每日文字測試_77.txt');await writeFile(legacy,'舊式單則文字檔','utf8');c.db.prepare('UPDATE inbox_events SET original_path=? WHERE account=? AND id=?').run(legacy,'local',rows[0].id);
  await f.invoke('file.open',{id:rows[0].id,variant:'original_path'});assert.equal(await realpath(f.opened()),await realpath(legacy));assert.equal(await readFile(legacy,'utf8'),'舊式單則文字檔');
 }finally{await f.close();}
});
test('Issue 18：25 件只由服務端查當頁，依收到時間新到舊分成 10／10／5，翻頁仍可安全開檔',async()=>{
 let clock=Date.parse('2026-11-29T00:00:00Z');const f=await fixture(()=>clock);try{
  const c=f.service.core,user='paging-user';c.setUser(user,{name:'分頁測試',state:'approved'});
  for(let i=1;i<=25;i++){clock+=1000;c.ingest([{type:'message',webhookEventId:'paging-'+i,timestamp:clock,source:{type:'user',userId:user},message:{id:'paging-message-'+i,type:'text',text:'合成分頁 '+i}}]);await c.drain();}
  const first=await f.invoke('receipts.list',{page:1,pageSize:10}),second=await f.invoke('receipts.list',{page:2,pageSize:10}),third=await f.invoke('receipts.list',{page:3,pageSize:10});
  assert.deepEqual([first.rows.length,second.rows.length,third.rows.length],[10,10,5]);assert.equal(first.rows[0].id,'paging-25');assert.deepEqual([first.pages,second.pages,third.pages],[3,3,3]);
  await f.invoke('file.open',{id:second.rows[0].id,variant:'original_path'});assert.ok(f.opened().endsWith('_文字紀錄.txt'));
  await assert.rejects(f.invoke('receipts.list',{page:1,pageSize:100}),/分頁/);
 }finally{await f.close();}
});
test('A16-A20 desktop: template permissions/order/logo preserved on export and separate-install import',{skip:process.platform!=='win32'&&'僅支援 Windows：浮水印字型來源只有 Windows 系統字型（微軟正黑體）'},async()=>{
 const a=await fixture(),b=await fixture();try{
 await syntheticImages(path.join(a.root,'images'));const t=a.service.core.settings.getTemplate('default');t.name='自訂驗收';t.fields.push({id:'custom',label:'查驗項目',defaultValue:'長中文欄位測試'.repeat(20),enabled:true,showLabel:false,allowUserValue:true,allowUserToggle:true});t.fields.unshift(t.fields.pop());t.open=false;t.appearance.background='table';t.appearance.backgroundColor='#FFFFFF';t.appearance.color='#182333';t.logo.data=(await readFile(path.join(a.root,'images','logo.png'))).toString('base64');t.fields.find(f=>f.id==='logo').enabled=true;
 const saved=await a.invoke('template.save',t);a.pick(path.join(a.root,'template.json'));await a.invoke('template.export',{id:saved.id});b.pick(path.join(a.root,'template.json'));const imported=await b.invoke('template.import');assert.notEqual(saved.id,imported.id);assert.deepEqual({...imported,id:saved.id},saved);
 await assert.rejects(Promise.resolve().then(()=>b.service.core.settings.updatePreferences('local','u',{templateId:imported.id})));
 const clone=await a.invoke('template.clone',{id:saved.id});await a.invoke('template.default',{id:clone.id});await a.invoke('template.delete',{id:saved.id});assert.equal(a.service.core.settings.getTemplate(saved.id),null);
 for(const orientation of ['portrait','landscape']){const p=await b.invoke('preview',{template:imported,orientation});assert.ok(p.data.startsWith('data:image/jpeg;base64,'));assert.ok(p.bounds.width<=p.width*.5+.01);assert.ok(p.bounds.height<=p.height*.5+.01);}
 const invalid={...t,logo:{...t.logo,data:'eA=='}};await assert.rejects(b.invoke('template.save',invalid));
 }finally{await a.close();await b.close();}
});
test('#24 desktop: controller 拒絕空欄位、重複 id 與空白名稱',async()=>{
 const f=await fixture();try{const template=f.service.core.settings.getTemplate('default'),field=template.fields.find(item=>item.id==='project');await assert.rejects(f.invoke('template.save',{...template,fields:[]}),/至少要保留一個欄位/);await assert.rejects(f.invoke('template.save',{...template,fields:[field,{...field}]}),/欄位 id 不能重複/);await assert.rejects(f.invoke('template.save',{...template,fields:[{...field,label:'   '}]}),/文字長度不正確/);}finally{await f.close();}
});
test('#24 desktop: controller 允許移除系統欄位後儲存',{skip:process.platform!=='win32'&&'浮水印預覽字型來源僅支援 Windows'},async()=>{
 const f=await fixture();try{const template=f.service.core.settings.getTemplate('default'),one={...template,fields:[template.fields.find(field=>field.id==='project')]};assert.equal((await f.invoke('template.save',one)).fields.length,1);}finally{await f.close();}
});
test('#26 desktop: fieldDefaults 不列拍攝者且 controller 拒絕新增',async()=>{
 const f=await fixture();try{const state=await f.invoke('state'),template=state.templates.find(item=>item.id==='default');assert.equal(state.fieldDefaults.some(field=>field.id==='sender'),false);await assert.rejects(f.invoke('template.save',{...template,fields:[...template.fields,{id:'sender',label:'拍攝者',showLabel:true,defaultValue:'',enabled:true,allowUserValue:false,allowUserToggle:false}]}),/拍攝者欄位已停用/);}finally{await f.close();}
});
test('A18 ratio bounds apply to text and logo; reject invalid bounds; original SHA stable',{skip:process.platform!=='win32'&&'僅支援 Windows：浮水印字型來源只有 Windows 系統字型（微軟正黑體）'},async()=>{
 const f=await fixture();try{await syntheticImages(f.root);const t=f.service.core.settings.getTemplate('default');t.appearance.maxWidthRatio=.3;t.appearance.maxHeightRatio=.25;t.fields[1].defaultValue='長中文'.repeat(70);const inputPath=path.join(f.root,'landscape.png'),before=await readFile(inputPath);const out=await renderWatermark({inputPath,outputPath:path.join(f.root,'out.jpg'),template:t,receivedAt:Date.now()});assert.ok(out.bounds.width<=300);assert.ok(out.bounds.height<=162.5);assert.deepEqual(await readFile(inputPath),before);t.appearance.maxHeightRatio=0;await assert.rejects(renderWatermark({inputPath,outputPath:path.join(f.root,'bad.jpg'),template:t,receivedAt:Date.now()}));
 }finally{await f.close();}
});
test('A15 lastSaved is actual successful storage time, not receipt time',async()=>{
 let clock=Date.UTC(2026,10,28,1);const f=await fixture(()=>clock);try{
  f.service.core.setUser('u',{name:'合成',state:'approved'});f.service.core.ingest([{webhookEventId:'receipt',timestamp:clock,source:{type:'user',userId:'u'},type:'message',message:{id:'m',type:'text',text:'合成文字'}}]);
  const received=clock;clock+=60000;await f.service.core.drain();const s=f.service.status();assert.equal(s.lastReceived,received);assert.equal(s.lastSaved,clock);
 }finally{await f.close();}
});

for(const invalid of [path.parse(path.resolve('.')).root+'a'.repeat(130),'relative/receipts','']){
 test('desktop: invalid root opens management, accepts empty ingest, pauses archival, recovers without restart: '+invalid.slice(0,12),async()=>{
  const f=await fixture(undefined,invalid);try{
   const state=await f.invoke('state');assert.equal(state.global.destination,invalid);
   assert.match(state.status.receiving.error,/收件根目錄/);assert.equal(state.status.receiving.paused,true);
   await assert.rejects(f.invoke('settings.preview',state.global),/收件根目錄/);
   await assert.rejects(f.invoke('settings.save',state.global),/收件根目錄/);
   assert.deepEqual(f.service.core.ingest([]),{accepted:0});
   assert.equal(await f.service.core.drain(),0);assert.deepEqual(f.service.core.records(),[]);
   await f.invoke('settings.save',{...state.global,destination:f.destination});
   assert.deepEqual((await f.invoke('state')).status.receiving,{paused:false,error:null});
   await seed(f.service);assert.equal(f.service.core.records().find(r=>r.id==='synthetic-text').status,'saved');
  }finally{await f.close();}
 });
}

test('desktop: persisted invalid destination survives restart and can be repaired',async()=>{
 const f=await fixture();try{
  const g=f.service.core.settings.getGlobal();g.destination='relative/persisted';
  f.service.core.db.prepare('UPDATE photo_settings SET value=? WHERE key=?').run(JSON.stringify(g),'global');
  await f.invoke('destination.recheck');const state=await f.invoke('state');assert.equal(state.status.receiving.paused,true);assert.match(state.status.receiving.error,/收件根目錄/);
  await f.invoke('settings.save',{...g,destination:f.destination});assert.equal((await f.invoke('state')).status.receiving.paused,false);
 }finally{await f.service.close();}
 const reopened=createPhotoService({appData:path.join(f.root,'app'),destination:f.destination,allowInvalidDestination:true,allowNetwork:false});
 try{assert.equal(reopened.status().receiving.paused,false);
  const g=reopened.core.settings.getGlobal();g.destination='relative/persisted';
  reopened.core.db.prepare('UPDATE photo_settings SET value=? WHERE key=?').run(JSON.stringify(g),'global');
 }finally{await reopened.close();}
 const invalid=createPhotoService({appData:path.join(f.root,'app'),destination:f.destination,allowInvalidDestination:true,allowNetwork:false});
 try{assert.equal(invalid.status().receiving.paused,true);assert.match(invalid.status().receiving.error,/收件根目錄/);
  invalid.core.settings.updateGlobal({destination:f.destination});invalid.core.checkDestination();await seed(invalid);assert.equal(invalid.core.records().find(r=>r.id==='synthetic-text').status,'saved');
 }finally{await invalid.close();await rm(f.root,{recursive:true,force:true});}
});
