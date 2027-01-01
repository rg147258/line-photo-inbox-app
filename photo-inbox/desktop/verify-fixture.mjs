// 僅由明確的 synthetic-verification / verification-buttons 啟動；永不呼叫網路。
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {syntheticImages} from '../generate-watermark-evidence.mjs';
export async function verificationLine(folder){
 await syntheticImages(path.join(folder,'samples'));
 const calls=[],menus=[],images=new Map();let infoCalls=0,sequence=0,current=null;
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
 const fetcher=async(url,options={})=>{
  const u=new URL(url),method=options.method||'GET';calls.push({path:u.pathname,method});
  if(u.pathname==='/v2/bot/info')return ++infoCalls===1?json({},401):json({userId:'U'+'1'.repeat(32),basicId:'@synthetic'});
  if(u.pathname==='/v2/bot/richmenu/list')return json({richmenus:menus});
  if(u.pathname==='/v2/bot/richmenu'&&method==='POST'){const menu={...JSON.parse(options.body),richMenuId:'richmenu-synthetic-buttons-'+(++sequence)};menus.push(menu);return json({richMenuId:menu.richMenuId});}
  if(u.pathname==='/v2/bot/user/all/richmenu'&&method==='GET')return current?json({richMenuId:current}):json({},404);
  if(u.pathname.startsWith('/v2/bot/user/all/richmenu/')&&method==='POST'){current=u.pathname.split('/').at(-1);return json({});}
  const content=/^\/v2\/bot\/richmenu\/(richmenu-synthetic-buttons-\d+)\/content$/.exec(u.pathname);
  if(content){
   const id=content[1];
   if(method==='POST'){images.set(id,Buffer.from(options.body));return json({});}
   const image=images.get(id);
   return image?new Response(image,{headers:{'content-type':'image/png'}}):json({},404);
  }
  if(method==='DELETE'&&u.pathname.startsWith('/v2/bot/richmenu/')){
   const id=u.pathname.split('/').at(-1),index=menus.findIndex(menu=>menu.richMenuId===id);
   if(index<0)return json({},404);
   menus.splice(index,1);images.delete(id);if(current===id)current=null;
   return json({});
  }
  if(/^\/v2\/bot\/message\/(?:999999|99\d{4})\/content$/.test(u.pathname))return new Response(await readFile(path.join(folder,'samples','landscape.png')),{headers:{'content-type':'image/png'}});
  if(u.pathname==='/v2/bot/message/reply')return json({});
  throw Error('Unexpected synthetic request');
 };
 return {fetcher,calls};
}
export async function seedButtonImage(service){
 const now=Date.now();
 service.core.ingest([{type:'postback',webhookEventId:'buttons-mode',timestamp:now,source:{type:'user',userId:'synthetic-approved'},replyToken:'synthetic-mode-reply',postback:{data:'photo:start'}}]);
 service.core.ingest([{type:'message',webhookEventId:'buttons-image',timestamp:now+1,source:{type:'user',userId:'synthetic-approved'},replyToken:'synthetic-image-reply',message:{type:'image',id:'999999'}}]);
 await service.core.drain();
}

export async function seedPaging(service){
 const user='synthetic-paging-user',now=Date.now();service.core.setUser(user,{name:'合成分頁使用者',state:'approved'});
 service.core.ingest([{type:'postback',webhookEventId:'paging-mode',timestamp:now,source:{type:'user',userId:user},replyToken:'paging-mode-reply',postback:{data:'photo:start'}}]);
 for(let i=1;i<=25;i++)service.core.ingest([{type:'message',webhookEventId:'paging-'+i,timestamp:now+i,source:{type:'user',userId:user},replyToken:'paging-reply-'+i,message:{type:'image',id:String(990000+i)}}]);
 await service.core.drain();
}

export async function seedLargePreviewFiles(service){
 const row=service.core.records().find(record=>record.id==='buttons-image');
 if(!row?.original_path||!row?.watermark_path)throw Error('大型預覽驗收缺少合成圖片基準');
 const png=await readFile(row.original_path),jpg=await readFile(row.watermark_path);
 const targets=[];
 for(const sizeMb of [3,9,19])for(const [extension,source] of [['png',png],['jpg',jpg]]){
  const id=`large-${sizeMb}mb-${extension}`,file=path.join(path.dirname(row.original_path),`${id}.${extension}`),size=sizeMb*1024*1024;
  if(source.length>=size)throw Error('大型預覽驗收基準圖片過大');
  const bytes=Buffer.alloc(size);source.copy(bytes);await writeFile(file,bytes);
  service.core.db.prepare(`INSERT INTO inbox_events(account,id,received,event_time,kind,source,sender,message_id,body,snapshot,mode,status,error,original_path,watermark_path,reply_status,reason)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('local',id,row.received+targets.length+1,row.event_time,'image',row.source,row.sender,id,null,JSON.stringify(row.snapshot),1,'saved',null,file,file,'sent',null);
  targets.push({id,sizeMb,extension,file});
 }
 const textId='large-3mb-txt',textFile=path.join(path.dirname(row.original_path),textId+'.txt');
 await writeFile(textFile,'大型文字預覽驗收\n'.repeat(Math.ceil(3*1024*1024/27)),'utf8');
 service.core.db.prepare(`INSERT INTO inbox_events(account,id,received,event_time,kind,source,sender,message_id,body,snapshot,mode,status,error,original_path,watermark_path,reply_status,reason)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('local',textId,row.received+targets.length+1,row.event_time,'text',row.source,row.sender,textId,null,JSON.stringify(row.snapshot),0,'saved',null,textFile,null,'not_attempted',null);
 return {targets,textId};
}
