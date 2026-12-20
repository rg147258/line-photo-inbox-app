import {mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPhotoService} from '../../photo-inbox/service.mjs';

export const privateStrings=['合成群組甲_PRIV14','合成人員乙_PRIV14','https://example.invalid/PRIV14','D:\\合成收件_PRIV14','合成訊息_PRIV14'];
export function searchPrivateStrings(serialized){
 const values=[];
 function visit(value){if(typeof value==='string')values.push(value);else if(value&&typeof value==='object')for(const child of Object.values(value))visit(child);}
 visit(JSON.parse(serialized));
 const count=(text,value)=>text.split(value).length-1;
 return privateStrings.map(value=>({value,rawMatches:count(serialized,value),escapedMatches:count(serialized,JSON.stringify(value).slice(1,-1)),decodedMatches:values.reduce((sum,text)=>sum+count(text,value),0)}));
}
const [group,user,url,root,message]=privateStrings;
export const cases=[
 {label:'正常代碼',error:'ENOENT',expected:'ENOENT',count:0},
 {label:'Windows 路徑含假群組',error:`ENOENT: ${root}\\${group}\\fixture.jpg`,expected:'OTHER_ERROR',count:1},
 {label:'網址',error:`DOWNLOAD_FAILED ${url}`,expected:'OTHER_ERROR',count:1},
 {label:'使用者名',error:`失敗 ${user}`,expected:'OTHER_ERROR',count:1},
 {label:'換行',error:`ENOENT\n${message}`,expected:'OTHER_ERROR',count:1},
 {label:'尾端換行',error:'ENOENT\n',expected:'OTHER_ERROR',count:1},
 {label:'超長字串',error:'A'.repeat(65)+message,expected:'OTHER_ERROR',count:1},
 {label:'空值',error:null,reply:'failed_or_unknown',expected:null,count:0},
 {label:'空字串',error:'',reply:'expired',expected:'OTHER_ERROR',count:1},
 {label:'未知但格式正確代碼',error:'FUTURE_SYNTHETIC_CODE',expected:'FUTURE_SYNTHETIC_CODE',count:0},
 {label:'未知小寫代碼',error:'unexpected_code',expected:'OTHER_ERROR',count:1},
 {label:'舊版資料庫原文及改存原因',error:`舊資料 ${user} ${url}`,destination:`改存 ${root}\\${group}`,expected:'OTHER_ERROR',count:2},
 {label:'浮水印已知前綴',error:'浮水印失敗:FONT_UNAVAILABLE',expected:'WATERMARK_FAILED_FONT_UNAVAILABLE',count:0},
 {label:'浮水印注入 safeCode',error:`浮水印失敗:ENOENT ${root} ${url}`,expected:'OTHER_ERROR',count:1},
 {label:'reply 自由 safeCode',error:'PROCESSING_FAILED',reply:`${user} ${url}`,expected:'PROCESSING_FAILED',count:1},
 {label:'正常改存',error:null,destination:'INVALID_SNAPSHOT_ROOT',expected:null,count:0}
];
export function fixture(){
 const root=mkdtempSync(path.join(tmpdir(),'pi-privacy-')),destination=path.join(root,'out');mkdirSync(destination);
 const service=createPhotoService({appData:path.join(root,'data'),destination,allowNetwork:false,line:{}});
 const db=service.core.db;
 cases.forEach((c,i)=>{
  const id=`synthetic-private-id-${i}`;
  db.prepare('INSERT INTO inbox_events(account,id,received,kind,status,error,reply_status) VALUES(?,?,?,?,?,?,?)').run('local',id,1806336000000+i,'image','failed',c.error,c.reply??'not_attempted');
  if(c.destination)db.prepare('INSERT INTO inbox_destination_changes VALUES(?,?,?,?,?)').run('local',id,destination,destination,c.destination);
 });
 return {service,root};
}
