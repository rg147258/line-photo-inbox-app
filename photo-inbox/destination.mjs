import {mkdirSync,statSync,writeFileSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {validateRoot} from './naming.mjs';

export const DESTINATION_RECHECK_MS=15000;
const destinationErrors=new Set(['ENOSPC','EACCES','EPERM','EROFS','ENOENT','ENOTDIR','EEXIST','EIO','ENODEV','ENXIO','ENETUNREACH','EHOSTUNREACH','ETIMEDOUT','ECONNRESET','ENOTCONN','EBUSY']);
export const isDestinationWriteError=error=>destinationErrors.has(error.code);

export function destinationFailure(error){
 const code=error.code||error.safeCode||'UNKNOWN';
 const reason=['ENOENT','ENODEV','ENXIO','ENETUNREACH','EHOSTUNREACH'].includes(code)?'磁碟或網路位置未連接':
  ['EACCES','EPERM','EROFS'].includes(code)?'沒有寫入權限':
  ['EEXIST','ENOTDIR','DESTINATION_UNAVAILABLE'].includes(code)?'這個路徑是檔案不是資料夾':`請檢查磁碟與資料夾（錯誤碼：${/^[A-Z0-9_]+$/.test(code)?code:'UNKNOWN'}）`;
 return '存檔位置目前無法使用：'+reason;
}
export function inspectDestination(root,{create=false,probe:writeProbe=true}={}){
 try{validateRoot(root);}catch(error){return error.message;}
 let probe;
 try{
  if(create)mkdirSync(root,{recursive:true});
  if(!statSync(root).isDirectory())throw Object.assign(Error(),{code:'ENOTDIR'});
  if(!writeProbe)return null;
  probe=path.join(root,'.photo-inbox-check-'+randomUUID());
  writeFileSync(probe,'check',{flag:'wx',flush:true});unlinkSync(probe);probe=null;
  return null;
 }catch(error){return destinationFailure(error);}
 finally{if(probe)try{unlinkSync(probe);}catch{/* Preserve the original IO error. */}}
}
