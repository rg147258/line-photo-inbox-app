import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRichMenuManager,richMenuDefinition} from '../photo-inbox/rich-menu.mjs';
import {createLineAdapter} from '../photo-inbox/transport.mjs';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
import {drawingSettings} from '../photo-inbox/desktop/drawing-view.mjs';

const image=readFileSync(new URL('../photo-inbox/assets/rich-menu.png',import.meta.url));
const cases=[];
after(()=>{if(process.env.PHOTO_INBOX_MENU_EVIDENCE)writeFileSync(process.env.PHOTO_INBOX_MENU_EVIDENCE,JSON.stringify({scope:'僅模擬 LINE API，未連真實 LINE',cases},null,2)+'\n');});
function mock(){
 const calls=[],menus=[],images=new Map();let defaultId=null,sequence=0,mode='ok';
 const fetcher=async(url,options={})=>{
  const u=new URL(url),method=options.method||'GET';
  calls.push({method,host:u.hostname,path:u.pathname,...(method==='POST'&&u.pathname.endsWith('/richmenu')?{menu:JSON.parse(options.body)}:{}),...(Buffer.isBuffer(options.body)?{imageBytes:options.body.length}:{} )});
  if(mode==='offline')throw Error('never expose credential or URL');
  if(mode==='invalid')return new Response('',{status:401});
  if(u.pathname==='/v2/bot/info')return Response.json({userId:'U'+'a'.repeat(32)});
  if(u.pathname==='/v2/bot/richmenu/list')return Response.json({richmenus:menus});
  if(u.pathname==='/v2/bot/richmenu'&&method==='POST'){
   if(mode==='create-failure')return new Response('',{status:503});
   const menu={...JSON.parse(options.body),richMenuId:'richmenu-synthetic-'+(++sequence)};menus.push(menu);
   if(mode==='lost-create'){mode='ok';throw Error('lost response');}
   return Response.json({richMenuId:menu.richMenuId});
  }
  const content=u.pathname.match(/^\/v2\/bot\/richmenu\/(richmenu-[\w-]+)\/content$/);
  if(content){
   if(method==='POST'){
    if(mode==='image-failure')return new Response('',{status:500});
    images.set(content[1],mode==='wrong-upload'?Buffer.from('wrong'):Buffer.from(options.body));
    if(mode==='lost-image'){mode='ok';throw Error('lost upload response');}
    return Response.json({});
   }
   return images.has(content[1])?new Response(images.get(content[1]),{headers:{'Content-Type':'image/png'}}):new Response('',{status:404});
  }
  if(u.pathname==='/v2/bot/user/all/richmenu')return mode==='default-readback-failure'?Response.json({richMenuId:'richmenu-wrong-default'}):defaultId?Response.json({richMenuId:defaultId}):new Response('',{status:404});
  const set=u.pathname.match(/^\/v2\/bot\/user\/all\/richmenu\/(richmenu-[\w-]+)$/);
  if(set&&method==='POST'){
   if(mode==='default-failure')return new Response('',{status:503});
   defaultId=set[1];return Response.json({});
  }
  const deleted=u.pathname.match(/^\/v2\/bot\/richmenu\/(richmenu-[\w-]+)$/);
  if(deleted&&method==='DELETE'){
   if(mode==='delete-failure')return new Response('',{status:500});
   const index=menus.findIndex(menu=>menu.richMenuId===deleted[1]);
   if(index<0)return new Response('',{status:404});
   menus.splice(index,1);images.delete(deleted[1]);
   if(mode==='lost-delete'){mode='ok';throw Error('lost delete response');}
   return Response.json({});
  }
  throw Error('unexpected route');
 };
 return {calls,menus,images,fetcher,set mode(v){mode=v;},get mode(){return mode;},get defaultId(){return defaultId;},set defaultId(v){defaultId=v;}};
}
function setup(t,m=mock()){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const line=createLineAdapter({accessToken:'synthetic-token',fetcher:m.fetcher});
 const manager=createRichMenuManager({db,line,loadImage:async()=>image,now:()=>12345});
 return {db,line,manager,m};
}
const countCreate=calls=>calls.filter(x=>x.method==='POST'&&x.path==='/v2/bot/richmenu').length;
function evidence(name,m,result,extra={}){cases.push({name,input:'合成憑證、核准圖片、三格postback；僅mock fetcher',newResult:result,apiCalls:structuredClone(m.calls),assertionsPassed:true,...extra});}
function revisedImage(){
 // 加入合法 tEXt chunk，改變指紋但保留可解碼的同尺寸 PNG。
 assert.equal(image.subarray(-8,-4).toString(),'IEND');
 const data=Buffer.from('revision\0synthetic-v2'),type=Buffer.from('tEXt'),chunk=Buffer.alloc(data.length+12);
 chunk.writeUInt32BE(data.length);type.copy(chunk,4);data.copy(chunk,8);let crc=0xffffffff;
 for(const value of Buffer.concat([type,data])){crc^=value;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 chunk.writeUInt32BE((crc^0xffffffff)>>>0,chunk.length-4);
 return Buffer.concat([image.subarray(0,-12),chunk,image.subarray(-12)]);
}
function upgradedManager({db,line}){return createRichMenuManager({db,line,loadImage:async()=>revisedImage(),now:()=>45678});}

// 固定離線樣本，驗證換圖不依賴版本庫歷史。
for(const [mode,stage] of [['create-failure','create'],['wrong-upload','image']]){
 test(`正式換圖 ${mode} 保留舊預設及圖片，恢復後只切換一次`,async t=>{
  const {db,line,m,manager}=setup(t);
  const previous=readFileSync(new URL('../fixtures/rich-menu-before-26.png',import.meta.url));
  const oldManager=createRichMenuManager({db,line,loadImage:async()=>previous});
  assert.equal((await oldManager.ensure()).state,'ready');
  const oldId=m.defaultId,oldName=m.menus[0].name,start=m.calls.length;
  m.mode=mode;
  const failure=await manager.ensure();
  assert.equal(failure.state,'failed');assert.equal(failure.stage,stage);
  const calls=m.calls.slice(start);
  assert.equal(countCreate(calls),1);
  const nextName=calls.find(c=>c.menu).menu.name;
  assert.notEqual(nextName.split('/').at(-1),oldName.split('/').at(-1));
  assert.equal(m.defaultId,oldId);assert.deepEqual(m.images.get(oldId),previous);
  assert.ok(m.menus.some(row=>row.richMenuId===oldId&&row.name===oldName));
  assert.ok(!calls.some(c=>c.method==='DELETE'||(c.method==='POST'&&c.path.includes('/user/all/'))));
  // 模擬遠端恢復正確內容。既有錯圖時產品不會主動覆蓋。
  if(mode==='wrong-upload')m.images.set(m.menus.find(row=>row.name===nextName).richMenuId,image);
  m.mode='ok';
  const retry=m.calls.length;
  assert.equal((await manager.ensure()).state,'ready');
  const newId=m.defaultId;
  assert.notEqual(newId,oldId);assert.deepEqual(m.images.get(newId),image);
  assert.deepEqual(m.menus.map(row=>row.richMenuId),[newId]);
  assert.equal((await manager.ensure()).state,'ready');
  assert.equal(countCreate(m.calls.slice(retry)),mode==='create-failure'?1:0);
  assert.equal(m.calls.slice(start).filter(c=>c.method==='POST'&&c.path.includes('/user/all/')).length,1);
 });
}

test('A21 首次完成建立、附圖、設預設；三格動作與圖片座標吻合',async t=>{
 const {manager,m}=setup(t);const result=await manager.ensure();assert.equal(result.state,'ready');
 assert.equal(countCreate(m.calls),1);assert.equal(m.images.size,1);assert.equal(m.defaultId,m.menus[0].richMenuId);
 assert.deepEqual(m.menus[0].areas,richMenuDefinition.areas);
 assert.equal(m.calls.find(c=>c.method==='POST'&&c.path.endsWith('/content')).host,'api-data.line.me');
 assert.equal(m.calls.filter(c=>c.method==='POST').length,3);
 assert.equal(m.menus[0].areas.reduce((n,r)=>n+r.bounds.width,0),2500);
 assert.deepEqual(m.menus[0].areas.map(x=>x.action.data),['photo:start','watermark:settings','help']);
 evidence('首次有效憑證',m,result);
});
test('A21 相同選單重跑、重開管理器、同時按重建均不重複建立／附圖／設預設',async t=>{
 const {manager,m,db,line}=setup(t);await manager.ensure();const first=m.calls.length;
 await Promise.all([manager.ensure(),manager.ensure(),manager.ensure()]);
 const restarted=createRichMenuManager({db,line,loadImage:async()=>image});await restarted.ensure();
 assert.equal(countCreate(m.calls),1);assert.equal(m.calls.filter(c=>c.method==='POST').length,3);
 assert.equal(countCreate(m.calls.slice(first)),0);assert.equal(m.calls.slice(first).filter(c=>c.method==='POST').length,0);
 evidence('已完成選單重跑與重啟',m,restarted.status(),{repeatCreateCount:0});
});
test('A21 自建選單保持原樣；沒有本owner舊版時零刪除且沒有unlink',async t=>{
 const {manager,m}=setup(t);const custom={richMenuId:'richmenu-synthetic-owner',name:'使用者自建選單',size:{width:1200,height:405},areas:[]};
 m.menus.push(structuredClone(custom));await manager.ensure();await manager.ensure();
 assert.deepEqual(m.menus[0],custom);assert.equal(m.menus.length,2);assert.equal(m.calls.some(c=>c.method==='DELETE'),false);
 evidence('已存在使用者自建其他選單',m,manager.status(),{customMenuUnchanged:true});
});
for(const [mode,code] of [['invalid','LINE_HTTP_401'],['offline','LINE_RESULT_UNKNOWN']])test(`A22 ${mode}不外洩錯誤內容，修正後可重試`,async t=>{
 const {manager,m}=setup(t);m.mode=mode;const bad=await manager.ensure();assert.equal(bad.state,'failed');assert.equal(bad.code,code);assert.equal(countCreate(m.calls),0);
 assert.ok(!JSON.stringify(bad).includes('synthetic-token'));assert.ok(!JSON.stringify(bad).includes('never expose'));
 m.mode='ok';assert.equal((await manager.ensure()).state,'ready');
 evidence(mode==='invalid'?'錯誤token後修正':'斷網後恢復',m,manager.status(),{failure:bad});
});
for(const mode of ['image-failure','default-failure','lost-create','lost-image'])test(`A21 A22 ${mode}中斷後沿用同一物件復原`,async t=>{
 const {manager,m}=setup(t);m.mode=mode;const bad=await manager.ensure();assert.equal(bad.state,'failed');
 m.mode='ok';const good=await manager.ensure();assert.equal(good.state,'ready');
 assert.equal(countCreate(m.calls),1);assert.equal(m.menus.length,1);
 evidence(mode,m,good,{failure:bad,duplicateCreateCount:0});
});
test('A21 不因遠端JSON物件鍵順序不同而重建',async t=>{
 const {manager,m}=setup(t);await manager.ensure();
 m.menus[0].areas=m.menus[0].areas.map(a=>({action:{data:a.action.data,label:a.action.label,type:a.action.type},bounds:{height:a.bounds.height,width:a.bounds.width,y:a.bounds.y,x:a.bounds.x}}));
 assert.equal((await manager.ensure()).state,'ready');assert.equal(countCreate(m.calls),1);
});
test('A22 圖片遺失／尺寸錯誤及遠端圖片不符均失敗，不假稱建立完成',async t=>{
 const {manager,m,line,db}=setup(t);await manager.ensure();m.images.set(m.defaultId,Buffer.from('other-image'));
 const mismatch=await manager.ensure();assert.equal(mismatch.state,'failed');assert.equal(mismatch.code,'RICH_MENU_IMAGE_MISMATCH');assert.equal(countCreate(m.calls),1);
 const broken=createRichMenuManager({db,line,loadImage:async()=>Buffer.from('not PNG')});assert.equal((await broken.ensure()).code,'RICH_MENU_IMAGE_INVALID');
});
test('A22 預設網路關閉，錯誤憑證不會令HTTP收件服務當掉；更新事務期間零LINE呼叫',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'pi-rich-menu-service-')),destination=path.join(root,'out');mkdirSync(destination);
 const m=mock();m.mode='invalid';let accepting=false;
 const service=createPhotoService({appData:path.join(root,'data'),destination,channelSecret:'synthetic-secret',accessToken:'synthetic-token',fetcher:m.fetcher,accepting:()=>accepting});t.after(()=>service.close());
 const {port}=await service.start({quickTunnel:false});await service.ensureRichMenu();assert.equal(m.calls.length,0);
 accepting=true;await service.ensureRichMenu();assert.equal(service.status().richMenu.code,'LINE_HTTP_401');
 assert.deepEqual(service.exportErrors().map(row=>({id:row.id,error:row.error,stage:row.stage})),[{id:'rich-menu',error:'LINE_HTTP_401',stage:'CREDENTIALS'}]);
 assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status,404);
 m.mode='ok';assert.equal((await service.rebuildRichMenu()).state,'ready');
 const offline=createLineAdapter({accessToken:'synthetic-token'});await assert.rejects(offline.botInfo(),/LINE_NETWORK_DISABLED/);
 evidence('服務存活、事務閘門與重建',m,service.status().richMenu,{listenerAlive:true});
});

test('升版完成附圖及預設讀回後，只刪完整精確owner舊指紋；重跑零次多刪',async t=>{
 const context=setup(t),{manager,m}=context;await manager.ensure();
 const oldId=m.defaultId,oldName=m.menus[0].name;
 const wrongOwner=oldName.split('/');wrongOwner[1]=(wrongOwner[1][0]==='a'?'b':'a')+wrongOwner[1].slice(1);
 const protectedRows=[
  {richMenuId:'richmenu-user-created',name:'使用者自建選單'},
  {richMenuId:'richmenu-other-owner',name:wrongOwner.join('/')},
  {richMenuId:'richmenu-prefix-only',name:oldName.split('/').slice(0,2).join('/')+'/not-a-complete-name'},
  {richMenuId:'richmenu-extra-suffix',name:oldName+'/extra'},
  {richMenuId:'richmenu-invalid-fingerprint',name:oldName.slice(0,-1)+'z'},
  {richMenuId:'richmenu-other-bot',name:oldName.replace(/\/([a-f0-9]{16})\//,'/'+'f'.repeat(16)+'/')}
 ];
 m.menus.push(...structuredClone(protectedRows));const before=m.calls.length;
 const upgraded=upgradedManager(context);assert.equal((await upgraded.ensure()).state,'ready');
 const newId=m.defaultId;assert.notEqual(newId,oldId);assert.equal(m.menus.some(x=>x.richMenuId===oldId),false);
 for(const row of protectedRows)assert.deepEqual(m.menus.find(x=>x.richMenuId===row.richMenuId),row);
 const operations=m.calls.slice(before),deletions=operations.filter(c=>c.method==='DELETE');assert.deepEqual(deletions.map(c=>c.path),['/v2/bot/richmenu/'+oldId]);
 const firstDelete=operations.findIndex(c=>c.method==='DELETE'),setDefault=operations.findIndex(c=>c.method==='POST'&&c.path==='/v2/bot/user/all/richmenu/'+newId);
 assert.ok(setDefault>=0&&setDefault<firstDelete);
 assert.ok(operations.slice(setDefault+1,firstDelete).filter(c=>c.method==='GET'&&c.path==='/v2/bot/user/all/richmenu').length>=1);
 assert.equal(operations.some(c=>c.method==='DELETE'&&c.path.includes('/user/all/')),false);
 const sameVersion={...structuredClone(m.menus.find(x=>x.richMenuId===newId)),richMenuId:'richmenu-same-version-duplicate'};m.menus.push(sameVersion);
 const repeatStart=m.calls.length;await upgraded.ensure();
 assert.equal(m.calls.slice(repeatStart).filter(c=>c.method==='DELETE').length,0);
 assert.ok(m.menus.some(x=>x.richMenuId===sameVersion.richMenuId));assert.ok(m.menus.some(x=>x.richMenuId===m.defaultId));
 evidence('新版確認後只清本owner舊指紋、保護自建／近似／同版與當前預設',m,upgraded.status(),{oldId,newId,protectedRowsUnchanged:true,repeatExtraDeleteCount:0,assertions:{onlyExactOwnedOldDeleted:true,foreignMalformedAndSameVersionPreserved:true,currentDefaultPreserved:true,deleteAfterSetAndReadback:true,noDefaultUnlink:true,repeatZeroExtraDelete:true}});
});
for(const mode of ['image-failure','default-failure','default-readback-failure'])test(`升版 ${mode} 時零刪舊版`,async t=>{
 const context=setup(t),{manager,m}=context;await manager.ensure();const old=structuredClone(m.menus[0]),before=m.calls.length;
 m.mode=mode;const upgraded=upgradedManager(context),failed=await upgraded.ensure();assert.equal(failed.state,'failed');
 assert.equal(m.calls.slice(before).some(c=>c.method==='DELETE'),false);assert.deepEqual(m.menus.find(x=>x.richMenuId===old.richMenuId),old);
 evidence('升版未完整確認不刪舊版：'+mode,m,failed,{deleteCount:0,oldRetained:true,assertions:{failureNotReportedReady:true,zeroDeleteBeforeFullConfirmation:true,oldMenuRetained:true}});
});
for(const mode of ['delete-failure','lost-delete'])test(`升版 ${mode} 安全重試且不冒稱全部完成`,async t=>{
 const context=setup(t),{manager,m}=context;await manager.ensure();const oldId=m.defaultId;
 m.mode=mode;const upgraded=upgradedManager(context),failed=await upgraded.ensure();
 assert.equal(failed.state,'failed');assert.equal(failed.stage,'cleanup');assert.equal(failed.defaultReady,true);assert.equal(failed.cleanupPending,true);assert.match(failed.reason,/清理未完成/);
 const current=m.defaultId;assert.notEqual(current,oldId);assert.ok(m.menus.some(x=>x.richMenuId===current));
 m.mode='ok';const retryStart=m.calls.length;assert.equal((await upgraded.ensure()).state,'ready');
 assert.equal(countCreate(m.calls),2);assert.equal(m.menus.some(x=>x.richMenuId===oldId),false);assert.equal(m.defaultId,current);
 const repeat=m.calls.length;await upgraded.ensure();assert.equal(m.calls.slice(repeat).some(c=>c.method==='DELETE'),false);
 if(mode==='lost-delete')assert.equal(m.calls.slice(retryStart).some(c=>c.method==='DELETE'),false);
 evidence('舊版清理失敗安全重試：'+mode,m,upgraded.status(),{failure:failed,currentPreserved:true,repeatExtraDeleteCount:0,assertions:{cleanupFailureReported:true,newDefaultPreserved:true,noExtraCreateOnRetry:true,repeatZeroExtraDelete:true,lostDeleteNotRepeated:mode==='lost-delete'?true:null}});
});
test('清理前預設被其他操作換走，停止清理且不刪當前預設',async t=>{
 const context=setup(t),{manager,m,line}=context;await manager.ensure();const oldId=m.defaultId;
 let reads=0;const wrapped={...line,async defaultRichMenu(){const result=await line.defaultRichMenu();if(++reads===3){m.defaultId=oldId;return {richMenuId:oldId};}return result;}};
 const upgraded=createRichMenuManager({db:context.db,line:wrapped,loadImage:async()=>revisedImage()});
 const before=m.calls.length,result=await upgraded.ensure();assert.equal(result.state,'failed');assert.equal(result.stage,'cleanup');assert.equal(result.defaultReady,false);
 assert.equal(m.calls.slice(before).some(c=>c.method==='DELETE'),false);assert.ok(m.menus.some(x=>x.richMenuId===oldId));
 evidence('清理前預設變更，保留當前預設',m,result,{deleteCount:0,assertions:{defaultChangeStopsCleanup:true,currentDefaultRetained:true,zeroDelete:true}});
});

const menuHint='選單還沒更新，請按『重新建立圖文選單』';
const drawingImage=readFileSync(new URL('../photo-inbox/assets/rich-menu-drawing.png',import.meta.url));
const testButton=(label,op)=>`<button data-action="${op}">${label}</button>`;
async function menuFixture(t,{fetcher=mock(), wrap=fn=>fn, credentials=true}={}){
 const root=mkdtempSync(path.join(tmpdir(),'lpi-menu-drawing-'));
 const appData=path.join(root,'app'),documents=path.join(root,'docs'),destination=path.join(root,'out');
 mkdirSync(documents);mkdirSync(destination);
 let service,controller;
 async function start(){
  service=createPhotoService({appData,destination,...(credentials?{accessToken:'synthetic'}:{}),fetcher:wrap(fetcher.fetcher)});
  controller=createController({service,folder:appData});
  await service.start({quickTunnel:false});
 }
 await start();
 t.after(()=>service?.close());
 // stop() waits for the startup provisioning attempt without issuing a rebuild.
 const bootMenu=async()=>{await service.stop();return controller.invoke('state');};
 return {m:fetcher,bootMenu,get service(){return service;},
  async restart(){await service.close();await start();return bootMenu();},
  toggle:enabled=>controller.invoke('drawing.configure',{enabled,documents}),
  state:()=>controller.invoke('state'),rebuild:()=>controller.invoke('richMenu.rebuild')};
}
function settingsMarkup(state){
 return drawingSettings(state.drawing,String,String,testButton,state.status.richMenu);
}
function installedMenu(m){return m.menus.find(row=>row.richMenuId===m.defaultId);}
function checkThree(m){
 const {richMenuId,name,...payload}=installedMenu(m);
 assert.match(name,/\/822f1bca991b5da0d3285742$/);
 assert.equal(createHash('sha256').update(JSON.stringify(payload)).update(m.images.get(richMenuId)).digest('hex').slice(0,24),'822f1bca991b5da0d3285742');
 assert.equal(createHash('sha256').update(m.images.get(richMenuId)).digest('hex'),'bb0ff46db161c67827647c7d5448a534a1f7b67222e8175619d6e343ee2c872c');
}
function checkFour(m){
 const {size,areas,chatBarText,richMenuId}=installedMenu(m);
 assert.deepEqual(size,{width:2500,height:843});
 assert.equal(chatBarText,'拍照與設定');
 assert.deepEqual(areas,[
  ['拍傳照片','photo:start'],['查圖面','drawing:start'],['浮水印設定','watermark:settings'],['使用說明','help']
 ].map(([label,data],i)=>({bounds:{x:i*625,y:0,width:625,height:843},action:{type:'postback',label,data}})));
 assert.ok(m.images.get(richMenuId).equals(drawingImage));
}
test('LPI-58 啟動、全體設定與重建可來回切換三格和四格，只清本安裝選單',async t=>{
 const f=await menuFixture(t),{m}=f;
 await f.bootMenu();checkThree(m);
 const initialId=m.defaultId,initialCalls=m.calls.length;
 await f.restart();checkThree(m);assert.equal(m.defaultId,initialId);
 assert.ok(m.calls.slice(initialCalls).every(c=>c.method==='GET'));
 const manual={richMenuId:'richmenu-manual',name:'自建選單'};
 const foreign={richMenuId:'richmenu-foreign',name:installedMenu(m).name.replace(/\/[a-f0-9]{32}\//,'/'+'f'.repeat(32)+'/')};
 m.menus.push(manual,foreign);
 await f.toggle(true);
 const pending=await f.state();
 assert.notEqual(pending.status.richMenu.state,'ready');
 const markup=settingsMarkup(pending);
 assert.ok(markup.includes(menuHint));
 assert.ok(markup.includes(testButton('重新建立圖文選單','richMenu.rebuild')));
 assert.equal((await f.rebuild()).status.richMenu.state,'ready');
 checkFour(m);
 assert.deepEqual(f.service.richMenu.areas.map(a=>a.data),['photo:start','drawing:start','watermark:settings','help']);
 assert.deepEqual(m.menus.filter(row=>row.richMenuId!==m.defaultId),[manual,foreign]);
 assert.ok(!settingsMarkup(await f.state()).includes(menuHint));
 await f.toggle(false);assert.ok(settingsMarkup(await f.state()).includes(menuHint));
 assert.equal((await f.rebuild()).status.richMenu.state,'ready');checkThree(m);
 await f.toggle(true); // Startup must honor the saved switch even with no explicit rebuild.
 assert.equal((await f.restart()).status.richMenu.state,'ready');checkFour(m);
 const fourId=m.defaultId,before=m.calls.length;
 assert.ok(!settingsMarkup(await f.restart()).includes(menuHint));
 assert.equal(m.defaultId,fourId);
 assert.ok(m.calls.slice(before).every(c=>c.method==='GET'));
});

for(const [mode,code] of [['image-failure','LINE_HTTP_500'],['invalid','LINE_HTTP_401'],['offline','LINE_RESULT_UNKNOWN']]){
 test(`LPI-58 ${mode} 保留原選單和重建提示，重啟後仍可判斷`,async t=>{
  const f=await menuFixture(t),{m}=f;await f.bootMenu();const oldId=m.defaultId;
  m.mode=mode;await f.toggle(true);
  const bad=await f.rebuild();
  assert.equal(bad.status.richMenu.code,code);
  assert.ok(settingsMarkup(bad).includes(menuHint));
  assert.equal(m.defaultId,oldId);checkThree(m);
  assert.equal(m.calls.some(c=>c.method==='DELETE'),false);
  assert.ok(settingsMarkup(await f.restart()).includes(menuHint));
  m.mode='ok';
  const good=await f.rebuild();assert.equal(good.status.richMenu.state,'ready');checkFour(m);
  assert.ok(!settingsMarkup(good).includes(menuHint));
 });
}
test('LPI-58 未填 LINE 憑證時仍有白話提示及重建按鈕',async t=>{
 const f=await menuFixture(t,{credentials:false});
 await f.bootMenu();await f.toggle(true);
 const markup=settingsMarkup(await f.rebuild());
 assert.ok(markup.includes(menuHint));
 assert.match(markup,/尚未填入 LINE 憑證/);
 assert.doesNotMatch(markup,/LINE_CREDENTIAL_MISSING|LINE_HTTP/);
 assert.equal(f.m.calls.length,0);
});

test('LPI-58 上傳途中關閉，接著連按兩次重建，最後維持三格', {timeout:15000},async t=>{
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 let pauseUpload=false;
 const f=await menuFixture(t,{wrap:fetcher=>async(url,options)=>{
  if(pauseUpload&&options.method==='POST'&&new URL(url).pathname.endsWith('/content')){
   pauseUpload=false;entered.resolve();await gate.promise;
  }
  return fetcher(url,options);
 }});
 t.after(()=>gate.resolve());
 await f.bootMenu();const oldId=f.m.defaultId;
 await f.toggle(true);pauseUpload=true;
 const opening=f.rebuild();
 try{
  await Promise.race([entered.promise,opening.then(()=>assert.fail('重建沒有上傳四格圖片'))]);
  await f.toggle(false);
  assert.notEqual((await f.state()).status.richMenu.state,'ready');
  const closing=Promise.all([f.rebuild(),f.rebuild()]);
  gate.resolve();await opening;await closing;
  const state=await f.state();
  assert.equal(state.status.richMenu.state,'ready');checkThree(f.m);
  assert.equal(f.m.defaultId,oldId);
  assert.equal(countCreate(f.m.calls),2);
  assert.deepEqual(f.m.menus.map(row=>row.richMenuId),[oldId]);
  assert.ok(!settingsMarkup(state).includes(menuHint));
 }finally{gate.resolve();}
});
