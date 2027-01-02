import net from 'node:net';
import path from 'node:path';
import {readFile,stat,copyFile,realpath,lstat} from 'node:fs/promises';
import {createReadStream,constants} from 'node:fs';
import {spawn} from 'node:child_process';
import {createHash,createPublicKey,KeyObject,randomUUID,verify} from 'node:crypto';

export const pipeName=root=>'\\\\.\\pipe\\LINEPhotoInbox-'+createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0,24);

// Uninstall owns the application tree. Receipt destinations must stay separate,
// including when an existing junction leads into it or only a suffix is new.
export async function guardReceiptDestination(destination,install,protectedName='程式安裝目錄'){
 if(typeof destination!=='string'||!path.isAbsolute(destination))throw Error('存檔位置必須是完整路徑');
 const within=(parent,target)=>{const relative=path.relative(parent,target);return !relative||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));};
 const overlap=(a,b)=>within(a,b)||within(b,a);
 if(overlap(path.resolve(install),path.resolve(destination)))throw Error('存檔位置不得與'+protectedName+'重疊，避免移除時刪除收件');
 async function canonical(file){
  let existing=path.resolve(file);const suffix=[];
  while(true){
   try{const resolved=await realpath(existing);if(!(await stat(existing)).isDirectory())throw Error('存檔位置必須是資料夾');return path.join(resolved,...suffix);}
   catch(error){
    if(error.code!=='ENOENT')throw error;
    try{if((await lstat(existing)).isSymbolicLink())throw Error('存檔位置包含無法解析的連結');}catch(linkError){if(linkError.code!=='ENOENT')throw linkError;}
    const parent=path.dirname(existing);if(parent===existing)throw Error('存檔位置無法解析');suffix.unshift(path.basename(existing));existing=parent;
   }
  }
 }
 if(overlap(await canonical(install),await canonical(destination)))throw Error('存檔位置不得透過連結與'+protectedName+'重疊');
 return destination;
}
// The token file inherits the installer's SYSTEM/Administrators-only ACL. It is
// never returned to the renderer, placed on argv, or exposed through HTTP.
export async function request(root,op,p={}){
 const token=(await readFile(path.join(root,'management.token'),'utf8')).trim();
 return new Promise((resolve,reject)=>{
  const socket=net.createConnection(pipeName(root));let data='';
  socket.setEncoding('utf8');
  socket.setTimeout(30000,()=>socket.destroy(Error('背景服務未回應')));
  socket.once('error',()=>reject(Error('背景服務未就緒或沒有管理權限')));
  socket.on('connect',()=>socket.write(JSON.stringify({token,op,p})+'\n'));
  socket.on('data',chunk=>{data+=chunk.toString('utf8');if(Buffer.byteLength(data)>20*1024*1024){socket.destroy();reject(Error('背景服務回應過大'));return;}if(data.includes('\n')){socket.end();try{const result=JSON.parse(data.slice(0,data.indexOf('\n')));if(result.ok)resolve(result.value);else reject(Error(result.error||'背景服務管理失敗'));}catch{reject(Error('背景服務回應格式不正確'));}}});
  socket.once('end',()=>{if(!data.includes('\n'))reject(Error('背景服務連線中斷'));});
 });
}

export const RELEASE_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAIXDwwKEtEVxG5R2QtEPSBjNhjFNAApfSKAT/efVLxAQ=\n-----END PUBLIC KEY-----\n";
const MAX_UPDATE_BYTES=2*1024**3;
const RELEASE_FIELDS=['version','filename','size','sha256','notes','signature'];
export const MAX_LOGIN_EXPANDED_BYTES=4*1024**3;
export const MAX_LOGIN_ENTRIES=100000;
const LOGIN_FIELDS=['kind',...RELEASE_FIELDS,'expandedBytes','entries'];
export const releaseFilename=(version,kind='service')=>`LINEPhotoInbox-${version}-${kind==='login'?'Login.zip':'Setup.exe'}`;
const isReleaseVersion=version=>typeof version==='string'&&/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version);

// 離線發行工具與後台共用規則，不另設可調整的上限或版本比較。
export {isReleaseVersion,versionBlockReason,MAX_UPDATE_BYTES};

function updateMessage(reason,currentVersion){
 const current=isReleaseVersion(currentVersion)?`目前仍是 ${currentVersion}`:'目前版本無法辨識';
 return `${reason}，${current}，收件照常`;
}

export class UpdateVerificationError extends Error{}

function updateError(reason,currentVersion){
 return new UpdateVerificationError(updateMessage(reason,currentVersion));
}

function versionBlockReason(version,currentVersion){
 if(!isReleaseVersion(currentVersion))throw updateError('無法比較更新版本',currentVersion);
 const candidate=version.split('.');
 const current=currentVersion.split('.');
 for(const [index,part] of candidate.entries()){
  const installed=current[index];
  // 位數相同才逐字比較，避免轉成 Number 後失去精度。
  if(part===installed)continue;
  const newer=part.length===installed.length?part>installed:part.length>installed.length;
  return newer?null:'更新包版本較舊';
 }
 return '更新包與目前版本相同';
}

async function verifyUpdateFile(installer,sha256,currentVersion,expectedSize){
 const unreadable=()=>updateError('無法讀取更新包，請檢查檔案是否可用',currentVersion);
 const info=await stat(installer).catch(()=>{throw unreadable();});
 if(!info.isFile()||info.size===0||info.size>MAX_UPDATE_BYTES)throw updateError('更新包不完整或超過大小上限',currentVersion);
 if(expectedSize!==undefined&&info.size!==expectedSize)throw updateError('更新包大小不符',currentVersion);

 const hash=createHash('sha256');
 let bytes=0;
 try{
  for await(const chunk of createReadStream(installer)){
   bytes+=chunk.length;
   if(bytes>info.size)break;
   hash.update(chunk);
  }
 }catch{throw unreadable();}
 if(bytes!==info.size)throw updateError('更新包大小不符',currentVersion);
 if(hash.digest('hex')!==sha256)throw updateError('更新包完整性核對失敗，SHA-256 不符',currentVersion);
}

// 公開金鑰由程式提供。測試可傳入臨時公開金鑰，更新資訊檔沒有金鑰欄位。
export function verifyReleaseManifest(manifestJson,currentVersion,publicKey=RELEASE_PUBLIC_KEY,kind='service'){
 if(publicKey==null||publicKey==='')return {available:false,message:updateMessage('發行更新未啟用',currentVersion)};

 const invalidFormat=()=>updateError('更新資訊檔格式不正確',currentVersion);
 if(typeof manifestJson!=='string')throw invalidFormat();
 let manifest;
 try{manifest=JSON.parse(manifestJson);}catch{throw invalidFormat();}
 const expected=kind==='login'?LOGIN_FIELDS:RELEASE_FIELDS;
 if(!manifest||typeof manifest!=='object'||Array.isArray(manifest)||
    Object.keys(manifest).length!==expected.length||!expected.every(field=>Object.hasOwn(manifest,field)))throw invalidFormat();
 const {version,filename,size,sha256,notes,signature}=manifest;
 if(!isReleaseVersion(version)||!Number.isSafeInteger(size)||size<1||size>MAX_UPDATE_BYTES||
    typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||
    typeof notes!=='string'||!notes.trim()||typeof signature!=='string')throw invalidFormat();
 if(filename!==releaseFilename(version,kind))throw updateError('更新包檔名不符',currentVersion);
 if(kind==='login'&&(manifest.kind!=='login'||version.length>96||size>=MAX_UPDATE_BYTES||
    !Number.isSafeInteger(manifest.expandedBytes)||manifest.expandedBytes<1||manifest.expandedBytes>MAX_LOGIN_EXPANDED_BYTES||
    !Number.isSafeInteger(manifest.entries)||manifest.entries<1||manifest.entries>MAX_LOGIN_ENTRIES))throw invalidFormat();

 // JSON.parse 會保留重複欄位的最後一個值。此格式只有單層欄位，
 // 完整略過每段 JSON 字串後，數出後面有冒號的欄位名稱。
 const propertyCount=Array.from(manifestJson.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/gs)).filter(match=>match[1]).length;
 if(propertyCount!==expected.length)throw invalidFormat();

 const signatureError=()=>updateError('更新包的發行簽章核對失敗',currentVersion);
 if(signature.length!==88)throw signatureError();
 const signatureBytes=Buffer.from(signature,'base64');
 if(signatureBytes.length!==64||signatureBytes.toString('base64')!==signature)throw signatureError();
 const invalidKey=()=>updateError('發行更新的公開金鑰格式不正確',currentVersion);
 let key;
 try{key=publicKey instanceof KeyObject?publicKey:createPublicKey(publicKey);}
 catch{throw invalidKey();}
 if(key.type!=='public'||key.asymmetricKeyType!=='ed25519')throw invalidKey();

 const fields=releaseFields(manifest,kind);
 const signedBytes=Buffer.from(JSON.stringify(fields),'utf8');
 let signed;
 try{signed=verify(null,signedBytes,key,signatureBytes);}catch{throw signatureError();}
 if(!signed)throw signatureError();
 const reason=versionBlockReason(version,currentVersion);
 if(reason)return {available:false,message:updateMessage(reason,currentVersion)};
 return {available:true,...fields};
}

export function releaseFields({version,filename,size,sha256,notes,expandedBytes,entries},kind){
 const fields={version,filename,size,sha256,notes};
 return kind==='login'?{kind,...fields,expandedBytes,entries}:fields;
}

export async function verifySignedUpdate(installer,manifestJson,currentVersion,publicKey=RELEASE_PUBLIC_KEY,kind='service'){
 const update=verifyReleaseManifest(manifestJson,currentVersion,publicKey,kind);
 if(!update.available)return update;
 if(typeof installer!=='string'||!path.isAbsolute(installer)||path.basename(installer)!==update.filename)throw updateError('更新包檔名或位置不符',currentVersion);
 const info=await lstat(installer).catch(()=>null);
 if(!info?.isFile())throw updateError('無法讀取更新包，請檢查檔案是否可用',currentVersion);
 await verifyUpdateFile(installer,update.sha256,currentVersion,update.size);
 return update;
}

async function readPinnedUpdate(root,currentVersion){
 try{return JSON.parse(await readFile(path.join(root,'config.json'),'utf8')).update;}
 catch{throw updateError('無法讀取核定更新設定',currentVersion);}
}

async function checkPinnedUpdate(root,currentVersion){
 const pin=await readPinnedUpdate(root,currentVersion);
 if(!pin)return {available:false,message:updateMessage('尚未核定更新包，請由管理者準備更新',currentVersion)};
 const {version,installer,sha256}=pin;
 if(!isReleaseVersion(version)||typeof installer!=='string'||!path.isAbsolute(installer)||
    path.extname(installer).toLowerCase()!=='.exe'||typeof sha256!=='string'||!/^[a-f0-9]{64}$/i.test(sha256)){
  throw updateError('核定更新資料格式不正確',currentVersion);
 }
 const reason=versionBlockReason(version,currentVersion);
 if(reason)return {available:false,message:updateMessage(reason,currentVersion)};
 await verifyUpdateFile(installer,sha256.toLowerCase(),currentVersion);
 return {available:true,version,installer,message:'已核對管理者核定的更新包',sha256:sha256.toLowerCase()};
}

export async function verifyPinnedUpdate(root,currentVersion){
 const {sha256,...result}=await checkPinnedUpdate(root,currentVersion);
 return result;
}

// Only the main process calls this after re-hashing the administrator-approved
// pin. Renderer data supplies neither a filename, hash, command nor arguments.
export async function launchPinnedUpdate(root,currentVersion){
 const update=await checkPinnedUpdate(root,currentVersion);
 if(!update.available)throw new UpdateVerificationError(update.message);
 // Copy into the protected administrator-only directory before executing; a
 // user-writable download location cannot swap the executable after hashing.
 const staged=path.join(root,'update-'+randomUUID()+'.exe');
 try{await copyFile(update.installer,staged,constants.COPYFILE_EXCL);}catch{throw updateError('無法準備更新包，請檢查儲存位置',currentVersion);}
 const latest=await readPinnedUpdate(root,currentVersion);
 if(latest?.version!==update.version||latest.installer!==update.installer||
    typeof latest.sha256!=='string'||latest.sha256.toLowerCase()!==update.sha256){
  throw updateError('核定更新設定已變更，請重新檢查更新',currentVersion);
 }
 await verifyUpdateFile(staged,update.sha256,currentVersion);
 await waitForSetup(staged,currentVersion);
 return completedUpdate(root,currentVersion,update.version);
}

function waitForSetup(staged,currentVersion){
 return new Promise((resolve,reject)=>{
  const child=spawn(staged,['/S'],{windowsHide:true,stdio:'ignore',shell:false});
  // An elapsed timeout does not kill a potentially active transaction.
  const timer=setTimeout(()=>reject(Error('更新仍未完成，請依隨包文件檢查安裝狀態；請勿強制中斷')),180000);
  child.once('error',()=>{clearTimeout(timer);reject(updateError('無法啟動更新包',currentVersion));});
  child.once('exit',code=>{clearTimeout(timer);if(code===0)resolve();else reject(Error('更新失敗，請查看安裝結果；舊版本與已存資料保留'));});
 });
}

export async function completedUpdate(root,currentVersion,version){
 let result,health;
 try{result=JSON.parse(await readFile(path.join(root,'update-result.json'),'utf8'));health=JSON.parse(await readFile(path.join(root,'health.json'),'utf8'));}catch{throw Error('更新結果尚未確認，請依隨包文件檢查背景服務');}
 if(result.status!=='success'||result.version!==version||health.version!==version||health.ready!==true)throw Error('更新結果與背景服務版本不一致，請依隨包文件檢查');
 return {completed:true,fromVersion:currentVersion,toVersion:version,version};
}

// 主程序依目前執行中的受保護 payload 定位本安裝的固定 ServiceHost，
// 不接收 renderer 提供的檔名、參數或服務名稱。
export async function restartInstalledService(root,currentVersion,independent=null){
 independent?.verify();
 const payload=path.resolve(process.execPath,'..','..'),install=path.resolve(payload,'..','..'),host=independent?.host??path.join(install,'ServiceHost.exe');
 let active,before;
 try{active=JSON.parse(await readFile(path.join(install,'active.json'),'utf8'));before=JSON.parse(await readFile(path.join(root,'health.json'),'utf8'));}
 catch{throw Error('背景服務安裝位置無法核對，尚未重啟');}
 let activePayload,executingPayload;try{activePayload=await realpath(active.payload);executingPayload=await realpath(payload);}catch{throw Error('背景服務安裝位置無法解析，尚未重啟');}
 const samePayload=process.platform==='win32'?activePayload.toLowerCase()===executingPayload.toLowerCase():activePayload===executingPayload;
 if(active.version!==currentVersion||!samePayload||before.version!==currentVersion||before.ready!==true||!Number.isSafeInteger(before.pid)||before.pid<=0)throw Error('背景服務與目前後台版本或安裝位置不一致，尚未重啟');
 try{await stat(path.join(root,'transaction.json'));throw Error('背景服務正在安裝或更新，尚未重啟，請稍後再試');}catch(error){if(error.code!=='ENOENT')throw error;}
 if(!(await stat(host)).isFile())throw Error('背景服務啟動元件不存在，尚未重啟');
 await new Promise((resolve,reject)=>{
  independent?.verify();
  const child=spawn(host,['--restart'],{windowsHide:true,stdio:'ignore',shell:false});
  const timer=setTimeout(()=>reject(Error('背景服務重啟尚未確認，請等待完成後重新整理，勿重複操作')),100000);
  child.once('error',()=>{clearTimeout(timer);reject(Error('背景服務重啟無法啟動，請確認管理員權限'));});
  child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('背景服務重啟未完成，請檢查權限或更新狀態'));});
 });
 let health,state;
 try{health=JSON.parse(await readFile(path.join(root,'health.json'),'utf8'));state=await request(root,'state');}
 catch{throw Error('背景服務重啟後仍未就緒，尚不能確認新憑證已套用');}
 if(health.version!==currentVersion||health.ready!==true||!Number.isSafeInteger(health.pid)||health.pid===before.pid||state.version!==currentVersion||state.credentials?.restartRequired!==false)throw Error('背景服務重啟結果不一致，尚不能確認新憑證已套用');
 return {completed:true,version:currentVersion,pidBefore:before.pid,pidAfter:health.pid};
}
