// 以相同合成輸入實際執行前版／本版服務；所有 LINE 請求只能進注入 mock。
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createPhotoService} from './service.mjs';

const argument=key=>process.argv.find(a=>a.startsWith(`--${key}=`))?.slice(key.length+3);
const baseline=argument('baseline'),evidence=argument('evidence');
if(!baseline||!evidence)throw Error('需要 --baseline=基準樹 --evidence=JSON輸出檔');
const {createPhotoService:oldFactory}=await import(pathToFileURL(path.join(path.resolve(baseline),'photo-inbox','service.mjs')));
const image=await readFile(new URL('./assets/rich-menu.png',import.meta.url));
function fixture(mode='ok',withCustom=false){
 const calls=[],menus=withCustom?[{richMenuId:'richmenu-user-owned',name:'使用者自建選單',size:{width:800,height:270},areas:[]}]:[],images=new Map();
 let current=null,sequence=0;
 const customBefore=withCustom?structuredClone(menus[0]):null;
 async function fetcher(url,options={}){
  const u=new URL(url),method=options.method||'GET';
  calls.push({method,host:u.hostname,path:u.pathname,...(u.pathname==='/v2/bot/richmenu'&&method==='POST'?{body:JSON.parse(options.body)}:{}),...(Buffer.isBuffer(options.body)?{imageBytes:options.body.length}:{})});
  if(mode==='offline')throw Error('合成斷網');if(mode==='invalid')return new Response('',{status:401});
  if(u.pathname==='/v2/bot/info')return Response.json({userId:'U'+'a'.repeat(32)});
  if(u.pathname==='/v2/bot/richmenu/list')return Response.json({richmenus:menus});
  if(u.pathname==='/v2/bot/richmenu'&&method==='POST'){
   const row={...JSON.parse(options.body),richMenuId:'richmenu-comparison-'+(++sequence)};menus.push(row);
   if(mode==='lost-create'){mode='ok';throw Error('建立結果回應遺失');}return Response.json({richMenuId:row.richMenuId});
  }
  const content=u.pathname.match(/^\/v2\/bot\/richmenu\/(richmenu-[\w-]+)\/content$/);
  if(content){if(method==='POST'){if(mode==='image-failure')return new Response('',{status:500});images.set(content[1],Buffer.from(options.body));return Response.json({});}return images.has(content[1])?new Response(images.get(content[1])):new Response('',{status:404});}
  if(u.pathname==='/v2/bot/user/all/richmenu')return current?Response.json({richMenuId:current}):new Response('',{status:404});
  const set=u.pathname.match(/^\/v2\/bot\/user\/all\/richmenu\/(richmenu-[\w-]+)$/);
  if(set&&method==='POST'){if(mode==='default-failure')return new Response('',{status:503});current=set[1];return Response.json({});}
  throw Error('非預期 mock route');
 }
 return {calls,menus,images,fetcher,customBefore,set mode(v){mode=v;},get defaultId(){return current;}};
}
const scenarios=[
 {name:'首次有效憑證',mode:'ok'},
 {name:'已有本程式選單重跑',mode:'ok',repeat:true},
 {name:'服務重開，保存擁有權',mode:'ok',restart:true},
 {name:'使用者另有自建選單',mode:'ok',custom:true},
 {name:'憑證錯誤後修正重試',mode:'invalid',retry:true},
 {name:'斷網後恢復重試',mode:'offline',retry:true},
 {name:'建立已成功但回應遺失',mode:'lost-create',retry:true},
 {name:'附圖失敗後重試',mode:'image-failure',retry:true},
 {name:'設預設失敗後重試',mode:'default-failure',retry:true}
];
const root=await mkdtemp(path.join(tmpdir(),'photo-menu-compare-'));
async function execute(factory,scenario,index,side){
 const folder=path.join(root,`${index}-${side}`),destination=path.join(folder,'receipts');await mkdir(destination,{recursive:true});
 const m=fixture(scenario.mode,scenario.custom),options={appData:path.join(folder,'data'),destination,channelSecret:'synthetic-only-secret',accessToken:'synthetic-only-token',allowNetwork:false,fetcher:m.fetcher,publicBaseUrl:'https://synthetic.invalid',loadRichMenuImage:async()=>image};
 let service=factory(options);const phases=[];
 async function inspect(name){
  if(service.ensureRichMenu)await service.ensureRichMenu();
  const listening=servicePort;assert.equal((await fetch(`http://127.0.0.1:${listening}/`)).status,404);
  phases.push({name,state:service.status().richMenu||{state:'not_implemented',reason:'前版只有本機 richMenu 資料，沒有建立 API'},apiCalls:m.calls.length,listenerAlive:true});
 }
 let servicePort;
 try{
  servicePort=(await service.start({quickTunnel:false})).port;await inspect('首次啟動');
  if(scenario.repeat)await inspect('再次重建');
  if(scenario.retry){m.mode='ok';await inspect('修正後重建');}
  if(scenario.restart){await service.close();service=factory(options);servicePort=(await service.start({quickTunnel:false})).port;await inspect('重啟後');}
  if(scenario.custom)assert.deepEqual(m.menus[0],m.customBefore);
  assert.equal(m.calls.some(c=>c.method==='DELETE'),false);
  return {phases,apiCalls:m.calls,created:m.calls.filter(c=>c.method==='POST'&&c.path==='/v2/bot/richmenu').length,defaultSet:!!m.defaultId,uploadedImages:m.images.size,customUnchanged:scenario.custom?true:null};
 }finally{await service.close();}
}
const comparisons=[];
for(const [i,scenario] of scenarios.entries()){
 const old=await execute(oldFactory,scenario,i,'old'),updated=await execute(createPhotoService,scenario,i,'new');
 assert.equal(old.created,0);assert.equal(updated.created,1);assert.equal(updated.defaultSet,true);
 assert.equal(updated.phases.at(-1).state.state,'ready');
 comparisons.push({scenario:scenario.name,input:{initialMode:scenario.mode,hasCustomMenu:!!scenario.custom,repeat:!!scenario.repeat,restart:!!scenario.restart,retry:!!scenario.retry},old,new:updated,same:false,reason:'前版服務實際執行後無選單API呼叫；本版依相同合成輸入建立／附圖／設預設，重跑沿用並可復原。'});
}
await mkdir(path.dirname(path.resolve(evidence)),{recursive:true});
await writeFile(evidence,JSON.stringify({scope:'僅前版本機服務與本版服務＋注入mock LINE API，未連真實LINE',baseline:path.basename(path.resolve(baseline)),comparisonCount:comparisons.length,comparisons},null,2)+'\n');
console.log(`新舊服務 ${comparisons.length} 組對照通過；輸出 ${evidence}`);
