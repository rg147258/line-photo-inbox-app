import {createHash} from 'node:crypto';
import {lstat,mkdir,open,readdir,rename,rmdir,statfs,unlink} from 'node:fs/promises';
import path from 'node:path';
import {UpdateVerificationError,verifyReleaseManifest,verifySignedUpdate} from './client.mjs';
import {fetchReleaseResponse,releaseAssetUrl,hasTestTransport} from './release-check-internal.mjs';

const DOWNLOAD_DIRECTORY='release-download';
const PART='setup.part';
const LEASE='installing.lock';
const SETUP=/^LINEPhotoInbox-\d+\.\d+\.\d+-Setup\.exe$/;
const absent=error=>error.code==='ENOENT';

// Root 來自已安裝的後台，沿用安裝程式設定的 SYSTEM／Administrators ACL。
// 只清自己的檔名，遇到連結或陌生內容就停止，不遞迴刪除。
export async function cleanReleaseDownload(root){
 if(!(await lstat(root)).isDirectory())throw Error('RELEASE_STORAGE');
 const directory=path.join(root,DOWNLOAD_DIRECTORY);
 const info=await lstat(directory).catch(error=>{if(!absent(error))throw error;});
 if(!info)return;
 if(!info.isDirectory())throw Error('RELEASE_STORAGE');
 const entries=await readdir(directory,{withFileTypes:true});
 if(entries.some(entry=>!entry.isFile()||(entry.name!==PART&&entry.name!==LEASE&&!SETUP.test(entry.name))))throw Error('RELEASE_STORAGE');
 // 安裝子程序開啟鎖檔時禁止刪除，避免重開後台誤清正在執行的 Setup。
 for(const name of [LEASE,...entries.filter(entry=>entry.name!==LEASE).map(entry=>entry.name)]){
  await unlink(path.join(directory,name)).catch(error=>{if(!absent(error))throw error;});
 }
 await rmdir(directory);
}

// 未指定正式來源。離線測試必須同時提供測試公鑰和獨立傳輸。
export function createReleaseDownload({
 root,currentVersion,publicKey,request,
 freeSpace=async folder=>{const {bavail,bsize}=await statfs(folder,{bigint:true});return bavail*bsize;},
 idleMs=60*1000,timeoutMs=3*60*60*1000,install,
}){
 let active;
 const failure=reason=>new UpdateVerificationError(`${reason}，目前仍是 ${currentVersion}，收件照常`);

 async function run(candidate,controller,publish){
  let ownsDirectory=false;
  let postHandoff=false;
  const directory=path.join(root,DOWNLOAD_DIRECTORY);
  const timeout=new AbortController();
  const signal=AbortSignal.any([controller.signal,timeout.signal]);
  // 慢速網路只要持續有進度就不中斷；停住一分鐘或總時間過長才放棄。
  const timer=setTimeout(()=>timeout.abort(),timeoutMs);
  const idle=setTimeout(()=>timeout.abort(),idleMs);
  timer.unref();
  idle.unref();
  try{
   const update=verifyReleaseManifest(candidate.manifest,currentVersion,publicKey);
   if(!update.available)throw new UpdateVerificationError(update.message);
   if(candidate.tag!==update.version&&candidate.tag!=='v'+update.version)throw failure('更新下載來源無法核對');
   publish({phase:'preparing'});
   await cleanReleaseDownload(root);
   signal.throwIfAborted();
   // 先為既有的收件與更新記錄留空間，再新增暫存檔。
   if(await freeSpace(root)<BigInt(update.size)+64n*1024n*1024n)throw failure('本機磁碟空間不足，無法下載更新');
   signal.throwIfAborted();
   await mkdir(directory,{mode:0o700});
   ownsDirectory=true;
   const partial=path.join(directory,PART);
   const target=path.join(directory,update.filename);
   const hash=createHash('sha256');
   let downloaded=0;
   publish({phase:'downloading',downloaded,total:update.size});
   await fetchReleaseResponse(releaseAssetUrl(candidate.tag,update.filename),{
    request,signal,asset:true,accept:'application/octet-stream',
   },async response=>{
    const length=response.headers.get('content-length');
    if(!response.body||(length!==null&&(!/^\d+$/.test(length)||Number(length)!==update.size)))throw failure('更新包大小不符');
    const file=await open(partial,'wx',0o600);
    try{
     for await(const chunk of response.body){
      signal.throwIfAborted();
      idle.refresh();
      downloaded+=chunk.byteLength;
      if(downloaded>update.size)throw failure('更新包大小超過宣告');
      await file.writeFile(chunk);
      hash.update(chunk);
      publish({phase:'downloading',downloaded,total:update.size});
     }
     await file.sync();
    }finally{await file.close();}
   });
   signal.throwIfAborted();
   clearTimeout(timer);
   clearTimeout(idle);
   active.cancellable=false;
   publish({phase:'verifying'});
   if(downloaded!==update.size)throw failure('更新包大小不符');
   if(hash.digest('hex')!==update.sha256)throw failure('更新包完整性核對失敗，SHA-256 不符');
   await rename(partial,target);
   const verified=await verifySignedUpdate(target,candidate.manifest,currentVersion,publicKey);
   if(!verified.available)throw new UpdateVerificationError(verified.message);
   publish({phase:'installing'});
   postHandoff=true;
   return await install(target,verified);
  }catch(error){
   if(error instanceof UpdateVerificationError||postHandoff)throw error;
   if(controller.signal.aborted)return {cancelled:true};
   if(timeout.signal.aborted)throw failure('下載更新逾時，請稍後再試');
   if(error.message==='RELEASE_REDIRECT')throw failure('下載轉到不允許的網站');
   if(error.code==='ENOSPC')throw failure('本機磁碟空間不足，無法下載更新');
   if(error.code)throw failure('無法準備或寫入更新暫存區，請確認本機權限與空間');
   throw failure('下載連線中斷或伺服器無法提供更新，請稍後再試');
  }finally{
   clearTimeout(timer);
   clearTimeout(idle);
   active.cancellable=false;
   if(ownsDirectory)await cleanReleaseDownload(root).catch(error=>{
    if(!absent(error))throw postHandoff
     ? Error('安裝已交接，更新暫存檔將在下次開啟後台時再清理')
     : failure('更新暫存檔暫時無法清除，下次開啟後台會再試');
   });
  }
 }

 return {
  start(candidate,publish){
   if(active)return active.task;
   if(!publicKey||!hasTestTransport(request))return Promise.reject(failure('發行更新未啟用'));
   if(!candidate)return Promise.reject(failure('這個版本的更新資訊已變更，請重新檢查'));
   const controller=new AbortController();
   active={controller,cancellable:true};
   active.task=run(candidate,controller,publish).finally(()=>{active=null;});
   return active.task;
  },
  cancel(){
   if(!active?.cancellable||active.controller.signal.aborted)return false;
   active.controller.abort();
   return true;
  },
  async shutdown(){
   this.cancel();
   // 原安裝流程會要求後台關閉。此時由獨立子程序接手執行與清理。
   if(active?.controller.signal.aborted)await active.task.catch(()=>{});
  },
 };
}
