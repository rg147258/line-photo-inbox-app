import {randomUUID} from 'node:crypto';
import {lineReplies} from './line-replies.mjs';

const USER=/^U[a-fA-F0-9]{32}$/;
const ROLES=['pending','user','manager','blocked'];
const HELP='可直接輸入問題與本地 AI 對話。\n\n指令：\n「使用說明」查看功能\n「查詢結果」取得較慢完成的回覆\n「新對話」清除目前上下文\n「整理對話」將本輪對話整理成結構化紀錄\n\nAI 不會自動修改工作或發公告，重要答案請再核對。';
const roleLabel={pending:'待核准',user:'一般使用者',manager:'管理者',blocked:'停用'};

export function privateChatStore(db,ai,token,fetcher=fetch,options={}){
 const replies=options.replies||lineReplies(db,token,fetcher),timers=new Map();
 const pendingDelay=options.pendingDelay??25000;
 db.exec(`CREATE TABLE IF NOT EXISTS people(
   user_id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,active INTEGER NOT NULL,note TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS private_messages(
   id TEXT PRIMARY KEY,user_id TEXT NOT NULL,direction TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,
   error TEXT,attempts INTEGER NOT NULL,next_try INTEGER NOT NULL,reply_key TEXT NOT NULL,created INTEGER NOT NULL,processed INTEGER);
  CREATE TABLE IF NOT EXISTS conversation_notes(
   id TEXT PRIMARY KEY,user_id TEXT NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,structured TEXT NOT NULL,
   source_from INTEGER,source_to INTEGER,created INTEGER NOT NULL,model TEXT NOT NULL);`);
 db.exec(`CREATE TABLE IF NOT EXISTS private_response_results(event_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL);
 UPDATE private_messages SET status='failed',error='服務重新啟動，請重新傳送訊息' WHERE direction='in' AND status='processing';`);
 db.exec('CREATE TABLE IF NOT EXISTS private_delivery(message_id TEXT PRIMARY KEY,method TEXT NOT NULL,status TEXT NOT NULL)');
 let working=false,businessHandler=null;
 async function replyLogged(row,text,outId=null){
  const previous=db.prepare('SELECT status FROM line_reply_receipts WHERE id=?').get(row.id);
  const sent=await replies.send(row.id,text);
  const receipt=db.prepare('SELECT status FROM line_reply_receipts WHERE id=?').get(row.id);
  if(!previous&&receipt){
   if(!outId){outId=randomUUID();db.prepare("INSERT INTO private_messages VALUES(?,?,'out','system',?,?,NULL,0,0,?,?,?)").run(outId,row.user_id,text,sent?'done':'failed',randomUUID(),Date.now(),Date.now());}
   db.prepare('INSERT OR REPLACE INTO private_delivery VALUES(?,?,?)').run(outId,'reply',receipt.status);
  }else if(outId)db.prepare('INSERT OR REPLACE INTO private_delivery VALUES(?,?,?)').run(outId,'none','not_sent');
  return sent;
 }

 const api=async(url,opts={})=>{
  if(!token)throw Error('尚未設定 Channel access token');
  return fetcher(url,{...opts,signal:AbortSignal.timeout(30000),headers:{Authorization:`Bearer ${token}`,...opts.headers}});
 };
 function ensurePerson(userId,now=Date.now()){
  if(!USER.test(userId))throw Error('LINE 使用者 ID 格式不正確');
  db.prepare("INSERT OR IGNORE INTO people VALUES(?,?,'pending',1,'',?,?)").run(userId,'LINE使用者 '+userId.slice(-6),now,now);
 }
 function ingest(events){
  db.exec('BEGIN');
  try{
   for(const e of events){
    const uid=e.source?.type==='user'?e.source.userId:null;if(!USER.test(uid||''))continue;
    ensurePerson(uid,Number(e.timestamp)||Date.now());
    if(e.type==='unfollow'){db.prepare('UPDATE people SET active=0,updated=? WHERE user_id=?').run(Date.now(),uid);continue;}
    if(e.type==='follow'){db.prepare('UPDATE people SET active=1,updated=? WHERE user_id=?').run(Date.now(),uid);continue;}
    if(e.type!=='message'||e.message?.type!=='text')continue;
    const id=e.webhookEventId||e.message.id;if(typeof id!=='string')continue;
    const text=String(e.message.text||'').trim().slice(0,2000);if(!text)continue;
    const inserted=db.prepare("INSERT OR IGNORE INTO private_messages VALUES(?,?, 'in','chat',?,'pending',NULL,0,0,?,?,NULL)")
     .run(id,uid,text,randomUUID(),Number(e.timestamp)||Date.now());
    if(inserted.changes&&replies.register(e)){const timer=setTimeout(()=>{timers.delete(id);void replyLogged({id,user_id:uid},'資料仍在處理中。稍後請傳「查詢結果」取得回覆；系統不會另外推播。');},pendingDelay);timer.unref();timers.set(id,timer);}
   }
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 async function updateProfile(person){
  if(!person.name.startsWith('LINE使用者 '))return;
  try{const r=await api('https://api.line.me/v2/bot/profile/'+person.user_id);if(!r.ok)return;const p=await r.json();if(typeof p.displayName==='string'&&p.displayName.trim())db.prepare('UPDATE people SET name=?,updated=? WHERE user_id=?').run(p.displayName.trim().slice(0,100),Date.now(),person.user_id);}catch{}
 }
 async function push(userId,text,key){
  const r=await api('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{'Content-Type':'application/json','X-Line-Retry-Key':key},body:JSON.stringify({to:userId,messages:[{type:'text',text:String(text).slice(0,5000)}]})});
  if(!(r.ok||r.status===409&&r.headers.get('x-line-accepted-request-id')))throw Error(`LINE 私訊 HTTP ${r.status}`);
 }
 function history(userId,limit=12){
  const reset=db.prepare("SELECT rowid FROM private_messages WHERE user_id=? AND kind='reset' ORDER BY rowid DESC LIMIT 1").get(userId)?.rowid||0;
  return db.prepare("SELECT rowid,direction,text,created FROM private_messages WHERE user_id=? AND rowid>? AND kind='chat' AND status='done' ORDER BY rowid DESC LIMIT ?").all(userId,reset,limit)
   .reverse().map(r=>({role:r.direction==='in'?'user':'assistant',content:r.text,time:r.created,rowid:r.rowid}));
 }
 function saveOut(row,text,kind='chat'){
  const outId=randomUUID();
  db.prepare("INSERT INTO private_messages VALUES(?,?, 'out',?,?, 'waiting_reply',NULL,0,0,?,?,?)")
   .run(outId,row.user_id,kind,String(text).slice(0,5000),randomUUID(),Date.now(),Date.now());
  db.prepare("UPDATE private_messages SET status='done',error=NULL,processed=? WHERE id=?").run(Date.now(),row.id);
  return outId;
 }
 async function respond(row,text,kind='chat'){
  clearTimeout(timers.get(row.id));timers.delete(row.id);
  if(row.text!=='查詢結果')db.prepare('INSERT OR REPLACE INTO private_response_results VALUES(?,?,?,?)').run(row.id,row.user_id,String(text).slice(0,5000),Date.now());
  const outId=saveOut(row,text,kind);
  const sent=await replyLogged(row,text,outId);
  if(sent)db.prepare("UPDATE private_messages SET status='done' WHERE id=?").run(outId);
  if(!sent)db.prepare("UPDATE private_messages SET error='回覆未送達或已先通知處理中；可傳查詢結果取得內容' WHERE id=?").run(row.id);
 }
 async function organize(userId){
  const items=history(userId,40);if(!items.length)throw Error('本輪目前沒有可整理的對話');
  const out=await ai.organizeConversation({items}),from=items[0].rowid,to=items.at(-1).rowid,id=randomUUID();
  db.prepare('INSERT INTO conversation_notes VALUES(?,?,?,?,?,?,?,?,?)').run(id,userId,out.title,out.summary,JSON.stringify(out.structured),from,to,Date.now(),out.model);
  return {id,...out,count:items.length};
 }
 async function handle(row){
  const person=db.prepare('SELECT * FROM people WHERE user_id=?').get(row.user_id);void updateProfile(person);
  if(person.role==='pending')return respond(row,'你的帳號已登記，目前等待管理員核准。核准後即可使用私人 AI 問答。','system');
  if(person.role==='blocked'||!person.active)return respond(row,'此帳號目前已停用，請聯絡管理員。','system');
  if(row.text==='查詢結果'){
   const last=db.prepare("SELECT * FROM private_messages WHERE user_id=? AND direction='in' AND text!='查詢結果' ORDER BY rowid DESC LIMIT 1").get(row.user_id);
   const result=last&&db.prepare('SELECT text FROM private_response_results WHERE event_id=? AND user_id=?').get(last.id,row.user_id);
   return respond(row,result?.text||(last?.status==='failed'?'上次處理失敗，請重新傳送原訊息。':last?'資料仍在處理中，請稍後再傳「查詢結果」。':'目前沒有待查詢結果。'),'system');
  }
  if(row.text==='使用說明'||row.text.toLowerCase()==='help')return respond(row,HELP,'system');
  if(row.text==='新對話'){db.prepare("UPDATE private_messages SET kind='reset' WHERE id=?").run(row.id);return respond(row,'已開始新對話，之後的問題不會帶入先前上下文。','system');}
  if(row.text==='整理對話'){
   db.prepare("UPDATE private_messages SET kind='organize' WHERE id=?").run(row.id);
   const items=history(row.user_id,40);if(!items.length)return respond(row,'本輪目前沒有可整理的對話，請先開始問答。','system');
   const note=await organize(row.user_id),text=`【已整理成資料】${note.title}\n${note.summary}\n\n共整理 ${note.count} 則對話；完整結構化紀錄已保存於管理頁。`;
   return respond(row,text,'system');
  }
  if(businessHandler){const result=await businessHandler({userId:row.user_id,text:row.text,person});if(result?.handled)return respond(row,result.text,'system');}
  const out=await ai.privateChat({question:row.text,history:history(row.user_id)});return respond(row,out.answer,'chat');
 }
 async function processPending(now=Date.now()){
  const query=db.prepare("SELECT * FROM private_messages WHERE direction='in' AND status='pending' AND text='查詢結果' ORDER BY rowid LIMIT 1").get();
  if(working&&!query)return {busy:true};
  const row=query||db.prepare("SELECT * FROM private_messages WHERE direction='in' AND status='pending' AND next_try<=? ORDER BY created,rowid LIMIT 1").get(now);if(!row)return {processed:false};
  if(!query)working=true;db.prepare("UPDATE private_messages SET status='processing' WHERE id=?").run(row.id);
  try{await handle(row);return {processed:true,id:row.id};}catch(e){
   clearTimeout(timers.get(row.id));timers.delete(row.id);
   db.prepare("UPDATE private_messages SET status='failed',error=?,processed=? WHERE id=?").run(e.message,Date.now(),row.id);
   await replyLogged(row,'處理失敗，請重新傳送訊息或聯絡管理員。');return {processed:false,error:e.message,failed:true};
  }finally{if(!query)working=false;}
 }
 function savePerson(input){
  const uid=String(input.userId||''),role=String(input.role||'');if(!USER.test(uid)||!ROLES.includes(role))throw Error('人員或權限格式不正確');
  const name=String(input.name||'').trim().slice(0,100),note=String(input.note||'').trim().slice(0,500);if(!name)throw Error('請填顯示名稱');
  if(!db.prepare('SELECT user_id FROM people WHERE user_id=?').get(uid))throw Error('找不到此人員');
  db.prepare('UPDATE people SET name=?,role=?,note=?,updated=? WHERE user_id=?').run(name,role,note,Date.now(),uid);return getPerson(uid);
 }
 const getPerson=userId=>db.prepare('SELECT * FROM people WHERE user_id=?').get(userId);
 const list=()=>db.prepare(`SELECT p.*,
   (SELECT count(*) FROM private_messages m WHERE m.user_id=p.user_id AND m.direction='in') message_count,
   (SELECT max(created) FROM private_messages m WHERE m.user_id=p.user_id) last_message,
   (SELECT count(*) FROM conversation_notes n WHERE n.user_id=p.user_id) note_count
   FROM people p ORDER BY coalesce(last_message,p.created) DESC`).all();
 const messages=userId=>db.prepare(`SELECT m.id,m.user_id,m.direction,m.kind,m.text,m.status,m.error,m.created,d.method delivery_method,d.status delivery_status,r.status reply_status FROM private_messages m LEFT JOIN private_delivery d ON d.message_id=m.id LEFT JOIN line_reply_receipts r ON r.id=m.id WHERE m.user_id=? ORDER BY m.created DESC,m.rowid DESC LIMIT 100`).all(userId).reverse();
 const notes=userId=>db.prepare('SELECT * FROM conversation_notes WHERE user_id=? ORDER BY created DESC LIMIT 50').all(userId).map(n=>({...n,structured:JSON.parse(n.structured)}));
 async function sendDirect(userId,text,kind='system'){
  if(!getPerson(userId))throw Error('找不到私人訊息對象');const key=randomUUID();await push(userId,text,key);
  db.prepare("INSERT INTO private_messages VALUES(?,?, 'out',?,?, 'done',NULL,0,0,?,?,?)").run(key,userId,kind,String(text).slice(0,5000),key,Date.now(),Date.now());
  db.prepare('INSERT INTO private_delivery VALUES(?,?,?)').run(key,'push','sent');
 }
 const setBusinessHandler=handler=>{businessHandler=typeof handler==='function'?handler:null;};
 return {ingest,processPending,savePerson,list,messages,notes,organize,getPerson,sendDirect,setBusinessHandler,roleLabel};
}
