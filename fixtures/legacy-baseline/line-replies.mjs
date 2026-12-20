import {todayTW} from './tasks.mjs';
// Reply token 僅留在記憶體；送出前先登記，避免重送事件造成重複回覆。
export function lineReplies(db,token,fetcher=fetch,{clock=Date.now}={}){
 db.exec(`CREATE TABLE IF NOT EXISTS line_reply_receipts(id TEXT PRIMARY KEY,status TEXT NOT NULL,created INTEGER NOT NULL)`);
 const tokens=new Map();
 function register(e){
  for(const [key,value] of tokens)if(value.expires<=clock())tokens.delete(key);
  const id=e.webhookEventId||e.message?.id;
  if(!id||!e.replyToken||e.mode==='standby'||clock()-Number(e.timestamp)>20*60000||db.prepare('SELECT id FROM line_reply_receipts WHERE id=?').get(id))return false;
  tokens.set(id,{token:e.replyToken,expires:clock()+50000});return true;
 }
 async function send(id,text){
  const entry=tokens.get(id);tokens.delete(id);
  if(!entry||entry.expires<=clock())return false;
  if(!db.prepare("INSERT OR IGNORE INTO line_reply_receipts VALUES(?,'sending',?)").run(id,clock()).changes)return false;
  try{
   const r=await fetcher('https://api.line.me/v2/bot/message/reply',{method:'POST',signal:AbortSignal.timeout(8000),headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({replyToken:entry.token,messages:[{type:'text',text:String(text).slice(0,5000)}]})});
   db.prepare('UPDATE line_reply_receipts SET status=? WHERE id=?').run(r.ok?'sent':'failed',id);return r.ok;
  }catch{db.prepare("UPDATE line_reply_receipts SET status='unknown' WHERE id=?").run(id);return false;}
 }
 return {register,send};
}

export function reportGroupQueries(db,reports,replies){
 db.exec(`CREATE TABLE IF NOT EXISTS group_reply_logs(id TEXT PRIMARY KEY,group_id TEXT NOT NULL,question TEXT NOT NULL,answer TEXT,status TEXT NOT NULL,created INTEGER NOT NULL)`);
 return async events=>{
  for(const e of events){
   if(e.type!=='message'||e.message?.type!=='text'||e.source?.type!=='group')continue;
   const text=e.message.text.trim(),s=reports.settings();
   const reportIntent=reports.isGroupReport(text);
   if(!(['今日彙整','明日彙整','誰還沒回報','誰是值班人員','查詢關鍵字','回報說明','各單位回報'].includes(text)||reportIntent)||!db.prepare('SELECT id FROM groups WHERE id=? AND active=1').get(e.source.groupId))continue;
   const id=e.webhookEventId||e.message.id;
   if(db.prepare('SELECT id FROM group_reply_logs WHERE id=?').get(id))continue;
   if(!replies.register(e))continue;
   db.prepare("INSERT INTO group_reply_logs VALUES(?,?,?,NULL,'preparing',?)").run(id,e.source.groupId,text,Date.now());
   try{
   let answer;
   if(text==='誰是值班人員'){
    const date=todayTW(),hasTable=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='duty_roster'").get();
    const duty=hasTable?db.prepare('SELECT unit FROM duty_roster WHERE date=?').get(date):null;
    const owners=duty?db.prepare("SELECT DISTINCT p.name FROM report_assignments a JOIN people p ON p.user_id=a.user_id WHERE a.unit=? AND a.scope='unit' AND a.active=1 AND p.active=1 AND p.role IN ('user','manager')").all(duty.unit):[];
    answer=duty?`【今日值班人員】${date}\n${duty.unit}｜${owners.map(p=>p.name).join('、')||'負責人尚未設定'}`:`${date} 尚未設定值班人員排班。`;
   }else if(text==='查詢關鍵字'||text==='回報說明'||text==='各單位回報'){
    answer='【群組查詢關鍵字】\n今日彙整：查看今天最新日報\n明日彙整：查看明天已建檔的預排日報\n誰還沒回報：查看缺件\n誰是值班人員：查看今天值班單位與負責人\n回報說明／各單位回報：查看回報格式\n查詢關鍵字：列出指令\n\n【直接回報格式】\n回報 客服\n人力：2人\n1.工作內容\n異常：無\n\n人力也可寫「人力 2人」；異常未填時彙整顯示「無」。\n或傳「客服無人力」。明日預排請用「明日預排 客服」開頭。共同事項用「共同事項」開頭，獨立建檔，不代替單位回報。只接受已核准人員回報負責單位；成功即建檔，不需再次確認。';
   }else if(reportIntent){
    answer=reports.handleGroup({userId:e.source.userId,text,eventId:id,now:Number(e.timestamp)||Date.now()});
   }else{
   const date=todayTW(Date.now()+(text==='明日彙整'?86400000:0));
   const out=reports.compose(date),cached=s.weather_auto?db.prepare('SELECT label FROM daily_weather WHERE report_date=?').get(out.date)?.label:'';
   answer=['今日彙整','明日彙整'].includes(text)?(text==='明日彙整'?'【明日預排彙整】\n':'')+reports.compose(out.date,cached).text:(out.missing.length?'【尚未確認回報】\n'+out.missing.map(a=>`${a.scope==='attendance'?'上班／排休人員':a.unit}／${a.person_name}`).join('\n'):'今日回報已全部確認。');
   }
   db.prepare("UPDATE group_reply_logs SET answer=?,status='sending' WHERE id=?").run(answer,id);
   await replies.send(id,answer);
   const receipt=db.prepare('SELECT status FROM line_reply_receipts WHERE id=?').get(id);
   db.prepare('UPDATE group_reply_logs SET status=? WHERE id=?').run(receipt?.status||'not_sent',id);
   }catch{const failure='系統處理失敗，無法確認是否建檔。請先查詢「今日彙整」或聯絡管理員。';await replies.send(id,failure);db.prepare("UPDATE group_reply_logs SET status='failed',answer=? WHERE id=?").run(failure,id);}
  }
 };
}

export function groupReplyHistory(db){
 const current=db.prepare(`SELECT l.*,g.name group_name FROM group_reply_logs l LEFT JOIN groups g ON g.id=l.group_id`).all();
 const legacy=db.prepare(`SELECT r.id,e.group_id,json_extract(e.body,'$.message.text') question,NULL answer,r.status,r.created,g.name group_name FROM line_reply_receipts r JOIN events e ON e.id=r.id JOIN groups g ON g.id=e.group_id WHERE NOT EXISTS(SELECT 1 FROM group_reply_logs l WHERE l.id=r.id)`).all();
 return [...current,...legacy].sort((a,b)=>b.created-a.created).slice(0,200);
}
