import {open,rename,writeFile} from 'node:fs/promises';
import path from 'node:path';

// Reserved test addresses are identifiers for the injected offline transport.
// There is no public repository, ambient network transport or configurable origin.
const LATEST_URL='https://api.release.invalid/repos/test/inbox/releases/latest';
const ASSET_BASE='https://release.invalid/test/inbox/releases/download/';
const MANIFEST_NAME='release-manifest.json';
const CDN_HOST='assets.release.invalid';
const MAX_REDIRECTS=4;
const RELEASE_BYTES=256*1024;
const MANIFEST_BYTES=32*1024;
const STATE_BYTES=128*1024;
const NOTES_LENGTH=2000;
export {MANIFEST_NAME,MANIFEST_BYTES,NOTES_LENGTH};
const DAY=24*60*60*1000;
const MANUAL_INTERVAL=30*1000;
const RATE_LIMIT_FALLBACK=60*60*1000;
// 異常的等候時間或損壞紀錄不可讓查詢永久停住。
const MAX_WAIT=7*DAY;
const VERSION=/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/;
const REDIRECT_CODES=new Set([301,302,303,307,308]);
const MESSAGES={
 disabled:'新版查詢未啟用',
 current:'已是最新',
 available:'有新版',
 ignored:'這版先不要',
 unavailable:'現在查不到新版，稍後再試',
};

export function releaseAssetUrl(tag,filename){
 if(typeof tag!=='string'||typeof filename!=='string')throw Error('RELEASE_REDIRECT');
 const version=tag.replace(/^v/,'');
 if(!VERSION.test(version)||![MANIFEST_NAME,`LINEPhotoInbox-${version}-Setup.exe`].includes(filename))throw Error('RELEASE_REDIRECT');
 return ASSET_BASE+tag+'/'+filename;
}
function allowedInitial(value,asset){
 if(!asset)return value===LATEST_URL;
 if(typeof value!=='string'||!value.startsWith(ASSET_BASE))return false;
 const parts=value.slice(ASSET_BASE.length).split('/');
 return parts.length===2&&releaseAssetUrl(...parts)===value;
}
export function hasTestTransport(request){
 return typeof request==='function'&&request!==globalThis.fetch;
}
const isReleaseTag=(tag,version)=>tag===version||tag==='v'+version;

function permittedUrl(url,initialUrl,asset){
 if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash)return false;
 if(url.href===initialUrl)return true;
 return asset&&url.hostname===CDN_HOST&&/^\/github-production-release-asset\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(url.pathname);
}

function rateLimitDelay(response,wallTime){
 const limited=response.status===403||response.status===429;
 if(!limited&&response.headers.get('x-ratelimit-remaining')!=='0')return 0;

 const retryAfter=response.headers.get('retry-after');
 const retryDelay=/^\d+$/.test(retryAfter??'')
  ? Number(retryAfter)*1000
  : Date.parse(retryAfter)-wallTime;
 const reset=response.headers.get('x-ratelimit-reset');
 const resetDelay=/^\d+$/.test(reset??'')?Number(reset)*1000-wallTime:NaN;
 const delays=[retryDelay,resetDelay].filter(delay=>Number.isSafeInteger(delay)&&delay>=0);
 return delays.length?Math.min(MAX_WAIT,Math.max(...delays)):RATE_LIMIT_FALLBACK;
}

async function readResponse(response,limit){
 const length=response.headers.get('content-length');
 if(!response.body||(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit)))throw Error();
 const chunks=[];
 let bytes=0;
 for await(const chunk of response.body){
  bytes+=chunk.byteLength;
  if(bytes>limit)throw Error();
  chunks.push(chunk);
 }
 return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes));
}

export async function fetchReleaseResponse(initialUrl,{request,signal,asset=false,accept='application/json',onResponse=()=>{}},read){
 if(!hasTestTransport(request)||!allowedInitial(initialUrl,asset))throw Error('RELEASE_REDIRECT');
 let url=new URL(initialUrl);
 for(let redirects=0;redirects<=MAX_REDIRECTS;redirects++){
  signal.throwIfAborted();
  if(!permittedUrl(url,initialUrl,asset))throw Error('RELEASE_REDIRECT');
  const response=await request(url.href,{
   signal,
   redirect:'manual',
   credentials:'omit',
   headers:{accept,'user-agent':'LINEPhotoInbox-release-check'},
  });
  try{
   onResponse(response);
   if(response.status===200)return await read(response);
   const location=response.headers.get('location');
   if(!REDIRECT_CODES.has(response.status)||!location)throw Error();
   // Reject ambiguous URL spellings before normalization can discard the path.
   if(/[\s\\#]|(?:^|\/)\.{1,2}(?:\/|$)|%(?:2e|2f|5c)/i.test(location.split('?')[0])||location.includes('#'))throw Error('RELEASE_REDIRECT');
   url=new URL(location,url);
  }finally{
   if(response.body&&!response.body.locked)void response.body.cancel().catch(()=>{});
  }
 }
 throw Error();
}

function fetchText(url,network,asset=false){
 return fetchReleaseResponse(url,{...network,asset},response=>readResponse(response,asset?MANIFEST_BYTES:RELEASE_BYTES));
}

function availableOutcome(verified,manifest,tag){
 return {status:'available',manifest,tag,version:verified.version,
  notes:Array.from(verified.notes).slice(0,NOTES_LENGTH).join('')};
}

async function findRelease(network,verifyRelease){
 const release=JSON.parse(await fetchText(LATEST_URL,network));
 if(typeof release?.draft!=='boolean'||typeof release.prerelease!=='boolean')throw Error();
 if(release.draft||release.prerelease)return {status:'current'};

 const tag=release.tag_name;
 const version=typeof tag==='string'?tag.replace(/^v/,''):'';
 if(!VERSION.test(version)||!Array.isArray(release.assets))throw Error();
 if(release.assets.filter(asset=>asset?.name===MANIFEST_NAME).length!==1)throw Error();

 // 附件網址依固定庫名、正式標籤與資訊檔名組成，忽略發行資料提供的網址。
 const manifest=await fetchText(releaseAssetUrl(tag,MANIFEST_NAME),network,true);
 const verified=verifyRelease(manifest);
 if(JSON.parse(manifest).version!==version)throw Error();
 if(!verified.available)return {status:'current'};
 return availableOutcome(verified,manifest,tag);
}

async function readState(file){
 try{
  const handle=await open(file,'r');
  try{
   const buffer=Buffer.alloc(STATE_BYTES+1);
   const {bytesRead}=await handle.read(buffer);
   if(bytesRead>STATE_BYTES)return {};
   return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead)))??{};
  }finally{
   await handle.close();
  }
 }catch{
  return {};
 }
}

// 只有明確注入的測試傳輸可在隔離環境使用。未提供時不載入快取或送出請求。
export function createReleaseCheckerInternal({
 root,currentVersion,verify,now=Date.now,monotonicNow=()=>performance.now(),
 request,timeoutMs=5000,
}){
 const file=path.join(root,'release-check.json');
 const temporary=file+'.tmp';
 let checkedAt=null;
 let nextManualAt=0;
 let ignoredVersion=null;
 let outcome={status:'unavailable'};
 let loaded;
 let pending;
 let writes=Promise.resolve();
 let anchor;

 function time(){
  const wall=now();
  const monotonic=monotonicNow();
  const projected=anchor?anchor.wall+Math.max(0,monotonic-anchor.monotonic):wall;
  if(wall>=projected)anchor={wall,monotonic};
  return Math.floor(Math.max(wall,projected));
 }

 function save(){
  const {status,manifest,tag}=outcome;
  const snapshot=JSON.stringify({checkedAt,nextManualAt,ignoredVersion,currentVersion,status,manifest,tag});
  // 先完成暫存檔寫入，再換掉原檔。即使上一次寫入失敗，下次仍能重試。
  writes=writes.then(async()=>{
   await writeFile(temporary,snapshot,{flush:true});
   await rename(temporary,file);
   return true;
  }).catch(()=>false);
  return writes;
 }

 async function load(){
  const saved=await readState(file);
  if(typeof saved.ignoredVersion==='string'&&VERSION.test(saved.ignoredVersion))ignoredVersion=saved.ignoredVersion;
  if(Number.isSafeInteger(saved.checkedAt)&&saved.checkedAt>=0&&
     Number.isSafeInteger(saved.nextManualAt)&&saved.nextManualAt>=saved.checkedAt){
   checkedAt=saved.checkedAt;
   nextManualAt=saved.nextManualAt;
  }
  if(saved.currentVersion===currentVersion){
   if(saved.status==='current')outcome={status:'current'};
   if(saved.status==='available'){
    try{
     const verified=verify(saved.manifest);
    if(verified.available&&isReleaseTag(saved.tag,verified.version))outcome=availableOutcome(verified,saved.manifest,saved.tag);
    }catch{
     // 快取失效時保留已讀出的查詢間隔與略過版號。
    }
   }
  }
  const timestamp=time();
  if(checkedAt!==null&&checkedAt>timestamp){
   // 重開時若時鐘比上回更早，從現在保留完整等待時間。
   nextManualAt=timestamp+(nextManualAt-checkedAt);
   checkedAt=timestamp;
   await save();
  }
  nextManualAt=Math.min(nextManualAt,timestamp+MAX_WAIT);
 }

 function result(manual){
  const {version,notes}=outcome;
  const status=!manual&&outcome.status==='available'&&version===ignoredVersion?'ignored':outcome.status;
  const value={status,message:MESSAGES[status]};
  if(status==='available')return {...value,version,notes};
  if(status==='ignored')return {...value,version};
  return value;
 }

 async function runCheck(timestamp){
  checkedAt=timestamp;
  nextManualAt=timestamp+MANUAL_INTERVAL;
  await save();

  const signal=AbortSignal.timeout(timeoutMs);
  // 限流時間用同一個持續前進的時鐘記錄，涵蓋整段查詢及多次轉址。
  let retryAt=0;
  const onResponse=response=>{
   const delay=rateLimitDelay(response,now());
   if(delay>0)retryAt=Math.max(retryAt,Math.min(Number.MAX_SAFE_INTEGER,time()+delay));
  };
  // 傳輸層若沒有理會中止訊號，仍在時限到時結束這次查詢。
  const expired=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}));
  expired.catch(()=>{});
  try{
   outcome=await Promise.race([findRelease({request,signal,onResponse},verify),expired]);
  }catch{
   outcome={status:'unavailable'};
  }
  nextManualAt=Math.max(retryAt,time()+MANUAL_INTERVAL);
  await save();
 }

 async function check({manual=false}={}){
  if(!verify||!hasTestTransport(request))return {status:'disabled',message:MESSAGES.disabled};
  await (loaded??=load());
  if(!pending){
   const timestamp=time();
   if(timestamp<nextManualAt||(!manual&&checkedAt!==null&&timestamp<checkedAt+DAY))return result(manual);
   pending=runCheck(timestamp).finally(()=>{pending=null;});
  }
  await pending;
  return result(manual);
 }

 async function ignoreVersion(version){
  if(!verify||!hasTestTransport(request))return false;
  await (loaded??=load());
  if(outcome.status!=='available'||outcome.version!==version)return false;
  ignoredVersion=version;
  return save();
 }

 // 供主程序交付下載，絕不經由畫面傳入下載位置或資訊檔。
 function candidate(version){
  if(outcome.status==='available'&&outcome.version===version){
   const {manifest,tag}=outcome;
   return {manifest,tag};
  }
  return null;
 }

 return {check,ignoreVersion,candidate};
}
