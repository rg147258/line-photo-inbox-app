import {DatabaseSync} from 'node:sqlite';
import {drawingEntryData,drawingDisabledReply} from './rich-menu.mjs';
import {mkdirSync, statSync, readdirSync, existsSync, readFileSync, copyFileSync, constants, writeFileSync, unlinkSync, renameSync, openSync,fsyncSync,closeSync,readSync,writeSync,truncateSync} from 'node:fs';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createSettings} from './settings.mjs';
import {buildPaths, nextSequence, validateRoot} from './naming.mjs';
import {renderWatermark} from './watermark.mjs';
import {inspectDestination,destinationFailure,isDestinationWriteError,DESTINATION_RECHECK_MS} from './destination.mjs';

const GB=1024**3;
export const MAX_MEDIA_BYTES=GB-65536;
export const MAX_IMAGE_PIXELS=200_000_000;
const clone=value=>JSON.parse(JSON.stringify(value));
const anonymous=id=>'匿名_'+createHash('sha256').update(id).digest('hex').slice(0,10);
const supported=new Set(['text','image','file','video']);
function bytesIn(folder){return readdirSync(folder,{withFileTypes:true}).reduce((n,e)=>n+(e.isDirectory()?bytesIn(path.join(folder,e.name)):statSync(path.join(folder,e.name)).size),0);}
function webpHeader(header,size){
 // RIFF WEBP starts with a lossy, lossless or extended canvas header. Use
 // bounded reads only, before either decoding or allocating an image.
 if(header.length<25||header.toString('latin1',0,4)!=='RIFF'||header.toString('latin1',8,12)!=='WEBP')return null;
 const type=header.toString('latin1',12,16),length=header.readUInt32LE(16);
 if(header.readUInt32LE(4)+8!==size||20+length+(length%2)>size)return null;
 if(type==='VP8X'&&length===10&&header.length>=30)return {format:'webp',width:1+header.readUIntLE(24,3),height:1+header.readUIntLE(27,3)};
 if(type==='VP8L'&&length>=5&&header[20]===0x2f){
  const bits=header.readUInt32LE(21);
  return {format:'webp',width:1+(bits&0x3fff),height:1+((bits>>>14)&0x3fff)};
 }
 if(type==='VP8 '&&length>=10&&header.length>=30&&header.readUIntBE(23,3)===0x9d012a){
  return {format:'webp',width:header.readUInt16LE(26)&0x3fff,height:header.readUInt16LE(28)&0x3fff};
 }
 return null;
}
function imageHeader(file){
 const fd=openSync(file,'r'),size=statSync(file).size;
 const readAt=(position,length)=>{const bytes=Buffer.alloc(Math.min(length,Math.max(0,size-position))),read=readSync(fd,bytes,0,bytes.length,position);return bytes.subarray(0,read);};
 try{
  const header=readAt(0,30);
  if(header.length>=24&&header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){
   const format=header.readUInt32BE(8)===13&&header.toString('latin1',12,16)==='IHDR'?'png':null;
   return {format,width:header.readUInt32BE(16),height:header.readUInt32BE(20)};
  }
  if(header.length<2||header[0]!==0xff||header[1]!==0xd8)return webpHeader(header,size);
  const sof=new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);let position=2;
  while(position+1<size){
   const block=readAt(position,65536);let index=block.indexOf(0xff);if(index<0){position+=block.length;continue;}position+=index;
   const pair=readAt(position,2);if(pair.length<2)break;const marker=pair[1];
   if(marker===0xff){position++;continue;}if(marker===0x00){position+=2;continue;}position+=2;
   if(marker===0xd8||marker===0xd9||marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
   const lengthBytes=readAt(position,2);if(lengthBytes.length<2)break;const length=lengthBytes.readUInt16BE(0);if(length<2||position+length>size)break;
   if(sof.has(marker)&&length>=7){const dimensions=readAt(position+3,4);if(dimensions.length<4)break;return {format:'jpeg',height:dimensions.readUInt16BE(0),width:dimensions.readUInt16BE(2)};}
   position+=length;
  }
  return null;
 }finally{closeSync(fd);}
}
function errorCode(error){
 if(isDestinationWriteError(error))return error.code;
 if(error.safeCode)return error.safeCode;
 if(/字型/.test(error.message))return 'FONT_UNAVAILABLE';
 if(/額度/.test(error.message))return 'STAGING_LIMIT';
 if(/逾時/.test(error.message))return 'RENDER_TIMEOUT';
 if(/圖片|FromFile|參數無效|Parameter is not valid/i.test(error.message))return 'IMAGE_FORMAT_UNSUPPORTED';
 return 'PROCESSING_FAILED';
}
function flushFile(file){const fd=openSync(file,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}}
function safeError(code){return Object.assign(new Error(code),{safeCode:code});}
function rangeHash(file,start,length){
 const fd=openSync(file,'r');try{const bytes=Buffer.alloc(length);let offset=0;while(offset<length){const read=readSync(fd,bytes,offset,length-offset,start+offset);if(!read)throw safeError('TEXT_APPEND_SIZE_MISMATCH');offset+=read;}return createHash('sha256').update(bytes).digest('hex');}finally{closeSync(fd);}
}
function textLine(received,senderName,text){
 const date=new Date(received+8*3600000);if(!Number.isFinite(date.valueOf()))throw Error('收到時間不正確');
 const time=date.toISOString().slice(11,19),content=String(text).replace(/\r\n|\r|\n/g,'\n    ');
 return `${time} ${senderName}：${content}\n`;
}

/** Local API only: never expose this object to the public webhook server. */
export function createPhotoInbox({appData,destination,allowInvalidDestination=false,accountId='local',line,publisher,now=Date.now,renderer=renderWatermark,quotaBytes=GB,storageProbe,textAppendFault,assertReceipt,drawingEnabled=()=>false}={}){
 if(!appData||(!destination&&!allowInvalidDestination)||!line)throw Error('缺少本機資料目錄、目的地或 LINE adapter');
 if(appData.startsWith('\\\\')||!Number.isSafeInteger(quotaBytes)||quotaBytes>GB||quotaBytes<65536)throw Error('SQLite 必須位於本機資料目錄，暫存上限不得超過 1 GB');
 mkdirSync(appData,{recursive:true});const staging=path.join(appData,'staging');mkdirSync(staging,{recursive:true});
 const dbFile=path.join(appData,'photo-inbox.sqlite'),db=new DatabaseSync(dbFile);
 db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;

 CREATE TABLE IF NOT EXISTS inbox_people(account TEXT, id TEXT, name TEXT, state TEXT, PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS inbox_groups(account TEXT,id TEXT,name TEXT,enabled INTEGER,joined INTEGER,notice TEXT,PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS inbox_events(account TEXT,id TEXT,received INTEGER,event_time INTEGER,kind TEXT,source TEXT,sender TEXT,message_id TEXT,body TEXT,snapshot TEXT,mode INTEGER,status TEXT,error TEXT,original_path TEXT,watermark_path TEXT,reply_status TEXT,reason TEXT,PRIMARY KEY(account,id));
 CREATE TABLE IF NOT EXISTS inbox_replies(account TEXT,token_hash TEXT,status TEXT,PRIMARY KEY(account,token_hash));
 CREATE TABLE IF NOT EXISTS inbox_files(account TEXT,event_id TEXT,paths TEXT,sha TEXT,PRIMARY KEY(account,event_id));
 CREATE TABLE IF NOT EXISTS inbox_text_appends(account TEXT,event_id TEXT,file_path TEXT,start_offset INTEGER,end_offset INTEGER,line_sha TEXT,PRIMARY KEY(account,event_id));
 CREATE TABLE IF NOT EXISTS inbox_modes(account TEXT,user_id TEXT,start INTEGER,expires INTEGER,remaining INTEGER,snapshot TEXT,PRIMARY KEY(account,user_id)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS inbox_mode_assignments(account TEXT,event_id TEXT,user_id TEXT,mode_start INTEGER,state TEXT,PRIMARY KEY(account,event_id)) WITHOUT ROWID;`);
 db.exec('CREATE TABLE IF NOT EXISTS inbox_saved_times(account TEXT,id TEXT,saved INTEGER,PRIMARY KEY(account,id));');
 db.exec('CREATE TABLE IF NOT EXISTS inbox_destination_changes(account TEXT,id TEXT,original_root TEXT,actual_root TEXT,reason TEXT,PRIMARY KEY(account,id));');
 db.exec('CREATE INDEX IF NOT EXISTS inbox_events_account_received ON inbox_events(account,received DESC);');
 // Older desktops recorded a planned watermark filename even when no image was
 // generated. Preserve originals and clear only this invalid derived index.
 db.prepare('UPDATE inbox_events SET watermark_path=NULL WHERE account=? AND (mode=0 OR status=?)').run(accountId,'watermark_failed');
 const pageSize=db.prepare('PRAGMA page_size').get().page_size;
 db.exec(`PRAGMA max_page_count=${Math.floor((quotaBytes-32768)/pageSize)}`);
 const databaseFiles=[dbFile,dbFile+'-journal',dbFile+'-wal',dbFile+'-shm'];
 const sizeOf=file=>{try{return statSync(file).size;}catch{return 0;}};
 const databaseNames=new Set(databaseFiles.map(file=>path.basename(file)));
 const otherUsage=()=>readdirSync(appData,{withFileTypes:true}).reduce((sum,entry)=>sum+(entry.isFile()&&!databaseNames.has(entry.name)?sizeOf(path.join(appData,entry.name)):0),0);
 let databaseBytes=databaseFiles.reduce((sum,file)=>sum+sizeOf(file),0),stagingBytes=bytesIn(staging),lastUsageCorrection=now();
 function syncDatabaseUsage(){databaseBytes=databaseFiles.reduce((sum,file)=>sum+sizeOf(file),0);}
 function correctUsage(){if(now()-lastUsageCorrection>=300000){stagingBytes=bytesIn(staging);lastUsageCorrection=now();}syncDatabaseUsage();return databaseBytes+stagingBytes+otherUsage();}
 function removeStaged(file){if(!existsSync(file))return;const size=sizeOf(file);unlinkSync(file);stagingBytes=Math.max(0,stagingBytes-size);}
 const rawSettings=createSettings(db,{destination,allowInvalidDestination});
 const writes=new Set(['updateGlobal','saveTemplate','cloneTemplate','deleteTemplate','setDefault','updatePreferences','resetPreferences','importTemplate']);
 const settings=Object.fromEntries(Object.entries(rawSettings).map(([key,fn])=>[key,(...args)=>{
  if(writes.has(key)&&correctUsage()+Buffer.byteLength(JSON.stringify(args))*3>=quotaBytes-65536)throw stagingLimit();
  if(key==='updateGlobal'&&args[0]?.destination!==undefined)assertReceipt?.(args[0].destination);
  const result=fn(...args);syncDatabaseUsage();return result;
 }]));
 const tokens=new Map();const startedAt=now();let working=null,destinationIssue=null,lastDestinationCheck=now(),quotaBlockedAt=null;
 function stagingLimit(){quotaBlockedAt=correctUsage();return safeError('STAGING_LIMIT');}
 function receiving(){return {paused:!!destinationIssue,error:destinationIssue};}
 function receiptDestination(snapshot,id){
  const change=id&&db.prepare('SELECT actual_root FROM inbox_destination_changes WHERE account=? AND id=?').get(accountId,id);
  if(change)return change.actual_root;
  // Only format validation permits fallback. IO failure must retain the snapshot.
  try{return validateRoot(snapshot.destination);}catch{return validateRoot(settings.getGlobal().destination);}
 }
 function checkedDestination(root,options){
  try{assertReceipt?.(root);}catch{return '存檔位置與受保護目錄重疊或無法核對，已暫停收件';}
  return inspectDestination(root,options);
 }
 function checkDestination(){
  lastDestinationCheck=now();
  destinationIssue=checkedDestination(settings.getGlobal().destination);
  if(!destinationIssue)for(const row of db.prepare("SELECT id,snapshot FROM inbox_events WHERE account=? AND status='pending' AND snapshot IS NOT NULL").all(accountId)){
   let root;try{root=receiptDestination(JSON.parse(row.snapshot),row.id);}catch(error){destinationIssue=error.message;break;}
   const issue=checkedDestination(root);if(issue){destinationIssue=issue;break;}
  }
  // Explicit/automatic recovery may release an overflow latch after an oversized
  // stream was discarded, even when no completed attachment remained to drain.
  if(!destinationIssue&&quotaBlockedAt!==null&&correctUsage()<quotaBytes-65536)quotaBlockedAt=null;
  return {paused:!!destinationIssue,error:destinationIssue};
 }
 db.prepare("UPDATE inbox_events SET status='pending',reason='RESTART_RECOVERY' WHERE account=? AND status='processing'").run(accountId);
 destinationIssue=checkedDestination(settings.getGlobal().destination,{create:!db.prepare("SELECT 1 FROM inbox_events WHERE account=? AND status='pending' LIMIT 1").get(accountId)});
 const getUser=id=>db.prepare('SELECT * FROM inbox_people WHERE account=? AND id=?').get(accountId,id);
 const getGroup=id=>db.prepare('SELECT * FROM inbox_groups WHERE account=? AND id=?').get(accountId,id);
 function currentMode(id,{includeInactive=false}={}){
  const row=db.prepare('SELECT * FROM inbox_modes WHERE account=? AND user_id=?').get(accountId,id);
  if(!row||(!includeInactive&&(now()<row.start||now()>=row.expires||row.remaining===0)))return null;
  return {...row,snapshot:JSON.parse(row.snapshot)};
 }
 function settleMode(eventId,success){
  const assignment=db.prepare('SELECT * FROM inbox_mode_assignments WHERE account=? AND event_id=?').get(accountId,eventId);if(!assignment)return;
  db.exec('BEGIN IMMEDIATE');try{
   if(success&&assignment.state==='returned')db.prepare('UPDATE inbox_modes SET remaining=CASE WHEN remaining IS NULL THEN NULL WHEN remaining>0 THEN remaining-1 ELSE remaining END WHERE account=? AND user_id=? AND start=?').run(accountId,assignment.user_id,assignment.mode_start);
   if(!success&&assignment.state==='reserved')db.prepare('UPDATE inbox_modes SET remaining=CASE WHEN remaining IS NULL THEN NULL ELSE remaining+1 END WHERE account=? AND user_id=? AND start=?').run(accountId,assignment.user_id,assignment.mode_start);
   db.prepare('UPDATE inbox_mode_assignments SET state=? WHERE account=? AND event_id=?').run(success?'consumed':'returned',accountId,eventId);db.exec('COMMIT');syncDatabaseUsage();
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 const refreshing=new Map();
 function rememberMode(id,mode){
  db.exec('CREATE TABLE IF NOT EXISTS inbox_name_modes(account TEXT,id TEXT,mode TEXT,PRIMARY KEY(account,id)) WITHOUT ROWID');
  db.prepare('INSERT OR REPLACE INTO inbox_name_modes VALUES(?,?,?)').run(accountId,id,mode);
 }
 let closed=false;
 function nameMode(id){
  const stored=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inbox_name_modes'").get()&&db.prepare('SELECT mode FROM inbox_name_modes WHERE account=? AND id=?').get(accountId,id);
  return stored?.mode??(getUser(id)?.name&&getUser(id).name!==anonymous(id)?'custom':'line');
 }
 function refreshName(id){
  if(closed||!line?.profile||!getUser(id)||getUser(id).state==='disabled'||nameMode(id)!=='line')return;
  if(refreshing.has(id))return refreshing.get(id);
  const task=Promise.resolve().then(()=>line.profile(id)).then(profile=>{
   if(closed||typeof profile?.displayName!=='string'||getUser(id)?.state==='disabled'||nameMode(id)!=='line')return;
   const value=Array.from(profile.displayName.trim()).slice(0,80).join('');
   if(value)rememberMode(id,'line');
   if(value)db.prepare('UPDATE inbox_people SET name=? WHERE account=? AND id=?').run(value,accountId,id);
  }).catch(()=>{}).finally(()=>refreshing.delete(id));
  refreshing.set(id,task);return task;
 }
 function setUser(id,{name,state='approved',nameMode:choice}){
  const mode=choice??(name?'custom':nameMode(id));
  if(!['line','custom'].includes(mode))throw Error('使用者名稱模式不正確');
  if(choice==='custom'&&!name?.trim())throw Error('請填入自訂名稱');
  if(choice==='line')name=undefined;
  if(!['pending','approved','disabled'].includes(state)||typeof id!=='string'||!id)throw Error('使用者設定錯誤');
  db.prepare('INSERT INTO inbox_people VALUES(?,?,?,?) ON CONFLICT(account,id) DO UPDATE SET name=excluded.name,state=excluded.state').run(accountId,id,name||getUser(id)?.name||anonymous(id),state);
  if(choice||name)rememberMode(id,mode);
  if(state!=='approved')db.prepare('DELETE FROM inbox_modes WHERE account=? AND user_id=?').run(accountId,id);syncDatabaseUsage();return getUser(id);
 }
 function setGroup(id,{name,enabled=false}){
  if(typeof id!=='string'||!id)throw Error('群組設定錯誤');
  db.prepare("INSERT INTO inbox_groups VALUES(?,?,?, ?,0,'not_joined') ON CONFLICT(account,id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled").run(accountId,id,name||getGroup(id)?.name||anonymous(id),enabled?1:0);return getGroup(id);
 }
 function ingest(events,destinationAccount){
  if(quotaBlockedAt!==null&&correctUsage()<quotaBlockedAt)quotaBlockedAt=null;
  if(destinationAccount&&destinationAccount!==accountId)throw Error('官方帳號不符');
  if(!Array.isArray(events))throw Error('events 必須是陣列');
  const newTokens=[],names=new Set();let accepted=0;
  db.exec('BEGIN IMMEDIATE');
  try{
   for(const event of events){
    const id=event.webhookEventId;if(typeof id!=='string'||!id||id.length>200)throw Error('缺少可靠事件識別');
    if(db.prepare('SELECT 1 FROM inbox_events WHERE account=? AND id=?').get(accountId,id))continue;
    if(correctUsage()+Buffer.byteLength(JSON.stringify(event))*3>=quotaBytes-65536)throw stagingLimit();
    const received=now(),isUser=event.source?.type==='user',isGroup=event.source?.type==='group';
    if(!isUser&&!isGroup)continue;
    const source=isUser?event.source.userId:event.source.groupId,sender=event.source.userId||source;
    if(typeof source!=='string'||!source||source.length>200||typeof sender!=='string')throw Error('來源識別錯誤');
    let kind=event.type,body=null,snapshot=null,inMode=false,status='pending',error=null,reason='';
    if(isUser&&!getUser(source))setUser(source,{state:'pending'});
    if(isUser&&['message','postback','follow'].includes(event.type))names.add(source);
    if(isGroup&&!getGroup(source))setGroup(source,{});
    if(isGroup&&kind==='join'){
     db.prepare("UPDATE inbox_groups SET joined=1,enabled=0,notice='pending' WHERE account=? AND id=?").run(accountId,source);
     body={type:'join'};
    }else if(isGroup&&kind==='leave'){
     db.prepare("UPDATE inbox_groups SET joined=0,enabled=0 WHERE account=? AND id=?").run(accountId,source);status='ignored';
    }else if(isUser&&kind==='postback'&&event.postback?.data===drawingEntryData&&!drawingEnabled()){
     body={type:'postback',data:drawingEntryData};
    }else if(isUser&&getUser(source).state!=='approved'){
     status='rejected';reason='NOT_APPROVED';
    }else if(isGroup&&(!getGroup(source).joined||!getGroup(source).enabled)){
     status='rejected';reason='GROUP_DISABLED';
    }else if(kind==='postback'&&isUser){
     body={type:'postback',data:String(event.postback?.data||'')};
     if(body.data==='photo:start'){
      snapshot=settings.resolveSnapshot(accountId,source);
      if(!snapshot.template){body.startDenied=true;}
      else{const duration=snapshot.mode.minutes==='next'?30:snapshot.mode.minutes;
       db.prepare('INSERT INTO inbox_modes VALUES(?,?,?,?,?,?) ON CONFLICT(account,user_id) DO UPDATE SET start=excluded.start,expires=excluded.expires,remaining=excluded.remaining,snapshot=excluded.snapshot').run(accountId,source,received,received+duration*60000,snapshot.mode.minutes==='next'?1:snapshot.mode.count,JSON.stringify(snapshot));}
     }else if(body.data.startsWith('{')){
      try{const action=JSON.parse(body.data);
       if(action.action==='template')settings.updatePreferences(accountId,source,{templateId:action.templateId});
       else if(action.action==='value')settings.updatePreferences(accountId,source,{values:{[action.field]:action.value}});
       else if(action.action==='toggle')settings.updatePreferences(accountId,source,{enabled:{[action.field]:action.enabled}});
       else if(action.action==='mode')settings.updatePreferences(accountId,source,{mode:action.mode});
       else if(action.action==='reset')settings.resetPreferences(accountId,source);
       else if(action.action!=='list')throw Error('unknown action');
       body.result='設定成功';
      }catch{body.result='設定失敗：選項已失效或未獲允許。';}
     }
    }else if(kind==='message'&&supported.has(event.message?.type)){
     kind=event.message.type;
     if(kind!=='text'&&(quotaBlockedAt!==null||correctUsage()>=quotaBytes-65536))throw stagingLimit();
     body={type:kind,id:String(event.message.id||''),...(kind==='text'?{text:String(event.message.text||'')}:{fileName:event.message.fileName,fileSize:event.message.fileSize,contentProvider:event.message.contentProvider})};
     snapshot=settings.resolveSnapshot(accountId,sender);
     if(isGroup)snapshot={...snapshot,template:null};
     if(isUser&&kind==='image'&&status==='pending'){
      const mode=currentMode(source,{includeInactive:true});
      const uncertain=event.deliveryContext?.isRedelivery||!Number.isFinite(Number(event.timestamp))||Number(event.timestamp)<startedAt;
      if(mode&&received>=mode.start&&received<mode.expires&&mode.remaining!==0&&!uncertain){
       inMode=true;snapshot={...snapshot,...clone(mode.snapshot),destination:snapshot.destination,naming:snapshot.naming};
       db.prepare("INSERT INTO inbox_mode_assignments VALUES(?,?,?,?, 'reserved')").run(accountId,id,source,mode.start);
       db.prepare('UPDATE inbox_modes SET remaining=CASE WHEN remaining IS NULL THEN NULL ELSE remaining-1 END WHERE account=? AND user_id=? AND start=?').run(accountId,source,mode.start);
      }else reason=uncertain?'LATE_OR_REDELIVERED_WITHOUT_KNOWN_RECEIPT':mode&&received>=mode.expires?'MODE_EXPIRED':'OUTSIDE_MODE';
     }
    }else{status='ignored';}
    if(snapshot)snapshot={...snapshot,followLineName:isUser&&nameMode(sender)==='line',senderName:getUser(sender)?.name||anonymous(sender),groupName:isGroup?getGroup(source)?.name:null};
    if(correctUsage()+Buffer.byteLength(JSON.stringify({body,snapshot}))*3>=quotaBytes-65536)throw stagingLimit();
    // Rejected events retain only identity/dedup metadata, never message content or reply tokens.
    db.prepare('INSERT INTO inbox_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?)').run(accountId,id,received,Number(event.timestamp)||null,kind,source,sender,status==='rejected'?null:event.message?.id||null,body?JSON.stringify(body):null,snapshot?JSON.stringify(snapshot):null,inMode?1:0,status,error,'not_attempted',reason);
    if(body&&event.replyToken&&status==='pending'){newTokens.push([id,event.replyToken]);}
    accepted++;
   }
   db.exec('COMMIT');syncDatabaseUsage();for(const [id,token] of newTokens)tokens.set(id,token);for(const id of names)void refreshName(id);return {accepted};
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 async function reply(row,messages){
  const token=tokens.get(row.id);tokens.delete(row.id);
  let state='missing_token';
  if(token&&now()-row.received>=60000)state='expired';
  else if(token){
   const hash=createHash('sha256').update(token).digest('hex');
   const inserted=db.prepare("INSERT OR IGNORE INTO inbox_replies VALUES(?,?,'attempted')").run(accountId,hash);
   if(!inserted.changes)state='already_used';
   else{state='unknown';try{await line.reply(token,messages);state='sent';}catch(error){state=error.safeCode||'failed_or_unknown';}db.prepare('UPDATE inbox_replies SET status=? WHERE account=? AND token_hash=?').run(state,accountId,hash);}
  }
  db.prepare('UPDATE inbox_events SET reply_status=? WHERE account=? AND id=?').run(state,accountId,row.id);return state;
 }
 async function download(row,message){
  const target=path.join(staging,createHash('sha256').update(accountId+row.id).digest('hex')+'.part');
  const complete=target+'.ready';
  if(existsSync(complete))return complete;
  if(existsSync(target))removeStaged(target); // An interrupted .part is never a complete download.
  if(message.contentProvider?.type&&message.contentProvider.type!=='line')throw safeError('EXTERNAL_MEDIA_UNSUPPORTED');
  let response;try{response=await line.download(message);}catch(error){throw safeError([404,410].includes(error.status)?'MEDIA_EXPIRED':error.code==='LINE_RESULT_UNKNOWN'?'DOWNLOAD_RESULT_UNKNOWN':'DOWNLOAD_FAILED');}
  if(!response.ok)throw safeError(response.status===404||response.status===410?'MEDIA_EXPIRED':'DOWNLOAD_HTTP_FAILED');
  if(!response.body)throw safeError('EMPTY_MEDIA');
  const expected=response.headers?.get?.('content-length');
  const handle=await open(target,'wx');let size=0;
  try{for await(const chunk of response.body){if(correctUsage()+chunk.length>quotaBytes-65536)throw stagingLimit();await handle.writeFile(chunk);size+=chunk.length;stagingBytes+=chunk.length;}if(!size)throw safeError('EMPTY_MEDIA');if(expected!==null&&expected!==undefined&&(!/^\d+$/.test(expected)||Number(expected)!==size))throw safeError('INCOMPLETE_MEDIA');}
  catch(error){await handle.close();removeStaged(target);if(error.safeCode==='STAGING_LIMIT')quotaBlockedAt=correctUsage();throw error;}await handle.sync();await handle.close();
  renameSync(target,complete);return complete;
 }
 function validateAttachment(body,file){
  if(body.type!=='image')return;
  const image=imageHeader(file);
  if(image&&(!image.width||!image.height||image.width>Math.floor(MAX_IMAGE_PIXELS/image.height)))throw safeError('IMAGE_PIXEL_LIMIT');
  return image?.format;
 }
 const plainFailure=code=>code==='IMAGE_PIXEL_LIMIT'?`照片超過 ${MAX_IMAGE_PIXELS.toLocaleString('zh-TW')} 像素上限，為避免解碼耗盡記憶體而未存檔。`:null;
 async function processRow(row,stagedMedia){
  const body=JSON.parse(row.body||'null');
  if(body?.type==='join'){
   const state=await reply(row,[{type:'text',text:'本群組的訊息與檔案會被存檔；目前停用，待管理者確認同意後啟用。'}]);
   db.prepare('UPDATE inbox_groups SET notice=? WHERE account=? AND id=?').run(state,accountId,row.source);
   db.prepare("UPDATE inbox_events SET status='done' WHERE account=? AND id=?").run(accountId,row.id);return;
  }
  if(body?.type==='postback'){
   if(body.data==='photo:start')await reply(row,body.startDenied?[{type:'text',text:'拍照模式未啟動：目前沒有可使用的開放樣板。'}]:[{type:'text',text:'拍照模式已啟動。模式中相簿／轉傳照片也會加浮水印，無法可靠辨識是否剛拍。',quickReply:{items:[{type:'action',action:{type:'camera',label:'開啟相機'}}]}}]);
   else if(body.data==='watermark:settings'||body.data.includes('"list"')){
    const options=settings.listTemplates({openOnly:true});let page=0;try{page=JSON.parse(body.data).page||0;}catch{}
    const items=options.slice(page*6,page*6+6).map(t=>({type:'action',action:{type:'postback',label:t.name.slice(0,20),data:JSON.stringify({action:'template',templateId:t.id})}}));
    if(page>0)items.push({type:'action',action:{type:'postback',label:'上一頁',data:JSON.stringify({action:'list',page:page-1})}});
    if((page+1)*6<options.length)items.push({type:'action',action:{type:'postback',label:'更多',data:JSON.stringify({action:'list',page:page+1})}});
    const current=settings.resolveSnapshot(accountId,row.source);
    await reply(row,[{type:'text',text:`目前樣板：${current.template?.name||'沒有開放樣板'}\n模式：${current.mode.minutes} 分鐘／${current.mode.count??'不限'} 張\n${(current.template?.fields||[]).filter(f=>!['logo','sender'].includes(f.id)).map(f=>f.label+'：'+current.values[f.id]).join('\n')}`,quickReply:{items}}]);
   }else if(body.data===drawingEntryData)await reply(row,[{type:'text',text:drawingDisabledReply}]);
   else if(body.data==='help'){
    const help='按拍傳照片啟動模式，再按開啟相機。收到時間不代表拍攝時間；模式中轉傳與相簿照片也會加印。圖片連結 24 小時失效。連線不保證 24 小時不中斷。';
    const drawingHelp=drawingEnabled()?'\n在 LINE 一對一按「查圖面」或輸入「查圖面」，即可查詢已開放的圖面。':'';
    await reply(row,[{type:'text',text:help+drawingHelp}]);
   }
   else await reply(row,[{type:'text',text:body.result||'設定失敗：不支援的選項。'}]);
   db.prepare("UPDATE inbox_events SET status='done' WHERE account=? AND id=?").run(accountId,row.id);return;
  }
  const snapshot=JSON.parse(row.snapshot);const sourceGroup=getGroup(row.source);let senderName=snapshot.senderName||anonymous(row.sender),photographerName=anonymous(row.sender);
  if(snapshot.followLineName){
   await refreshing.get(row.sender);
   if(nameMode(row.sender)==='line')senderName=getUser(row.sender)?.name||senderName;
   photographerName=senderName;
  }else{
   try{const profile=await line.profile?.(row.sender);if(profile?.displayName)photographerName=profile.displayName;}catch{/* stable anonymous fallback */}
  }
  // Validate the configured root without recreating an unplugged destination.
  const actualRoot=receiptDestination(snapshot,row.id);
  assertReceipt?.(actualRoot);
  if(!statSync(actualRoot).isDirectory())throw safeError('DESTINATION_UNAVAILABLE');
  await storageProbe?.(actualRoot);
  if(actualRoot!==snapshot.destination)db.prepare('INSERT OR IGNORE INTO inbox_destination_changes VALUES(?,?,?,?,?)').run(accountId,row.id,snapshot.destination,actualRoot,'INVALID_SNAPSHOT_ROOT');
  const planned=db.prepare('SELECT * FROM inbox_files WHERE account=? AND event_id=?').get(accountId,row.id);
  // The queue already has a complete .ready file. Recheck it after the
  // destination probe and choose the extension before persisting a new plan.
  // Existing plans (including legacy .jpg) remain authoritative on retry.
  const imageFormat=stagedMedia?validateAttachment(body,stagedMedia):undefined;
  const sequence=planned?null:nextSequence(db,accountId);
  const filePaths=planned?JSON.parse(planned.paths):buildPaths({root:actualRoot,event:{webhookEventId:row.id,source:sourceGroup?{type:'group',groupId:row.source,userId:row.sender}:{type:'user',userId:row.source},message:body},senderName,groupName:snapshot.groupName,receivedAt:row.received,sequence,config:snapshot.naming,imageFormat});
  if(!planned){
   if(body.type==='image')filePaths.imageFormat=imageFormat??'unknown';
   db.prepare('INSERT INTO inbox_files VALUES(?,?,?,NULL)').run(accountId,row.id,JSON.stringify(filePaths));
  }
  // Recheck stored plans and child paths, including after asynchronous I/O.
  function checkPlan(){
   if(!assertReceipt)return;
   for(const file of [filePaths.directory,filePaths.originalPath,filePaths.watermarkPath]){
    if(!file)continue;
    const relative=path.relative(actualRoot,file);
    if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw safeError('DESTINATION_UNAVAILABLE');
    assertReceipt(file);
   }
  }
  function publishReceiptFile(source,temporary,target){
   checkPlan();
   assertReceipt?.(temporary);
   // A rejected write never owns a pre-existing .part file. In D mode use
   // exclusive creation and recheck the same file before any cleanup.
   let owned=null,renamed=false;
   try{
    copyFileSync(source,temporary,assertReceipt?constants.COPYFILE_EXCL:0);
    if(assertReceipt)owned=statSync(temporary,{bigint:true});
    flushFile(temporary);
    checkPlan();
    if(existsSync(target))throw safeError('EXISTING_FILE_MISMATCH');
    renameSync(temporary,target);renamed=true;
   }finally{
    if(!renamed&&existsSync(temporary)){
     if(!assertReceipt)unlinkSync(temporary);
     else if(owned){
      assertReceipt(temporary);
      const now=statSync(temporary,{bigint:true});
      if(owned.dev===now.dev&&owned.ino===now.ino&&owned.birthtimeNs===now.birthtimeNs)unlinkSync(temporary);
     }
    }
   }
  }
  checkPlan();
  mkdirSync(filePaths.directory,{recursive:true});
  checkPlan();
  if(body.type==='text'&&!row.original_path){
   const bytes=Buffer.from(textLine(row.received,senderName,body.text),'utf8');
    if(correctUsage()+bytes.length>quotaBytes-65536)throw stagingLimit();
   let append=db.prepare('SELECT * FROM inbox_text_appends WHERE account=? AND event_id=?').get(accountId,row.id);
   if(!append){
    const start=existsSync(filePaths.originalPath)?statSync(filePaths.originalPath).size:0;
    db.prepare('INSERT INTO inbox_text_appends VALUES(?,?,?,?,?,?)').run(accountId,row.id,filePaths.originalPath,start,start+bytes.length,createHash('sha256').update(bytes).digest('hex'));
    append=db.prepare('SELECT * FROM inbox_text_appends WHERE account=? AND event_id=?').get(accountId,row.id);
   }
   if(append.file_path!==filePaths.originalPath||append.line_sha!==createHash('sha256').update(bytes).digest('hex')||append.end_offset-append.start_offset!==bytes.length)throw safeError('TEXT_APPEND_PLAN_MISMATCH');
   await textAppendFault?.({phase:'after-plan',eventId:row.id,filePath:filePaths.originalPath,startOffset:append.start_offset,endOffset:append.end_offset,bytes});
   checkPlan();
   let size=existsSync(filePaths.originalPath)?statSync(filePaths.originalPath).size:0;
   if(size<append.start_offset||size>append.end_offset)throw safeError('TEXT_APPEND_SIZE_MISMATCH');
   if(size===append.end_offset&&rangeHash(filePaths.originalPath,append.start_offset,bytes.length)!==append.line_sha){
    truncateSync(filePaths.originalPath,append.start_offset);flushFile(filePaths.originalPath);size=append.start_offset;
   }else if(size>append.start_offset&&size<append.end_offset){
    truncateSync(filePaths.originalPath,append.start_offset);flushFile(filePaths.originalPath);size=append.start_offset;
   }
   if(size===append.start_offset){
    const fd=openSync(filePaths.originalPath,'a');
    try{let offset=0;while(offset<bytes.length)offset+=writeSync(fd,bytes,offset,bytes.length-offset);fsyncSync(fd);}finally{closeSync(fd);}
   }
   await textAppendFault?.({phase:'after-sync',eventId:row.id,filePath:filePaths.originalPath,startOffset:append.start_offset,endOffset:append.end_offset,bytes});
   if(statSync(filePaths.originalPath).size!==append.end_offset)throw safeError('TEXT_APPEND_SIZE_MISMATCH');
   db.prepare("UPDATE inbox_events SET original_path=?,watermark_path=NULL,status='processing',error=NULL WHERE account=? AND id=?").run(filePaths.originalPath,accountId,row.id);
   row.original_path=filePaths.originalPath;
  }
  const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
  if(!row.original_path){
   let staged;
   if(existsSync(filePaths.originalPath)){
    if(!planned?.sha||digest(filePaths.originalPath)!==planned.sha)throw safeError('EXISTING_FILE_MISMATCH');
    // A crash after atomic publication but before the SQLite update can leave
    // the completed staging file behind. Only release it after hash verification.
    staged=path.join(staging,createHash('sha256').update(accountId+row.id).digest('hex')+(body.type==='text'?'.txt.ready':'.part.ready'));
   }else{
     if(body.type==='text'){
      if(correctUsage()+Buffer.byteLength(body.text)>quotaBytes-65536)throw stagingLimit();
     staged=path.join(staging,createHash('sha256').update(accountId+row.id).digest('hex')+'.txt.ready');
      if(!existsSync(staged)){writeFileSync(staged,body.text,{encoding:'utf8',flag:'wx',flush:true});stagingBytes+=statSync(staged).size;}
     }else{staged=stagedMedia;}
    // A retry cannot silently put different media under a reserved name.
    // Older plans have no format field and retain their original extension.
    const stagedHash=digest(staged);
    if(body.type==='image'&&planned&&(
      (filePaths.imageFormat&&filePaths.imageFormat!==(imageFormat??'unknown'))||
      (planned.sha&&planned.sha!==stagedHash)
    ))throw safeError('EXISTING_FILE_MISMATCH');
    db.prepare('UPDATE inbox_files SET sha=? WHERE account=? AND event_id=?').run(stagedHash,accountId,row.id);
    const temporary=filePaths.originalPath+'.'+createHash('sha256').update(accountId+row.id).digest('hex').slice(0,12)+'.part';
    publishReceiptFile(staged,temporary,filePaths.originalPath);
   }
   flushFile(filePaths.originalPath);
   db.prepare("UPDATE inbox_events SET original_path=?,watermark_path=NULL,status='processing',error=NULL WHERE account=? AND id=?").run(filePaths.originalPath,accountId,row.id);
    if(staged&&existsSync(staged))removeStaged(staged);
  }
  if(row.mode){
   if(row.watermark_path!==filePaths.watermarkPath||!existsSync(filePaths.watermarkPath)){
    const output=path.join(staging,createHash('sha256').update(accountId+row.id).digest('hex')+'.watermark.part.jpg');
     if(existsSync(output))removeStaged(output);
     let outputCounted=false;
     try{await renderer({inputPath:filePaths.originalPath,outputPath:output,maxOutputBytes:Math.max(0,quotaBytes-correctUsage()-65536),template:{...snapshot.template,fields:snapshot.template.fields.map(f=>({...f,enabled:snapshot.enabled[f.id]}))},values:snapshot.values,receivedAt:row.received,senderName:photographerName});
      stagingBytes+=statSync(output).size;outputCounted=true;if(correctUsage()>quotaBytes-65536)throw stagingLimit();
     if(!statSync(output).size)throw safeError('EMPTY_MEDIA');
     checkPlan();
     if(existsSync(filePaths.watermarkPath)){
      // Different originals can share a stem. Only recover an unindexed
      // JPEG after confirming it matches this receipt's rendered copy.
      if(statSync(filePaths.watermarkPath).size!==statSync(output).size||digest(filePaths.watermarkPath)!==digest(output))throw safeError('EXISTING_FILE_MISMATCH');
     }else{
      const temporary=filePaths.watermarkPath+'.part';
      publishReceiptFile(output,temporary,filePaths.watermarkPath);
     }
     flushFile(filePaths.watermarkPath);
    }catch(error){if(checkedDestination(actualRoot,{probe:false})||isDestinationWriteError(error))throw error;db.prepare("UPDATE inbox_events SET status='watermark_failed',error=? WHERE account=? AND id=?").run('浮水印失敗:'+errorCode(error),accountId,row.id);return;}
     finally{if(existsSync(output)){if(outputCounted)removeStaged(output);else unlinkSync(output);}}
   }
   // Publish a usable path only after the separately rendered file is durable.
   db.prepare('UPDATE inbox_events SET watermark_path=? WHERE account=? AND id=?').run(filePaths.watermarkPath,accountId,row.id);
   if(row.reply_status==='not_attempted'){
    try{if(!publisher)throw safeError('IMAGE_PUBLISHER_UNAVAILABLE');const contentType=path.extname(filePaths.watermarkPath).toLowerCase()==='.png'?'image/png':'image/jpeg';const published=await publisher.publish(filePaths.watermarkPath,contentType);const url=published.url||published;
     await reply(row,[{type:'image',originalContentUrl:url,previewImageUrl:published.previewUrl||url}]);
    }catch(error){db.prepare('UPDATE inbox_events SET reply_status=? WHERE account=? AND id=?').run(error.safeCode||'PUBLIC_IMAGE_PROCESSING_FAILED',accountId,row.id);}
   }
  }
  db.prepare("UPDATE inbox_events SET status='saved',error=NULL WHERE account=? AND id=?").run(accountId,row.id);
  db.prepare('INSERT INTO inbox_saved_times VALUES(?,?,?) ON CONFLICT(account,id) DO UPDATE SET saved=excluded.saved').run(accountId,row.id,now());
 }
 async function drain(){
  if(working)return working;
  if(destinationIssue&&now()-lastDestinationCheck>=DESTINATION_RECHECK_MS)checkDestination();
   working=(async()=>{const rows=db.prepare("SELECT * FROM inbox_events WHERE account=? AND status='pending' ORDER BY received,rowid").all(accountId);
   for(const row of rows){
    const body=JSON.parse(row.body||'null');
    // Receive into local staging even when destination IO or configuration is broken.
    let stagedMedia;
    if(['image','file','video'].includes(body?.type)&&!row.original_path){
     try{stagedMedia=await download(row,body);validateAttachment(body,stagedMedia);}catch(error){const code=errorCode(error);const staged=path.join(staging,createHash('sha256').update(accountId+row.id).digest('hex')+'.part.ready');if(existsSync(staged))removeStaged(staged);db.prepare("UPDATE inbox_events SET status='failed',error=?,reason=COALESCE(?,reason) WHERE account=? AND id=?").run(code,plainFailure(code),accountId,row.id);settleMode(row.id,false);continue;}
    }
    if(destinationIssue&&['text','image','file','video'].includes(body?.type))continue;
    db.prepare("UPDATE inbox_events SET status='processing' WHERE account=? AND id=?").run(accountId,row.id);
     try{await processRow(row,stagedMedia);const final=db.prepare('SELECT status FROM inbox_events WHERE account=? AND id=?').get(accountId,row.id);if(final?.status==='saved')settleMode(row.id,true);else if(['failed','watermark_failed'].includes(final?.status))settleMode(row.id,false);}catch(error){
      if(error?.code==='SIMULATED_PROCESS_CRASH')throw error;
     let root,issue;try{root=row.snapshot?receiptDestination(JSON.parse(row.snapshot),row.id):settings.getGlobal().destination;issue=checkedDestination(root,{probe:false});}catch(invalid){issue=invalid.message;}
     if(issue||isDestinationWriteError(error)){destinationIssue=issue||destinationFailure(error);lastDestinationCheck=now();db.prepare("UPDATE inbox_events SET status='pending',error=?,reason='DESTINATION_PAUSED' WHERE account=? AND id=?").run(errorCode(error),accountId,row.id);continue;}
      const code=errorCode(error);db.prepare("UPDATE inbox_events SET status='failed',error=?,reason=COALESCE(?,reason) WHERE account=? AND id=?").run(code,plainFailure(code),accountId,row.id);settleMode(row.id,false);
    }
   }
   return rows.length;
  })();try{return await working;}finally{working=null;}
 }
 function retry(id){const row=db.prepare('SELECT * FROM inbox_events WHERE account=? AND id=?').get(accountId,id);if(!row||!['failed','watermark_failed'].includes(row.status))throw Error('沒有可重試的失敗收件');const assignment=db.prepare("SELECT * FROM inbox_mode_assignments WHERE account=? AND event_id=? AND state='returned'").get(accountId,id);db.exec('BEGIN IMMEDIATE');try{if(assignment){db.prepare('UPDATE inbox_modes SET remaining=CASE WHEN remaining IS NULL THEN NULL WHEN remaining>0 THEN remaining-1 ELSE remaining END WHERE account=? AND user_id=? AND start=?').run(accountId,assignment.user_id,assignment.mode_start);db.prepare("UPDATE inbox_mode_assignments SET state='reserved' WHERE account=? AND event_id=?").run(accountId,id);}db.prepare("UPDATE inbox_events SET status='pending' WHERE account=? AND id=?").run(accountId,id);db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
 function records(){return db.prepare('SELECT e.*,t.saved AS saved_at,c.original_root AS destination_original,c.actual_root AS destination_actual,c.reason AS destination_reason FROM inbox_events e LEFT JOIN inbox_saved_times t ON t.account=e.account AND t.id=e.id LEFT JOIN inbox_destination_changes c ON c.account=e.account AND c.id=e.id WHERE e.account=? ORDER BY e.rowid').all(accountId).map(row=>({...row,body:undefined,snapshot:row.snapshot?JSON.parse(row.snapshot):null}));}
 function record(id){const row=db.prepare('SELECT e.*,t.saved AS saved_at,c.original_root AS destination_original,c.actual_root AS destination_actual,c.reason AS destination_reason FROM inbox_events e LEFT JOIN inbox_saved_times t ON t.account=e.account AND t.id=e.id LEFT JOIN inbox_destination_changes c ON c.account=e.account AND c.id=e.id WHERE e.account=? AND e.id=?').get(accountId,id);return row?{...row,body:undefined,snapshot:row.snapshot?JSON.parse(row.snapshot):null}:null;}
 function receiptPage({page=1,pageSize=10,scope='',kind='',day='',result=''}={},includeImports=false){
 page=Number(page);pageSize=Number(pageSize);
 if(!Number.isInteger(page)||page<1||!Number.isInteger(pageSize)||pageSize!==10)throw Error('收件分頁參數不正確');
 if(!(includeImports?['','group','user','manual']:['','group','user']).includes(scope)||!['','text','image','file','video'].includes(kind)||!['','saved','failed'].includes(result)||!(/^\d{4}-\d{2}-\d{2}$/.test(day)||day===''))throw Error('收件篩選條件不正確');
 const where=["e.account=? AND e.kind IN ('text','image','file','video')"],params=[accountId];
 const manualWhere=["i.state='added'"],manualParams=[];
 const groupExpression='EXISTS(SELECT 1 FROM inbox_groups g WHERE g.account=e.account AND g.id=e.source)';
 if(scope){where.push(scope==='manual'?'0':scope==='group'?groupExpression:`NOT ${groupExpression}`);}
 if(kind){where.push('e.kind=?');params.push(kind);}
 if(day){const start=Date.parse(day+'T00:00:00+08:00');if(!Number.isFinite(start)||new Date(start+8*3600000).toISOString().slice(0,10)!==day)throw Error('收件篩選條件不正確');where.push('e.received>=? AND e.received<?');params.push(start,start+86400000);manualWhere.push('i.imported>=? AND i.imported<?');manualParams.push(start,start+86400000);}
 if(result==='saved')where.push("e.status='saved'");
 if(result==='failed')where.push("e.status IN ('failed','watermark_failed')");
 const clause=where.join(' AND '),manualClause=manualWhere.join(' AND ');
 const manual=includeImports&&['','manual'].includes(scope)&&['','image'].includes(kind)&&result!=='failed';
 const manualCount=manual?db.prepare(`SELECT COUNT(*) AS total FROM folder_import_items i WHERE ${manualClause}`).get(...manualParams).total:0;
 const total=db.prepare(`SELECT COUNT(*) AS total FROM inbox_events e WHERE ${clause}`).get(...params).total+manualCount;
 const pages=Math.max(1,Math.ceil(total/pageSize));page=Math.min(page,pages);
 if(manualCount){
  const ids=db.prepare(`SELECT e.id,e.received AS shown,e.rowid AS row_order,0 AS manual FROM inbox_events e WHERE ${clause}
    UNION ALL SELECT i.batch||':'||i.idx,i.imported,i.rowid,1 FROM folder_import_items i WHERE ${manualClause}
    ORDER BY shown DESC,manual DESC,row_order DESC LIMIT ? OFFSET ?`).all(...params,...manualParams,pageSize,(page-1)*pageSize);
  const imported=db.prepare(`SELECT i.imported AS imported_at,i.target AS original_path,b.group_name,b.album
    FROM folder_import_items i JOIN folder_import_batches b ON b.id=i.batch WHERE i.batch=? AND i.idx=?`);
  const rows=ids.map(entry=>{
   if(!entry.manual){const row=record(entry.id);return {...row,scope:getGroup(row.source)?'group':'user'};}
   const [batch,idx]=entry.id.split(':');
   return {...imported.get(batch,Number(idx)),id:'manual:'+entry.id,kind:'image',status:'saved',scope:'manual'};
  });
  return {rows,page,pages,total,pageSize};
 }
 const rows=db.prepare(`SELECT e.*,t.saved AS saved_at,c.original_root AS destination_original,c.actual_root AS destination_actual,c.reason AS destination_reason,CASE WHEN ${groupExpression} THEN 'group' ELSE 'user' END AS scope FROM inbox_events e LEFT JOIN inbox_saved_times t ON t.account=e.account AND t.id=e.id LEFT JOIN inbox_destination_changes c ON c.account=e.account AND c.id=e.id WHERE ${clause} ORDER BY e.received DESC,e.rowid DESC LIMIT ? OFFSET ?`).all(...params,pageSize,(page-1)*pageSize).map(row=>({...row,body:undefined,snapshot:row.snapshot?JSON.parse(row.snapshot):null}));
 return {rows,page,pages,total,pageSize};
 }
 function metrics(){const latest=db.prepare('SELECT received FROM inbox_events WHERE account=? ORDER BY rowid DESC LIMIT 1').get(accountId);const saved=db.prepare('SELECT MAX(saved) AS value FROM inbox_saved_times WHERE account=?').get(accountId);return {lastReceived:latest?.received??null,lastSaved:saved?.value??null};}
 function close(){closed=true;tokens.clear();db.close();}
 return {db,settings,checkDestination,receiving,ingest,drain,waitForIdle:()=>working??Promise.resolve(),retry,records,record,receiptPage,nameMode,refreshName,setUser,setGroup,getUser,getGroup,metrics,close,staged:()=>db.prepare("SELECT COUNT(*) AS n FROM inbox_events WHERE account=? AND status='pending' AND snapshot IS NOT NULL").get(accountId).n,quota:()=>{const used=correctUsage();if(quotaBlockedAt!==null&&used<quotaBlockedAt)quotaBlockedAt=null;return {used,limit:quotaBytes,blocked:used>=quotaBytes-65536||quotaBlockedAt!==null};},mode:id=>{const mode=currentMode(id);return mode?clone({start:mode.start,expires:mode.expires,remaining:mode.remaining,snapshot:mode.snapshot}):null;}};
}
