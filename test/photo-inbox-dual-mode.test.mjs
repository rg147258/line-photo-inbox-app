import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {createHmac} from 'node:crypto';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {createCanvas} from '@napi-rs/canvas';
import {createLoginSession,loginStartup,receiptGuard} from '../photo-inbox/desktop/login-host.mjs';
import {protectServiceLine} from '../photo-inbox/desktop/channel-guard.mjs';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';

const userId='U'+'a'.repeat(32);
const old='https://old.invalid/hook',url='https://alpha.trycloudflare.com/webhook';
const fake={secret:'unit-only',token:'synthetic'};
// Test only: create fixtures beneath the physical temp directory. Windows may supply an 8.3 name.
const scratch=fs.realpathSync.native(os.tmpdir());
function fixture(t){
 const root=fs.mkdtempSync(path.join(scratch,'dual-'));
 const folder=path.join(root,'Data','inbox'),destination=path.join(root,'Photos');
 for(const name of [folder,destination])fs.mkdirSync(name,{recursive:true});
 const api={endpoint:old,account:userId,consent:false,writes:0};
 const line={botInfo:async()=>({userId:api.account}),readWebhook:async()=>{
  if(!api.endpoint)throw Object.assign(Error('missing'),{status:404});
  return {endpoint:api.endpoint,active:true};
 },updateWebhook:async u=>{api.writes++;api.endpoint=u;}};
 const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>b.reverse().toString()};
 const opts={root,folder,destination,storage,confirm:async()=>api.consent,adapter:()=>line,restoreEndpoint:(_,u)=>line.updateWebhook(u),
  makeService:o=>({start:async()=>o.line.updateWebhook(url),stop:async()=>{},tunnel:{settled:async()=>{}}})};
 t.after(async()=>{await opts.cleanup?.();fs.rmSync(root,{recursive:true,force:true});});
 return {opts,api,line,session:()=>createLoginSession(opts)};
}

test('#49 登入自啟只指向自己，需讀回相符',()=>{
 let current;
 const exe='D:\\Example\\Runtime\\Inbox.exe';
 const app={getLoginItemSettings:k=>{assert.equal(k.path,exe);return current??{};},setLoginItemSettings:k=>{current=k;}};
 const s=loginStartup(app,exe);
 assert.equal(s.status().enabled,false);assert.equal(s.set(true).enabled,true);
 assert.deepEqual(current.args,['--auto-start']);assert.equal(current.name,'LINEPhotoInbox.Login');
 assert.equal(s.set(false).enabled,false);assert.throws(()=>s.set(1));
 current={openAtLogin:true,executableWillLaunchAtLogin:false};assert.equal(s.status().enabled,false);assert(s.status().error);
 app.setLoginItemSettings=()=>{};assert.throws(()=>s.set(true),/STARTUP_FAILED/);
});
test('#49 隔開設定、安裝路徑與相片',t=>{
 const {opts:{root,destination}}=fixture(t),guard=receiptGuard(root);
 for(const target of [root,path.dirname(root),path.join(root,'Data'),path.join(root,'Runtime','a'),path.join(root,'Photos','..','Profile'),'relative'])assert.throws(()=>guard(target));
 guard(destination);guard(path.join(destination,'group','p.png'));
 if(path.resolve(os.tmpdir()).toLowerCase()!==scratch.toLowerCase()){
  const alias=path.join(os.tmpdir(),path.basename(root));
  assert.throws(()=>receiptGuard(alias)(path.join(alias,'Photos')),/LINK/);
 }
});
test('#49 取消、備份、再次啟動及還原',async t=>{
 const {session,api,opts}=fixture(t);
 const first=session();await first.start();assert.equal(first.running(),false);
 assert.equal((await first.credentials.save(fake)).cancelled,true);
 assert.equal(fs.existsSync(path.join(opts.folder,'account.bin')),false);
 api.consent=true;await first.credentials.save(fake);
 assert.equal(api.writes,0);assert.equal(fs.readFileSync(path.join(opts.folder,'account.bin')).includes(old),false);
 const next=session();await next.start();assert.equal(api.endpoint,url);assert(next.running());
 api.consent=false;assert((await next.restore()).cancelled);assert(next.running());
 api.consent=true;await next.restore();assert.equal(api.endpoint,old);assert(!next.running());
 const again=session();await again.start();assert.equal(api.writes,2);assert(again.credentials.status().paused);
});
test('#49 不覆寫其他人新設的網址或使用不同帳號',async t=>{
 const {session,api}=fixture(t);api.consent=true;await session().credentials.save(fake);
 const s=session();await s.start();api.endpoint='https://other.invalid/test';
 await assert.rejects(s.restore(),/WEBHOOK_OCCUPIED/);assert.equal(api.writes,1);
 api.account='U'+'b'.repeat(32);await assert.rejects(s.restore(),/ACCOUNT/);assert.equal(api.writes,1);
});
test('#49 服務版只可首次設定空白網址或更新自己管理的網址',async t=>{
 const {line,api,opts}=fixture(t),s=protectServiceLine(line,opts.root);
 await assert.rejects(s.updateWebhook(url),/WEBHOOK_OCCUPIED/);
 api.endpoint='';await assert.rejects(s.updateWebhook(old),/WEBHOOK_INVALID/);
 await s.updateWebhook(url);
 await protectServiceLine(line,opts.root).updateWebhook(url.replace('alpha','beta'));
 assert.equal(api.writes,2);
});
for(const login of [true,false])test('#49 '+(login?'登入':'開機')+' 共用後台核准、群組同意、私訊原圖與浮水印',async t=>{
 const {opts,line}=fixture(t);
 const sample=await createCanvas(640,480).encode('png');
 line.download=async()=>new Response(sample);
 const assertReceipt=login?receiptGuard(opts.root):undefined;
 const service=login?createLoginSession({...opts,makeService:o=>createPhotoService({...o,line})}).service:
  createPhotoService({appData:opts.folder,destination:opts.destination,line});
 const c=service.core,ui=createController({service,folder:opts.folder,remote:!login,assertReceipt});
 opts.cleanup=async()=>{await ui.shutdown();await service.close();};
 const dm={type:'user',userId:'member'},group={...dm,type:'group',groupId:'team'};
 const photo=(id,source)=>({type:'message',source,webhookEventId:id,timestamp:Date.now(),message:{id,type:'image'}});
 c.ingest([{type:'join',source:group,webhookEventId:'join'},photo('wait',dm),photo('waitG',group)]);await c.drain();
 const state=await ui.invoke('state');assert.equal(state.users[0].state,'pending');assert(!state.groups[0].enabled);
 assert(!c.record('waitG')?.original_path);assert(!c.record('wait')?.original_path);
 await ui.invoke('user.save',{id:'member',name:'工班',state:'approved'});
 await ui.invoke('group.save',{id:'team',name:'示範',enabled:true});
 c.ingest([{type:'postback',source:dm,webhookEventId:'start',postback:{data:'photo:start'}},photo('direct',dm),photo('shared',group)]);await c.drain();
 for(const id of ['direct','shared']){
  const r=c.record(id);assert.equal(r.status,'saved',r.error);assert.deepEqual(fs.readFileSync(r.original_path),sample);
 }
 const copy=fs.readFileSync(c.record('direct').watermark_path);assert.equal(copy.readUInt16BE(),0xffd8);
 assert.equal(c.record('shared').watermark_path,null);
 const page=await ui.invoke('receipts.list',{});assert(page.rows.some(r=>r.scope==='user'));assert(page.rows.some(r=>r.scope==='group'));
});

test('#49 登入版預設照片資料夾可匯入，程式與設定仍不可當作來源',async t=>{
 const {opts}=fixture(t);
 // Imports must not come from AppData, including the user's default TEMP folder.
 const source=fs.mkdtempSync(path.join(fs.realpathSync.native(process.cwd()),'dual-src-'));
 const session=createLoginSession({...opts,makeService:createPhotoService});
 const ui=createController({service:session.service,folder:opts.folder,assertReceipt:session.assertReceipt,protectedRoots:session.protectedRoots});
 opts.cleanup=async()=>{await ui.shutdown();await session.service.close();fs.rmSync(source,{recursive:true,force:true});};
 fs.writeFileSync(path.join(source,'single.png'),await createCanvas(240,240).encode('png'));
 async function waitFor(read,done){
  for(let i=0;i<200;i++){const value=await read();if(done(value))return value;await new Promise(r=>setTimeout(r,30));}
  throw Error('IMPORT_TIMEOUT');
 }
 async function scan(dir){
  const key=await ui.invoke('import.scan',{source:dir,group:'示範',album:'試匯入',recursive:false});
  return (await waitFor(()=>ui.invoke('import.preview',key),r=>!r.pending)).value;
 }
 for(const dir of ['Data','Profile','Runtime']){
  const target=path.join(opts.root,dir);fs.mkdirSync(target,{recursive:true});
  await assert.rejects(scan(target),/資料夾|來源/);
 }
 const {id}=await scan(source);
 await ui.invoke('import.start',{id});
 const result=await waitFor(()=>ui.invoke('import.status',{id}),r=>r.state!=='running');
 assert.equal(result.added,1);
 assert.deepEqual(fs.readFileSync(path.join(opts.destination,'示範','相簿_試匯入','single.png')),fs.readFileSync(path.join(source,'single.png')));
});

test('#49 登入版從加密設定啟動，僅本機驗證簽名與收件，無外部連線',async t=>{
 const {opts,api,line,session}=fixture(t);
 api.consent=true;api.endpoint='';
 await session().credentials.save(fake);
 let local,closed=false;
 const image=await createCanvas(320,240).encode('png');
 line.download=async()=>new Response(image);
 const app=createLoginSession({...opts,makeService:options=>createPhotoService({...options,
  tunnelFetcher:async()=>new Response('',{status:404}),
  spawn:(_,args)=>{
   local=args[args.indexOf('--url')+1];
   const child=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{closed=true;};
   setImmediate(()=>child.stderr.emit('data','https://alpha.trycloudflare.com'));
   return child;
  }})});
 opts.cleanup=async()=>{await app.stop();app.service.core.close();};
 await app.start();assert(app.running());assert.match(local,/^http:\/\/127\.0\.0\.1:\d+$/);
 app.service.core.setUser('worker',{name:'測試'});
 const body=JSON.stringify({destination:userId,events:[{type:'message',webhookEventId:'test-id',timestamp:Date.now(),
  source:{type:'user',userId:'worker'},message:{type:'image',id:'100'}}]});
 const post=signature=>fetch(local+'/webhook',{method:'POST',redirect:'error',headers:{'x-line-signature':signature,'Content-Type':'application/json'},body});
 assert.equal((await post('bad')).status,401);assert(!app.service.core.record('test-id'));
 assert.equal((await post(createHmac('sha256',fake.secret).update(body).digest('base64'))).status,200);
 await app.service.core.drain();await app.service.tunnel.settled();
 assert.equal(api.endpoint,url);assert.equal(api.writes,1);
 assert.deepEqual(fs.readFileSync(app.service.core.record('test-id').original_path),image);
 await app.stop();assert(closed);
});
