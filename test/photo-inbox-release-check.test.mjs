import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rename,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {verifyReleaseManifest} from '../photo-inbox/installer/client.mjs';
import {createReleaseChecker} from '../photo-inbox/installer/release-check.mjs';
import {createReleaseCheckerInternal} from '../photo-inbox/installer/release-check-internal.mjs';

const LATEST='https://api.release.invalid/repos/test/inbox/releases/latest';
const DOWNLOAD='https://release.invalid/test/inbox/releases/download/';
const CDN='https://assets.release.invalid/github-production-release-asset/123/fake';
const DAY=86400000;
const START=Date.UTC(2026,11,13);
const CURRENT='0.5.9';
const unavailable={status:'unavailable',message:'現在查不到新版，稍後再試'};

function sendJson(response,value){
 response.setHeader('content-type','application/json');
 response.end(JSON.stringify(value));
}

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'pi-release-check-'));
 const file=path.join(root,'release-check.json');
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const manifest=(version,notes='改善收件')=>{
  const fields={version,filename:`LINEPhotoInbox-${version}-Setup.exe`,size:123,sha256:'a'.repeat(64),notes};
  return {...fields,signature:sign(null,Buffer.from(JSON.stringify(fields)),privateKey).toString('base64')};
 };

 const f={root,file,manifest,attempted:[],received:[],wall:START,monotonic:0,version:'0.5.10',
  advance(ms){f.wall+=ms;f.monotonic+=ms;},
  latest(response,overrides={}){
   sendJson(response,{draft:false,prerelease:false,tag_name:`v${f.version}`,assets:[
    {name:'release-manifest.json',browser_download_url:'https://outside.invalid/ignore-this'},
    {name:`LINEPhotoInbox-${f.version}-Setup.exe`,browser_download_url:'https://outside.invalid/installer.exe'},
   ],...overrides});
  },
  respond(req,res){
   if(req.url==='/latest')f.latest(res);
   else if(req.url==='/manifest'||req.url==='/cdn')sendJson(res,manifest(f.version));
   else res.writeHead(500).end();
  },
 };

 const server=createServer((request,response)=>{
  f.received.push({path:request.url,method:request.method,headers:request.headers});
  f.respond(request,response);
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}`;
 t.after(()=>{
  server.close();
  server.closeAllConnections();
 });

 f.transport=(url,options)=>{
  f.attempted.push({url,options});
  let route='/blocked';
  if(url===LATEST)route='/latest';
  if(url===`${DOWNLOAD}v${f.version}/release-manifest.json`)route='/manifest';
  if(url===CDN)route='/cdn';
  return fetch(origin+route,options);
 };
 f.checker=(options={})=>{
  const currentVersion=options.currentVersion??CURRENT;
  return createReleaseCheckerInternal({root,currentVersion,now:()=>f.wall,monotonicNow:()=>f.monotonic,
   request:f.transport,verify:body=>verifyReleaseManifest(body,currentVersion,publicKey),...options});
 };
 f.paths=()=>f.received.map(request=>request.path);
 return f;
}

test('正式公鑰未設定時，正式入口不讀網址設定、不送出請求',async t=>{
 const f=await fixture(t);
 await writeFile(path.join(f.root,'config.json'),JSON.stringify({releaseUrl:'http://127.0.0.1'}));
 const fetchSpy=t.mock.method(globalThis,'fetch',async()=>{throw Error('不該連線');});
 const checker=createReleaseChecker({root:f.root,currentVersion:CURRENT,request:f.transport,verify:()=>({available:true})});
 const expected={status:'disabled',message:'新版查詢未啟用'};
 assert.deepEqual(await checker.check(),expected);
 assert.deepEqual(await checker.check({manual:true}),expected);
 assert.equal(await checker.ignoreVersion('0.5.10'),false);
 assert.equal(fetchSpy.mock.callCount(),0);
 assert.equal(f.received.length,0);
 await assert.rejects(readFile(f.file),{code:'ENOENT'});
 t.diagnostic('正式入口 fetch 呼叫 0，假站收到 0 筆');
});

test('正式新版經第 1 段驗簽，合法轉址只抓資訊檔且請求沒有憑證',async t=>{
 const f=await fixture(t);
 const notes='<img src=x onerror=alert(1)>\n'+ '😀'.repeat(2100);
 f.respond=(req,res)=>{
  if(req.url==='/latest')f.latest(res);
  else if(req.url==='/manifest')res.writeHead(302,{location:CDN}).end();
  else sendJson(res,f.manifest(f.version,notes));
 };
 const result=await f.checker().check();
 assert.deepEqual(result,{status:'available',message:'有新版',version:f.version,notes:Array.from(notes).slice(0,2000).join('')});
 assert.deepEqual(f.paths(),['/latest','/manifest','/cdn']);
 for(const {options} of f.attempted){
  assert.equal(options.redirect,'manual');
  assert.equal(options.credentials,'omit');
  assert.deepEqual(options.headers,{accept:'application/json','user-agent':'LINEPhotoInbox-release-check'});
 }
 for(const request of f.received){
  assert.equal(request.method,'GET');
  assert.equal(request.headers['user-agent'],'LINEPhotoInbox-release-check');
  for(const name of ['authorization','proxy-authorization','cookie','referer','x-github-token']){
   assert.equal(request.headers[name],undefined);
  }
 }
 t.diagnostic('假站收到 3 筆（發行資料 1、資訊檔入口 1、CDN 1）');
});

for(const [name,fields] of [['草稿',{draft:true}],['測試版',{prerelease:true}]]){
 test(`${name}不提示，也不抓資訊檔`,async t=>{
  const f=await fixture(t);
  f.respond=(_req,res)=>f.latest(res,fields);
  assert.deepEqual(await f.checker().check(),{status:'current',message:'已是最新'});
  assert.deepEqual(f.paths(),['/latest']);
 });
}

for(const version of ['0.5.8','0.5.9']){
 test(`已簽章的 ${version} 舊版或同版不提示`,async t=>{
  const f=await fixture(t);
  f.version=version;
  assert.deepEqual(await f.checker().check(),{status:'current',message:'已是最新'});
  assert.deepEqual(f.paths(),['/latest','/manifest']);
 });
}

for(const [name,body] of [
 ['簽章錯誤',f=>JSON.stringify({...f.manifest(f.version),signature:'A'.repeat(86)+'=='})],
 ['資訊檔格式錯誤',()=>'{'],
 ['發行標籤與有效簽章版本不同',f=>JSON.stringify(f.manifest('0.5.11'))],
 ['不合法 UTF-8',()=>Buffer.from([0xff])],
]){
 test(`${name}回查不到且不提示新版`,async t=>{
  const f=await fixture(t);
  f.respond=(req,res)=>req.url==='/latest'?f.latest(res):res.end(body(f));
  assert.deepEqual(await f.checker().check(),unavailable);
  assert.deepEqual(f.paths(),['/latest','/manifest']);
 });
}

for(const [name,body] of [
 ['發行資料格式錯誤',()=>'{'],
 ['沒有資訊檔',f=>JSON.stringify({draft:false,prerelease:false,tag_name:`v${f.version}`,assets:[]})],
 ['測試版標籤誤列正式版',()=>JSON.stringify({draft:false,prerelease:false,tag_name:'v0.5.10-test1',assets:[]})],
]){
 test(`${name}回查不到，不抓附件`,async t=>{
  const f=await fixture(t);
  f.respond=(_req,res)=>res.end(body(f));
  assert.deepEqual(await f.checker().check(),unavailable);
  assert.deepEqual(f.paths(),['/latest']);
 });
}

for(const target of [
 'https://outside.invalid/manifest',
 'http://release.invalid/test/inbox/releases/download/v0.5.10/release-manifest.json',
 'https://release.invalid.evil.invalid/',
 'https://name:password@assets.release.invalid/github-production-release-asset/123/fake',
 'https://assets.release.invalid:444/github-production-release-asset/123/fake',
 'https://release.invalid/other/repo/releases/download/v0.5.10/release-manifest.json',
 `${DOWNLOAD}v0.5.10/LINEPhotoInbox-0.5.10-Setup.exe`,
]){
 test(`拒絕轉址 ${new URL(target).host}${target.endsWith('.exe')?' 安裝檔':''}`,async t=>{
  const f=await fixture(t);
  f.respond=(req,res)=>req.url==='/latest'?f.latest(res):res.writeHead(302,{location:target}).end();
  assert.deepEqual(await f.checker().check(),unavailable);
  assert.equal(f.attempted.length,2);
  assert.deepEqual(f.paths(),['/latest','/manifest']);
 });
}

test('經合法 CDN 後再次轉到別站仍拒絕，合法轉址迴圈也有上限',async t=>{
 const f=await fixture(t);
 f.respond=(req,res)=>{
  if(req.url==='/latest')f.latest(res);
  else res.writeHead(302,{location:req.url==='/manifest'?CDN:'https://outside.invalid/second'}).end();
 };
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.deepEqual(f.paths(),['/latest','/manifest','/cdn']);
 f.received.length=0;
 f.advance(DAY);
 f.respond=(req,res)=>req.url==='/latest'?f.latest(res):res.writeHead(302,{location:CDN}).end();
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.deepEqual(f.paths(),['/latest','/manifest','/cdn','/cdn','/cdn','/cdn']);
});

test('發行資料宣告超大，和資訊檔分段超大，都回查不到',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>res.writeHead(200,{'content-length':256*1024+1}).end('太大');
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.deepEqual(f.paths(),['/latest']);
 f.advance(DAY);
 f.respond=(req,res)=>{
  if(req.url==='/latest')f.latest(res);
  else{
   res.write(Buffer.alloc(20*1024,0x20));
   res.end(Buffer.alloc(16*1024,0x20));
  }
 };
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.deepEqual(f.paths(),['/latest','/latest','/manifest']);
});

test('沒網路、逾時、回應到一半斷線都正常回查不到',async t=>{
 const f=await fixture(t);
 let attempts=0;
 const offline=createServer();
 offline.listen(0,'127.0.0.1');
 await once(offline,'listening');
 const address=`http://127.0.0.1:${offline.address().port}`;
 await new Promise((resolve,reject)=>offline.close(error=>error?reject(error):resolve()));
 const checker=f.checker({request:(_url,options)=>{attempts++;return fetch(address,options);}});
 assert.deepEqual(await checker.check(),unavailable);
 assert.equal(attempts,1);
 assert.equal(f.received.length,0);

 f.advance(DAY);
 f.respond=(_req,res)=>{res.writeHead(200);res.flushHeaders();res.write('{');};
 const timeout=f.checker({timeoutMs:250});
 assert.deepEqual(await timeout.check(),unavailable);
 assert.deepEqual(f.paths(),['/latest']);

 f.advance(DAY);
 f.respond=(req,res)=>{
  if(req.url==='/latest')f.latest(res);
  else{
   res.writeHead(200,{'content-length':500});
   res.write('{"version":',()=>setImmediate(()=>res.destroy()));
  }
 };
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.deepEqual(f.paths(),['/latest','/latest','/manifest']);
});

for(const [code,headers,wait] of [
 [429,{'retry-after':'120'},120000],
 [403,{'x-ratelimit-reset':String((START+120000)/1000)},120000],
 [429,{'retry-after':new Date(START+120000).toUTCString()},120000],
 [403,{},3600000],
]){
 test(`${code} 限流等候 ${wait/1000} 秒，重開與手動均適用`,async t=>{
  const f=await fixture(t);
  f.respond=(_req,res)=>res.writeHead(code,headers).end();
  assert.deepEqual(await f.checker().check(),unavailable);
  f.advance(wait-1000);
  const reopened=f.checker();
  assert.deepEqual(await reopened.check({manual:true}),unavailable);
  assert.equal(f.received.length,1);
  f.advance(1000);
  assert.deepEqual(await reopened.check({manual:true}),unavailable);
  assert.equal(f.received.length,2);
 });
}

test('手動連點 20 次在同一筆查詢合流，冷卻期間維持 1 筆請求',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>f.latest(res,{draft:true});
 const checker=f.checker();
 const results=await Promise.all(Array.from({length:20},()=>checker.check({manual:true})));
 assert.ok(results.every(result=>result.status==='current'));
 assert.deepEqual(f.paths(),['/latest']);
 f.advance(29000);
 assert.equal((await checker.check({manual:true})).status,'current');
 assert.equal(f.received.length,1);
 t.diagnostic('20 次連點合流，假站收到 1 筆');
 f.advance(1000);
 await checker.check({manual:true});
 assert.equal(f.received.length,2);
});

test('有新版時，20 次手動查詢與一次自動查詢只各抓一份發行資料和資訊檔',async t=>{
 const f=await fixture(t);
 const checker=f.checker();
 const results=await Promise.all([checker.check(),...Array.from({length:20},()=>checker.check({manual:true}))]);
 assert.ok(results.every(result=>result.status==='available'&&result.version===f.version));
 assert.deepEqual(f.paths(),['/latest','/manifest']);
 t.diagnostic('有新版的 21 次呼叫合流，發行資料 1 筆、資訊檔 1 筆');
});

test('24 小時前 1 秒不查、後 1 秒可查，下個週期整點可查',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>f.latest(res,{draft:true});
 await f.checker().check();
 f.advance(DAY-1000);
 const checker=f.checker();
 await checker.check();
 assert.equal(f.received.length,1);
 f.advance(2000);
 await checker.check();
 assert.equal(f.received.length,2);
 f.advance(DAY);
 await checker.check();
 assert.equal(f.received.length,3);
 t.diagnostic('假站累計請求數依序為 1、1、2、3');
});

test('伺服器等候要求超過 24 小時，自動與手動都等到限制期滿',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>res.writeHead(429,{'retry-after':String(2*DAY/1000)}).end();
 await f.checker().check();
 f.advance(DAY);
 const checker=f.checker();
 assert.deepEqual(await checker.check(),unavailable);
 assert.deepEqual(await checker.check({manual:true}),unavailable);
 assert.equal(f.received.length,1);
 f.advance(DAY);
 await checker.check();
 assert.equal(f.received.length,2);
});

test('手動可提早查，並以最近一次查詢重算自動間隔',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>f.latest(res,{draft:true});
 const checker=f.checker();
 await checker.check();
 f.advance(30000);
 await checker.check({manual:true});
 f.advance(DAY-30000);
 await checker.check();
 assert.equal(f.received.length,2);
 f.advance(30000);
 await checker.check();
 assert.equal(f.received.length,3);
});

test('系統時間倒調不會誤觸發，也能按經過時間恢復查詢',async t=>{
 const f=await fixture(t);
 f.respond=(_req,res)=>f.latest(res,{draft:true});
 const checker=f.checker();
 await checker.check();
 f.wall-=2*DAY;
 await checker.check({manual:true});
 f.advance(DAY-1000);
 await checker.check();
 assert.equal(f.received.length,1);
 f.advance(1000);
 await checker.check();
 assert.equal(f.received.length,2);
 f.wall-=2*DAY;
 const reopened=f.checker();
 await reopened.check({manual:true});
 f.advance(DAY-1000);
 await reopened.check();
 assert.equal(f.received.length,2);
 f.advance(1000);
 await reopened.check();
 assert.equal(f.received.length,3);
});

test('忽略記錄跨重開保留，手動可看到同版且下一版會再提示',async t=>{
 const f=await fixture(t);
 const checker=f.checker();
 assert.equal((await checker.check()).status,'available');
 assert.equal(await checker.ignoreVersion('0.5.11'),false);
 assert.equal(await checker.ignoreVersion('0.5.10'),true);
 const reopened=f.checker();
 assert.deepEqual(await reopened.check(),{status:'ignored',message:'這版先不要',version:'0.5.10'});
 assert.equal((await reopened.check({manual:true})).version,'0.5.10');
 assert.equal(f.received.length,2);
 f.advance(DAY);
 f.version='0.5.11';
 assert.equal((await reopened.check()).version,'0.5.11');
 assert.equal(await reopened.ignoreVersion('0.5.10'),false);
 assert.deepEqual(f.paths(),['/latest','/manifest','/latest','/manifest']);
});

test('暫存檔只寫一半不會蓋掉結果，原紀錄壞掉會在成功查詢後重建',async t=>{
 const f=await fixture(t);
 const checker=f.checker();
 await checker.check();
 await checker.ignoreVersion(f.version);
 await writeFile(f.file+'.tmp','{"checkedAt":');
 assert.equal((await f.checker().check()).status,'ignored');
 assert.equal(f.received.length,2);
 await writeFile(f.file,'{"checkedAt":');
 assert.equal((await f.checker().check()).status,'available');
 assert.equal(f.received.length,4);
 const saved=JSON.parse(await readFile(f.file,'utf8'));
 assert.equal(saved.status,'available');
 assert.equal(JSON.parse(saved.manifest).version,f.version);
});

test('寫入失敗仍回查詢結果，檔案恢復可寫後可重新落盤',async t=>{
 const f=await fixture(t);
 const temporary=f.file+'.tmp';
 await mkdir(temporary);
 const checker=f.checker();
 assert.equal((await checker.check()).status,'available');
 assert.equal(await checker.ignoreVersion(f.version),false);
 assert.equal((await checker.check()).status,'ignored');
 await assert.rejects(readFile(f.file),{code:'ENOENT'});
 await rename(temporary,temporary+'.preserved');
 assert.equal(await checker.ignoreVersion(f.version),true);
 assert.equal((await f.checker().check()).status,'ignored');
 assert.equal(f.received.length,2);
});

test('快取仍須驗簽，竄改已簽更新說明時不提示',async t=>{
 const f=await fixture(t);
 const checker=f.checker();
 assert.equal((await checker.check()).status,'available');
 const saved=JSON.parse(await readFile(f.file,'utf8'));
 saved.manifest=JSON.stringify({...JSON.parse(saved.manifest),notes:'未簽的內容'});
 await writeFile(f.file,JSON.stringify(saved));
 assert.deepEqual(await f.checker().check(),unavailable);
 assert.equal(f.received.length,2);
});

test('安裝版號變更後不呈現舊快取的新版提示',async t=>{
 const f=await fixture(t);
 assert.equal((await f.checker().check()).status,'available');
 const checker=f.checker({currentVersion:f.version});
 assert.deepEqual(await checker.check(),unavailable);
 assert.equal(f.received.length,2);
 f.advance(DAY);
 assert.equal((await checker.check()).status,'current');
 assert.equal(f.received.length,4);
});

test('異常的等候時間與損壞紀錄最多停 7 天，不理會中止的傳輸也會結束',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-release-wait-'));
 const start=Date.parse('2026-12-13T00:00:00Z'),day=24*60*60*1000;
 let wall=start,requests=0,respond=()=>new Response('',{status:403,headers:{'x-ratelimit-reset':'4070908800'}});
 const create=()=>createReleaseCheckerInternal({root,currentVersion:'0.5.4',verify:()=>({available:false}),now:()=>wall,monotonicNow:()=>wall,timeoutMs:50,
  request:async()=>{requests++;return respond();}});
 const checker=create();
 await checker.check();
 wall=start+6*day;await checker.check({manual:true});assert.equal(requests,1);
 wall=start+7*day+1000;await checker.check({manual:true});assert.equal(requests,2);
 await writeFile(path.join(root,'release-check.json'),JSON.stringify({checkedAt:wall,nextManualAt:Number.MAX_SAFE_INTEGER,currentVersion:'0.5.4',status:'current'}));
 const reopened=create();
 await reopened.check({manual:true});assert.equal(requests,2);
 wall+=7*day;respond=()=>new Promise(()=>{});
 assert.equal((await reopened.check({manual:true})).status,'unavailable');assert.equal(requests,3);
});
