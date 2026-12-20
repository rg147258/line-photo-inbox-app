import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,createHmac} from 'node:crypto';
import {once} from 'node:events';
import {writeFileSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createCanvas} from '@napi-rs/canvas';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createReleaseUpdates} from '../photo-inbox/desktop/release-updates.mjs';
import {createReleaseChecker} from '../photo-inbox/installer/release-check.mjs';
import {RELEASE_PUBLIC_KEY} from '../photo-inbox/installer/client.mjs';
import {cleanReleaseDownload} from '../photo-inbox/installer/release-download.mjs';
import {cdn,currentVersion,fakeReleaseSite,nextVersion,setupBytes} from './fixtures/release-download-harness.mjs';

const destinationId='U'+'a'.repeat(32),userId='U'+'b'.repeat(32);
const syntheticSecret='issue18-download-webhook-test';
const original=createCanvas(8,8).toBuffer('image/png');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'release-download-test-'));
 const destination=path.join(root,'receipts');
 await mkdir(destination);
 const f=await fakeReleaseSite(root);
 t.after(()=>f.close());
 const health=path.join(root,'old-version.json');
 await writeFile(health,currentVersion);
 const service=createPhotoService({appData:path.join(root,'app'),destination,accountId:destinationId,
  channelSecret:syntheticSecret,line:{download:async()=>new Response(original),profile:async()=>({displayName:'合成收件'}),reply:async()=>{}}});
 t.after(()=>service.close());
 service.core.setUser(userId,{state:'approved'});
 const {port}=await service.start();
 async function receipts(ids){
  const events=ids.map(id=>({type:'message',webhookEventId:id,timestamp:Date.now(),source:{type:'user',userId},message:{id,type:'image',contentProvider:{type:'line'}}}));
  const body=JSON.stringify({destination:destinationId,events});
  const response=await fetch(`http://127.0.0.1:${port}/webhook`,{method:'POST',body,headers:{
   'content-type':'application/json','x-line-signature':createHmac('sha256',syntheticSecret).update(body).digest('base64'),
  }});
  assert.equal(response.status,200);
  await service.core.drain();
  for(const id of ids){
   const rows=service.core.records().filter(row=>row.id===id);
   assert.equal(rows.length,1);
   assert.equal(rows[0].status,'saved');
   assert.equal(sha256(await readFile(rows[0].original_path)),sha256(original));
  }
 }
 return {...f,f,root,directory:path.join(root,'release-download'),receipts,
  async clean(){await assert.rejects(stat(path.join(root,'release-download')),{code:'ENOENT'});},
  async oldReceives(){
   assert.equal(await readFile(health,'utf8'),currentVersion);
   await receipts(['原版更新後收件']);
  }};
}

const corrupt=Buffer.from(setupBytes);
corrupt[0]^=1;
const firstChunk=2;
const successPhases=['preparing','downloading','verifying','installing'];

for(const scenario of [
 {name:'改 1 byte',reason:/SHA-256 不符/,respond:(_req,res)=>res.end(corrupt),count:1},
 {name:'大小標頭不符',reason:/大小不符/,respond:(_req,res)=>res.end(setupBytes.subarray(1)),count:1},
 {name:'大小超過宣告立即停止',reason:/大小超過宣告/,respond:(_req,res)=>{res.write(Buffer.concat([setupBytes,Buffer.from('x')]));},count:1},
 {name:'串流比宣告短',reason:/大小不符/,respond:(_req,res)=>{res.write(setupBytes.subarray(1));res.end();},count:1},
 {name:'發行簽章錯',reason:/簽章核對失敗/,signed:f=>{
  const manifest=JSON.parse(f.manifest());manifest.signature='A'+manifest.signature.slice(1);
  if(manifest.signature===JSON.parse(f.manifest()).signature)manifest.signature='B'+manifest.signature.slice(1);
  return JSON.stringify(manifest);
 },count:0},
 {name:'舊簽章配新檔',reason:/簽章核對失敗/,signed:f=>{
  const manifest=JSON.parse(f.manifest());manifest.signature=JSON.parse(f.manifest({version:'0.5.8'})).signature;
  return JSON.stringify(manifest);
 },count:0},
 {name:'有效簽章但版本較舊',reason:/版本較舊/,signed:f=>f.manifest({version:'0.5.8'}),count:0},
 {name:'轉到其他網站',reason:/不允許的網站/,respond:(_req,res)=>res.writeHead(302,{location:'https://outside.invalid/setup'}).end(),count:1},
 {name:'合法 CDN 再轉到其他網站',reason:/不允許的網站/,respond:(req,res)=>res.writeHead(302,{location:req.url==='/setup'?cdn:'https://outside.invalid/setup'}).end(),count:2},
 {name:'下載到一半斷線',reason:/下載連線中斷/,respond:(_req,res)=>{res.write(setupBytes.subarray(0,firstChunk));},disconnect:true,count:1},
 {name:'下載逾時',reason:/下載更新逾時/,respond:(_req,res)=>res.write(setupBytes.subarray(0,firstChunk)),options:{idleMs:240},count:1},
 {name:'一直有資料但超過總時限',reason:/下載更新逾時/,respond:(_req,res)=>{res.write(setupBytes.subarray(0,firstChunk));},options:{timeoutMs:240},count:1},
 {name:'磁碟空間不足',reason:/磁碟空間不足/,options:{freeSpace:async()=>0n},count:0},
 {name:'執行前暫存檔被換',reason:/SHA-256 不符/,tamper:true,count:1},
 {name:'簽章有效但傳入標籤與版號不同',reason:/來源無法核對/,tag:'v0.5.11',count:0},
]){
 test(`發行下載反例｜${scenario.name}｜保留舊版、照片存檔、清空暫存`,async t=>{
  const h=await fixture(t);
  let connection;
  if(scenario.respond)h.f.respond=(req,res)=>{connection=res;scenario.respond(req,res);};
  const progress=[];
  const download=h.downloader(scenario.options);
  await assert.rejects(download.start(h.candidate(scenario.signed?.(h),scenario.tag),state=>{
   progress.push(state);
   if(scenario.disconnect&&state.downloaded===firstChunk)connection.destroy();
   if(scenario.tamper&&state.phase==='verifying')writeFileSync(path.join(h.directory,'setup.part'),corrupt);
  }),error=>scenario.reason.test(error.message)&&error.message.endsWith(`目前仍是 ${currentVersion}，收件照常`));
  assert.equal(h.paths.length,scenario.count);
  assert.deepEqual(h.handed,[]);
  assert.ok(!progress.some(state=>state.phase==='installing'));
  if(scenario.disconnect)assert.ok(progress.some(state=>state.downloaded===firstChunk));
  await h.clean();
  await h.oldReceives();
 });
}

test('慢速下載只要持續有進度，總時間超過停頓上限也會完成',async t=>{
 const h=await fixture(t);
 h.f.respond=(_req,res)=>{
  let sent=0;
  const step=setInterval(()=>{
   if(sent<setupBytes.length)res.write(setupBytes.subarray(sent,++sent));
   else{clearInterval(step);res.end();}
  },40);
 };
 const started=performance.now();
 assert.equal((await h.downloader({idleMs:400}).start(h.candidate(),()=>{})).version,nextVersion);
 assert.ok(performance.now()-started>600);
 await h.clean();
});

test('下載使用無 v 標籤、經合法 CDN、20 次連點共用一次下載，期間 5 張照片逐張驗雜湊',async t=>{
 const h=await fixture(t);
 h.f.tag=nextVersion;
 const checker=h.checker();
 assert.equal((await checker.check()).status,'available');
 const candidate=checker.candidate(nextVersion);
 assert.equal(candidate.tag,nextVersion);
 const cached=h.checker();
 assert.equal((await cached.check()).status,'available');
 assert.deepEqual(cached.candidate(nextVersion),candidate);
 let finish;
 h.f.respond=(req,res)=>{
  if(req.url==='/setup'){res.writeHead(302,{location:cdn}).end();return;}
  res.write(setupBytes.subarray(0,firstChunk));
  finish=()=>res.end(setupBytes.subarray(firstChunk));
 };
 const download=h.downloader();
 const bytesArrived=Promise.withResolvers(),phases=new Set();
 const pending=Array.from({length:20},()=>download.start(candidate,state=>{
  phases.add(state.phase);
  if(state.downloaded===firstChunk)bytesArrived.resolve();
  if(state.phase==='verifying'||state.phase==='installing')assert.equal(download.cancel(),false);
 }));
 assert.ok(pending.every(job=>job===pending[0]));
 await bytesArrived.promise;
 assert.deepEqual(h.paths,['/latest','/manifest','/setup','/cdn']);
 assert.equal((await stat(path.join(h.directory,'setup.part'))).size,firstChunk);
 assert.deepEqual(h.handed,[]);
 await h.receipts(['photo-1','photo-2','photo-3','photo-4','photo-5']);
 finish();
 const results=await Promise.all(pending);
 assert.ok(results.every(result=>result.version===nextVersion));
 assert.deepEqual(h.handed,[nextVersion]);
 assert.deepEqual([...phases],successPhases);
 await h.clean();
});

test('取消下載及關閉後台的正常清理均以實際下載的位元組驗證',async t=>{
 const h=await fixture(t);
 h.f.respond=(_req,res)=>res.write(setupBytes.subarray(0,firstChunk));
 for(const quit of [false,true]){
  const download=h.downloader(),bytesArrived=Promise.withResolvers();
  const pending=download.start(h.candidate(),state=>{if(state.downloaded===firstChunk)bytesArrived.resolve();});
  await bytesArrived.promise;
  if(quit)await download.shutdown();
  else assert.equal(download.cancel(),true);
  assert.deepEqual(await pending,{cancelled:true});
  await h.clean();
 }
 assert.deepEqual(h.handed,[]);
 await h.oldReceives();
});

test('下載子程序突然結束，下一次啟動刪掉真實殘檔，舊版仍收照片',async t=>{
 const h=await fixture(t);
 h.f.respond=(_req,res)=>res.write(setupBytes.subarray(0,firstChunk));
 const code=`
 const {createReleaseDownload}=await import(process.argv[1]);
 const {signingFixture, currentVersion,nextVersion}=await import(process.argv[2]);
 const {publicKey,manifest}=signingFixture();
 const d=createReleaseDownload({root:process.argv[3],currentVersion,publicKey,
  request:(_url,options)=>fetch(process.argv[4]+'/setup',options),
  install:()=>{throw Error('不得執行');}});
 await d.start({manifest:manifest(),tag:'v'+nextVersion},state=>{if(state.downloaded>0)process.exit(31);});
 `;
 const child=spawn(process.execPath,['--input-type=module','-e',code,
  new URL('../photo-inbox/installer/release-download.mjs',import.meta.url).href,
  new URL('./fixtures/release-download-harness.mjs',import.meta.url).href,h.root,h.origin],
  {stdio:'ignore',windowsHide:true});
 const [exitCode]=await once(child,'exit');
 assert.equal(exitCode,31);
 assert.equal((await stat(path.join(h.directory,'setup.part'))).size,firstChunk);
 await cleanReleaseDownload(h.root);
 await h.clean();
 await h.oldReceives();
});

test('清殘檔只清自己擁有的位置，遇到陌生檔不刪也不開下載',async t=>{
 const h=await fixture(t);
 await mkdir(h.directory);
 const foreign=path.join(h.directory,'existing.txt');
 await writeFile(foreign,'保留');
 await assert.rejects(h.downloader().start(h.candidate(),()=>{}),/目前仍是/);
 assert.equal(await readFile(foreign,'utf8'),'保留');
 assert.deepEqual(h.paths,[]);
 await h.oldReceives();
});

test('金鑰為 null，手動與自動查詢、嘗試下載均是 0 次網路請求',async t=>{
 const h=await fixture(t);
 assert.equal(RELEASE_PUBLIC_KEY,null);
 const checker=createReleaseChecker({root:h.root,currentVersion});
 const requests=t.mock.method(globalThis,'fetch',async()=>{throw Error('不得連線');});
 assert.equal((await checker.check()).status,'disabled');
 assert.equal((await checker.check({manual:true})).status,'disabled');
 await assert.rejects(h.downloader({publicKey:RELEASE_PUBLIC_KEY}).start(h.candidate(),()=>{}),/未啟用/);
 assert.equal(requests.mock.callCount(),0);
 requests.mock.restore();
 assert.deepEqual(h.paths,[]);
 await h.clean();
 await h.oldReceives();
});

test('關閉自動檢查時不查詢，手動仍可用，再打開會讀取已快取的正式新版',async t=>{
 const h=await fixture(t),seen=Promise.withResolvers();
 const checker=h.checker();
 const releases=createReleaseUpdates({checker,download:h.downloader(),publish:seen.resolve,now:()=>1000});
 releases.autoCheck(false);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(releases.view(),{offer:null,progress:null});
 assert.deepEqual(h.paths,[]);
 assert.equal((await releases.check()).version,nextVersion);
 assert.deepEqual(h.paths,['/latest','/manifest']);
 await releases.ignore(nextVersion);
 releases.autoCheck(false);
 assert.equal(releases.view().offer,null);
 assert.equal((await seen.promise).offer.version,nextVersion);
 const nextStart=Promise.withResolvers();
 const reopened=createReleaseUpdates({checker:h.checker(),download:h.downloader(),publish:nextStart.resolve,now:()=>1000});
 reopened.autoCheck(true);
 assert.deepEqual(await nextStart.promise,{offer:null,progress:null});
 assert.deepEqual(h.paths,['/latest','/manifest']);
});

test('未核准發行位置時，即使有測試公鑰也不使用系統 fetch、快取或安裝器',async t=>{
 const {createReleaseCheckerInternal}=await import('../photo-inbox/installer/release-check-internal.mjs');
 const {createReleaseDownload}=await import('../photo-inbox/installer/release-download.mjs');
 const {signingFixture}=await import('./fixtures/release-download-harness.mjs');
 const {publicKey,manifest}=signingFixture(),root=await mkdtemp(path.join(tmpdir(),'offline-test-'));
 const candidate={manifest:manifest(),tag:'v'+nextVersion};
 const cache=path.join(root,'release-check.json');
 const cached=JSON.stringify({...candidate,currentVersion,status:'available',checkedAt:Date.now(),nextManualAt:Date.now()+30000});
 await writeFile(cache,cached);
 let verified=0,started=0,published=0;
 const spy=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected fetch')});
 for(const request of [undefined,globalThis.fetch]){
  const check=createReleaseCheckerInternal({root,currentVersion,request,verify:()=>{verified++;return {available:true,version:nextVersion,notes:'example'};}});
  for(const manual of [true,false])assert.equal((await check.check({manual})).status,'disabled');
  assert.equal(check.candidate(nextVersion),null);assert.equal(await check.ignoreVersion(nextVersion),false);
  const d=createReleaseDownload({root,currentVersion,publicKey,request,install:()=>{started++;}});
  await assert.rejects(d.start(candidate,()=>{published++;}),/未啟用/);
  assert.equal(await readFile(cache,'utf8'),cached);
 }
 assert.deepEqual([verified,started,published,spy.mock.callCount()],[0,0,0,0]);
});

test('初始來源與版本檔名固定，傳輸前即拒絕替換主機、其他包及相對路徑',async()=>{
 const {fetchReleaseResponse,releaseAssetUrl}=await import('../photo-inbox/installer/release-check-internal.mjs');
 const ready=releaseAssetUrl('v0.5.10','release-manifest.json');
 const latest='https://api.release.invalid/repos/test/inbox/releases/latest';
 let attempted=0;const request=async()=>{attempted++;throw Error('unexpected request')};
 const check=(url,asset)=>fetchReleaseResponse(url,{request,asset,signal:new AbortController().signal},()=>{});
 for(const tag of ['../v0.5.10','v0.5.10?other','v0.5.10%2Fother','v0.5.10-D','v0.5.10\n','v00.5.10'])assert.throws(()=>releaseAssetUrl(tag,'release-manifest.json'),/RELEASE_REDIRECT/);
 for(const file of ['../setup.exe','x','LINEPhotoInbox-0.5.11-Setup.exe','LINEPhotoInbox-0.5.10-D-Setup.exe','release-manifest.json?key=1'])assert.throws(()=>releaseAssetUrl('v0.5.10',file),/RELEASE_REDIRECT/);
 for(const url of [ready+'#',ready+'?test',ready.replace('https://','http://'),ready.replace('release.invalid','release.invalid.fake.invalid'),
  ready.replace('/test/','/other/'),ready.replace('/test/','/other/../test/'),ready.replace('https://','https://name@'),
  ready.replace('/test/','/test%2F'),latest,cdn,'file:///not-allowed','http://127.0.0.1/install'])await assert.rejects(check(url,true),/RELEASE_REDIRECT/);
 for(const url of [latest+'?query',latest+'#x',latest.replace('/test/','/other/'),ready,cdn])await assert.rejects(check(url,false),/RELEASE_REDIRECT/);
 assert.equal(attempted,0);
});
test('允許的假 CDN 仍禁止越界路徑及偽裝主機，拒絕後不重送',async()=>{
 const {fetchReleaseResponse,releaseAssetUrl}=await import('../photo-inbox/installer/release-check-internal.mjs');
 const initial=releaseAssetUrl('0.5.10','LINEPhotoInbox-0.5.10-Setup.exe');
 for(const location of [cdn.replace('assets.release.invalid','assets.release.invalid.fake.invalid'),cdn.replace('/test/','/../test/'),
  cdn.replace('/test/','/test%2fsub/'),cdn.replace('/test/','/%2e%2e/'),cdn+'#secret',cdn.replace('asset/','asset-other/')]){
  const seen=[];
  const request=async url=>{seen.push(url);return new Response(null,{status:302,headers:{location}});};
  await assert.rejects(fetchReleaseResponse(initial,{request,asset:true,signal:new AbortController().signal},()=>{}),/RELEASE_REDIRECT/);
  assert.deepEqual(seen,[initial]);
 }
});
