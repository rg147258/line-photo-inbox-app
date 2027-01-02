import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {createReleaseUpdates} from '../photo-inbox/desktop/release-updates.mjs';
import {verifyReleaseManifest,verifySignedUpdate} from '../photo-inbox/installer/client.mjs';
import {createReleaseCheckerInternal} from '../photo-inbox/installer/release-check-internal.mjs';
import {cleanInterruptedLogin,createReleaseDownload} from '../photo-inbox/installer/release-download.mjs';
import {copyReleaseTools} from './fixtures/release-tools.mjs';

const version='1.10.0',currentVersion='1.0.0',tag='v'+version;
const filename=`LINEPhotoInbox-${version}-Login.zip`,manifestName='login-release-manifest.json';
const latest='https://api.github.com/repos/rg147258/line-photo-inbox-app/releases/latest';
const assets=`https://github.com/rg147258/line-photo-inbox-app/releases/download/${tag}/`;
const cdn='https://release-assets.githubusercontent.com/github-production-release-asset/123/zip?sig=TEST_TOKEN';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(){
 const root=await realpath(await mkdtemp(path.join(tmpdir(),'login-release-')));
 await mkdir(path.join(root,'Data'));
 const bytes=Buffer.from('synthetic signed login package');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const fields={kind:'login',version,filename,size:bytes.length,sha256:digest(bytes),notes:'修正收件。',expandedBytes:456,entries:3};
 const signed=value=>JSON.stringify({...value,signature:sign(null,Buffer.from(JSON.stringify(value)),privateKey).toString('base64')});
 const manifest=signed(fields);
 const release={draft:false,prerelease:false,tag_name:tag,assets:[{name:manifestName},{name:filename}]};
 const candidate={manifest,tag};
 const calls=[];
 const request=async url=>{
  calls.push(url);
  if(url===latest)return Response.json(release);
  if(url===assets+manifestName)return new Response(manifest);
  if(url===assets+filename)return Response.redirect(cdn);
  if(url===cdn)return new Response(bytes);
  assert.fail('Unexpected synthetic request');
 };
 const verify=value=>verifyReleaseManifest(value,currentVersion,publicKey,'login');
 const checker=(overrides={})=>createReleaseCheckerInternal({root,currentVersion,verify,request,kind:'login',...overrides});
 const downloader=(overrides={})=>createReleaseDownload({root,currentVersion,publicKey,request,kind:'login',freeSpace:async()=>5n*1024n**3n,...overrides});
 return {root,bytes,publicKey,fields,manifest,signed,release,candidate,calls,request,verify,checker,downloader};
}

test('登入版使用固定 GitHub 來源，帶查詢字串的附件轉址可下載，畫面與快取不留網址',async()=>{
 const h=await fixture();
 const views=[];
 const controller=createReleaseUpdates({checker:h.checker(),publish:state=>views.push(structuredClone(state)),
  download:h.downloader({install:async(file,update,manifest)=>{
   assert.equal((await verifySignedUpdate(file,manifest,currentVersion,h.publicKey,'login')).sha256,update.sha256);
   return {handedOff:true,version:update.version};
  }})});
 assert.equal((await controller.check()).status,'available');
 assert.deepEqual(controller.view().offer,{status:'available',message:'有新版',version,notes:h.fields.notes});
 await controller.ignore(version);
 assert.equal((await controller.check()).status,'available');
 assert.equal((await controller.start(version)).handedOff,true);
 assert.ok(views.some(view=>view.progress?.phase==='downloading'));
 assert.equal(views.at(-1).progress.phase,'installing');
 assert.deepEqual(h.calls,[latest,assets+manifestName,assets+filename,cdn]);
 assert.doesNotMatch(JSON.stringify(views)+await readFile(path.join(h.root,'release-check.json'),'utf8'),/https:|TEST_TOKEN/);
});

test('登入版拒絕無效簽章、重配舊簽章、重複欄位、欄位多或少、錯種類及較舊或同版',async()=>{
 const h=await fixture();
 const altered=JSON.parse(h.manifest);
 const signature=altered.signature;
 altered.signature='A'.repeat(86)+'==';
 assert.throws(()=>h.verify(JSON.stringify(altered)),/簽章/);
 altered.signature=signature;
 assert.throws(()=>h.verify(JSON.stringify({...altered,sha256:'1'.repeat(64)})),/簽章/);
 for(const candidate of [h.manifest.replace('{','{"k\\u0069nd":"login",'),JSON.stringify({...altered,extra:1}),
  JSON.stringify({...altered,kind:undefined}), h.signed({...h.fields,kind:'service'}),
  h.signed({version,filename:`LINEPhotoInbox-${version}-Setup.exe`,size:h.bytes.length,sha256:h.fields.sha256,notes:'服務版'})]){
  assert.throws(()=>h.verify(candidate),/資訊檔|檔名/);
 }
 assert.throws(()=>verifyReleaseManifest(h.manifest,currentVersion,h.publicKey),/格式/);
 for(const old of [currentVersion,'0.9.9'])assert.equal(h.verify(h.signed({...h.fields,version:old,filename:`LINEPhotoInbox-${old}-Login.zip`})).available,false);
});

test('登入版不提示草稿、測試版、標籤不符或附件不全，未啟用時零網路呼叫',async()=>{
 const h=await fixture();
 for(const metadata of [{draft:true},{prerelease:true},{tag_name:'v1.11.0'},{assets:[{name:manifestName}]}]){
  const request=url=>url===latest?Response.json({...h.release,...metadata}):h.request(url);
  assert.notEqual((await h.checker({request}).check()).status,'available');
 }
 // 正式公鑰填入後，仍用公鑰為空的副本驗證未啟用的行為。
 const project=path.join(h.root,'project');
 await copyReleaseTools(project,{extra:['photo-inbox/installer/release-check.mjs']});
 const {createReleaseChecker}=await import(pathToFileURL(path.join(project,'photo-inbox','installer','release-check.mjs')).href);
 const original=globalThis.fetch;
 let calls=0;
 globalThis.fetch=()=>{calls++;throw Error();};
 try{
  for(const login of [false,true])assert.equal((await createReleaseChecker({root:h.root,currentVersion,login}).check({manual:true})).status,'disabled');
 }finally{globalThis.fetch=original;}
 assert.equal(calls,0);
});

test('登入版下載拒絕跳站、HTTP、大小不符、單位元變更、連線中斷與空間不足，並清掉自己的暫存',async()=>{
 const h=await fixture();
 const bad=Buffer.from(h.bytes);bad[0]^=1;
 const tests=[
  [()=>Response.redirect(cdn.replace('release-assets.githubusercontent.com','other.invalid')),/不允許/],
  [()=>Response.redirect(cdn.replace('https:','http:')),/不允許/],
  [()=>new Response(h.bytes,{headers:{'content-length':String(h.bytes.length+1)}}),/大小/],
  [()=>new Response(bad),/SHA-256/],
  [()=>{throw Error(cdn);},/連線中斷/],
 ];
 for(const [response,reason] of tests){
  const d=h.downloader({request:response,install:()=>assert.fail('should not run')});
  await assert.rejects(d.start(h.candidate,()=>{}),reason);
  assert.deepEqual(await readdir(h.root),['Data']);
 }
 const d=h.downloader({requiredSpace:async()=>99n,freeSpace:async()=>98n,request:()=>assert.fail('must check space first')});
 await assert.rejects(d.start(h.candidate,()=>{}),/解壓與設定備份/);
 assert.deepEqual(await readdir(h.root),['Data']);
});

test('登入版跨程序暫存名稱只能佔用一次，同程序連按會拒絕，取消讓原本的收件繼續',async()=>{
 const h=await fixture();
 let waiting;
 const started=new Promise(resolve=>{waiting=resolve;});
 const d=h.downloader({request:(_url,{signal})=>new Promise((_,reject)=>{
  signal.addEventListener('abort',()=>reject(Error()),{once:true});waiting();
 })});
 const download=d.start(h.candidate,()=>{});
 await started;
 await assert.rejects(d.start(h.candidate,()=>{}),/已在進行/);
 await assert.rejects(h.downloader().start(h.candidate,()=>{}),/已有登入版更新/);
 assert.equal(d.cancel(),true);
 assert.deepEqual(await download,{cancelled:true});
 assert.deepEqual(await readdir(h.root),['Data']);
});

test('登入版交接前再驗證檔案與執行檔，設定未完成時擋下',async()=>{
 const {createLoginReleaseInstall}=await import('../photo-inbox/installer/login-release-install.mjs');
 const h=await fixture();
 const make=overrides=>createLoginReleaseInstall({root:h.root,currentVersion,publicKey:h.publicKey,
  connect:()=>assert.fail('不得執行'),...overrides});
 const set=path.join(h.root,'Data','startup-request');
 await writeFile(set,'1');
 await assert.rejects(make().requiredSpace(h.fields),/有設定未完成/);
 const armed=await fixture();
 const runtime=path.join(armed.root,'Runtime'),meta=path.join(runtime,'resources','app');
 await mkdir(meta,{recursive:true});
 const binary=Buffer.from('trusted synthetic runner'),runner=path.join(runtime,'LoginUpdate.exe');
 await writeFile(runner,binary);
 await writeFile(path.join(meta,'package.json'),JSON.stringify({photoInboxLogin:true,version:currentVersion,loginUpdateSha256:digest(binary)}));
 const login=createLoginReleaseInstall({root:armed.root,currentVersion,publicKey:armed.publicKey,
  connect:()=>assert.fail('不得執行')});
 const replaced=armed.downloader({install:async(file,update,manifest)=>{
  await writeFile(file,Buffer.from(armed.bytes.map(byte=>byte^1)));
  return login.install(file,update,manifest);
 }});
 await assert.rejects(replaced.start(armed.candidate,()=>{}),/SHA-256/);
 const stageSwap=createLoginReleaseInstall({root:armed.root,currentVersion,publicKey:armed.publicKey,
  connect:()=>assert.fail('遭替換的執行檔不得執行'),
  verifyPackage:async(...args)=>{
   const checked=await verifySignedUpdate(...args);
   await writeFile(path.join(armed.root,'login-online-update','LoginUpdate.exe'),'replaced after copying');
   return checked;
  }});
 await assert.rejects(armed.downloader(stageSwap).start(armed.candidate,()=>{}),/執行前的雜湊不符/);
 await writeFile(runner,'swapped');
 await assert.rejects(armed.downloader(login).start(armed.candidate,()=>{}),/更新程式缺少或雜湊不符/);
 assert.ok(!(await readdir(armed.root)).includes('login-online-update'));
});

test('登入版下載途中斷電，重開後台會清掉暫存並能再更新；已交接或含陌生檔案時不動',async()=>{
 const h=await fixture();
 const work=path.join(h.root,'login-online-update');
 const leave=async(...names)=>{await mkdir(work,{recursive:true});for(const name of names)await writeFile(path.join(work,name),'x');};
 await cleanInterruptedLogin(h.root);
 await leave('setup.part');
 const install=async()=>({handedOff:true,version});
 await assert.rejects(h.downloader({install}).start(h.candidate,()=>{}),/暫存/);
 await cleanInterruptedLogin(h.root);
 assert.equal((await h.downloader({install}).start(h.candidate,()=>{})).handedOff,true);
 await leave('LoginUpdate.exe','launcher.part');
 await cleanInterruptedLogin(h.root);
 await assert.rejects(readdir(work),{code:'ENOENT'});
 await leave('handoff.state','LoginUpdate.exe',filename);
 await cleanInterruptedLogin(h.root);
 assert.equal((await readdir(work)).length,3);
 const other=await fixture();
 const otherWork=path.join(other.root,'login-online-update');
 await mkdir(otherWork);
 for(const name of ['setup.part','private.txt'])await writeFile(path.join(otherWork,name),'x');
 await assert.rejects(cleanInterruptedLogin(other.root),/RELEASE_STORAGE/);
 assert.equal((await readdir(otherWork)).length,2);
});
