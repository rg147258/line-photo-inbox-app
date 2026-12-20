import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localPort} from '../photo-inbox/tunnel.mjs';
import {createPhotoInbox} from '../photo-inbox/core.mjs';
test('#51 只採本程式的通道，其他通道及不明一律拒絕',()=>{
 const lines='TCP 127.0.0.1:20241 0.0.0.0:0 LISTENING 40\r\nTCP 127.0.0.1:20242 0.0.0.0:0 LISTENING 41';
 assert.equal(localPort(lines,41),20242);assert.equal(localPort(lines,42),null);assert.equal(localPort(lines.replace(' 40',' 41'),41),null);
});
test('#51 跟隨、手動優先、失敗保留、切回與重開',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'name-'));
 let label='第一名';
 const open=()=>createPhotoInbox({appData:path.join(root,'data'),destination:path.join(root,'photos'),line:{profile:async()=>{if(!label)throw Error();return {displayName:label};}}});
 const c=open(),id='demo';
 c.ingest([{type:'postback',source:{type:'user',userId:id},postback:{data:'help'},webhookEventId:'1'}]);
 await c.refreshName(id);
 assert.equal(c.getUser(id).state,'pending');assert.equal(c.getUser(id).name,label);
 label='新版';await c.refreshName(id);assert.equal(c.getUser(id).name,label);
 label='';await c.refreshName(id);assert.equal(c.getUser(id).name,'新版');
 c.setUser(id,{name:'工班',nameMode:'custom'});label='其他';await c.refreshName(id);assert.equal(c.getUser(id).name,'工班');
 c.close();const d=open();assert.equal(d.nameMode(id),'custom');
 d.setUser(id,{nameMode:'line'});await d.refreshName(id);assert.equal(d.getUser(id).name,label);d.close();
});
test('#51 連接埠被其他程序接手、無法認主時不更新 LINE',async()=>{
 const {createTunnelController}=await import('../photo-inbox/tunnel.mjs');
 const {EventEmitter}=await import('node:events');
 for(const ports of [[null],[20242,20241],[20242,20242]]){
  const expected=ports.length===1?0:1,ok=ports[0]===ports[1];
  const child=new EventEmitter();child.kill=()=>{};child.pid=9921;
  let requests=0,writes=0;
  const endpoint='https://owned.trycloudflare.com/webhook';
  const t=createTunnelController({spawn:()=>child,resolvePort:async c=>c===child?ports.shift():null,
   metricsFetcher:async url=>{requests++;assert.equal(url,'http://127.0.0.1:20242/quicktunnel');return new Response(endpoint);},
   line:{updateWebhook:async url=>{assert.equal(url,endpoint);writes++;},readWebhook:async()=>({endpoint,active:true})}});
  t.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
  await t.settled();t.stop();assert.equal(requests,expected);assert.equal(writes,ok?1:0);
 }
});
