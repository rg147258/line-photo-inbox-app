import path from 'node:path';
import {createHash} from 'node:crypto';

export const shortCode=value=>createHash('sha256').update(String(value)).digest('hex').slice(0,8);
const cut=(text,length)=>{let out=text.slice(0,length);if(/[\uD800-\uDBFF]$/.test(out))out=out.slice(0,-1);return out;};
export function safeName(value,max=120){
  let name=String(value??'').replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g,'_').replace(/[. ]+$/g,'');
  if(!name||/^\.+$/.test(name))name='匿名';
  if(/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name))name='_'+name;
  if(name.length>max)name=cut(name,max-9)+'_'+shortCode(value);
  return name;
}
export function validateRoot(root){
  if(typeof root!=='string'||!path.isAbsolute(root)||root.length>128||root.split(/[\\/]/).includes('..'))throw Error('收件根目錄必須是絕對路徑且不超過 128 碼元，不得含路徑穿越');
  return root;
}
export function nextSequence(db,key){
  db.exec('CREATE TABLE IF NOT EXISTS photo_sequences(key TEXT PRIMARY KEY,value INTEGER NOT NULL)');
  return db.prepare('INSERT INTO photo_sequences VALUES(?,1) ON CONFLICT(key) DO UPDATE SET value=value+1 RETURNING value').get(String(key)).value;
}
function dated(receivedAt){const d=new Date(receivedAt+8*3600000);if(!Number.isFinite(d.valueOf()))throw Error('收到時間不正確');const s=d.toISOString();return {date:s.slice(0,10),datePart:s.slice(0,10).replaceAll('-',''),timePart:s.slice(11,19).replaceAll(':','')};}
export function buildPaths({root,event,senderName,groupName,receivedAt,sequence,config={},imageFormat}){
  validateRoot(root);if(!Number.isSafeInteger(sequence)||sequence<1)throw Error('序號不正確');
  const source=event.source||{},message=event.message||{},group=source.type==='group';
  const senderId=source.userId||'unknown',identity=group?source.groupId:senderId;
  const display=group?groupName:senderName;
  const folder=safeName(`${display||'匿名'}_${shortCode(identity)}`,40),stamp=dated(receivedAt);
  const directory=path.join(root,...(group?[]:['一對一']),folder,stamp.date);
  const originalName=typeof message.fileName==='string'?message.fileName:'';
  if(originalName.split(/[\\/]/).includes('..')||path.win32.isAbsolute(originalName))throw Error('原始檔名包含路徑穿越');
  // Only the staged image inspector supplies this hint. A filename or MIME
  // type from the message cannot select an extension or introduce a path.
  const imageExt=imageFormat==='png'?'.png':imageFormat==='webp'?'.webp':'.jpg';
  const ext=message.type==='file'?path.extname(safeName(originalName||message.id||'attachment')).slice(0,16):({text:'.txt',image:imageExt,video:'.mp4'}[message.type]||'.bin');
  const originalStem=originalName?path.basename(safeName(originalName),path.extname(safeName(originalName))):safeName(message.id||event.webhookEventId);
  const sender=safeName(senderName||`匿名_${shortCode(senderId)}`,40);
  let stem;
  if(message.type==='text')stem=`${stamp.date}_文字紀錄`;
  else if(message.type==='file'&&config.preserveFileName!==false)stem=originalStem+(sequence===1?'':`_${sequence}`);
  else {
    const parts=config.parts||['date','time','sender','sequence'];
    const values={date:stamp.datePart,time:stamp.timePart,sender,group:group?safeName(groupName||`匿名_${shortCode(identity)}`,40):'',sequence:String(sequence),original:originalStem};
    stem=parts.map(p=>values[p]).filter(Boolean).join('_');if(!stem)throw Error('檔名組合不可為空');
    if(!parts.includes('sequence'))stem+='_'+shortCode(event.webhookEventId||message.id||sequence);
  }
  const max=Math.min(120,240-directory.length-1)-Math.max(ext.length,4)-'_浮水印'.length;
  if(max<18)throw Error('目的地路徑太長');
  stem=safeName(stem,max);
  const fileName=stem+ext,originalPath=path.join(directory,fileName),watermarkPath=path.join(directory,stem+'_浮水印'+'.jpg');
  if(originalPath.length>240||watermarkPath.length>240||path.relative(root,originalPath).startsWith('..'))throw Error('不安全的收件路徑');
  return {directory,originalPath,watermarkPath,fileName,originalName,date:stamp.date};
}
