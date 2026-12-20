import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,createWriteStream,renameSync,rmSync} from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createHmac, timingSafeEqual, randomUUID} from 'node:crypto';
import {attachmentName} from './attachment-name.mjs';

export function verify(raw, signature, secret) {
  if (!secret || !signature) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('base64');
  const supplied=Buffer.from(signature);
  return supplied.length === Buffer.byteLength(expected) && timingSafeEqual(supplied, Buffer.from(expected));
}
export function createStore(root, token, fetcher = fetch) {
  mkdirSync(root, {recursive:true});
  const db = new DatabaseSync(path.join(root,'bot.sqlite'));
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY,name TEXT,mode TEXT DEFAULT 'off',types TEXT DEFAULT '["text","image","file"]',keyword TEXT DEFAULT '#回報',active INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,group_id TEXT,body TEXT,status TEXT,error TEXT);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,group_id TEXT,text TEXT,due INTEGER,status TEXT,attempts INTEGER DEFAULT 0,error TEXT,created INTEGER);`);
  const api = async (url, opts={}, timeoutMs=30000) => {
    if (!token) throw new Error('尚未設定 Channel access token');
    return fetcher(url,{...opts,signal:AbortSignal.timeout(timeoutMs),headers:{Authorization:`Bearer ${token}`,...opts.headers}});
  };
  function ingest(events) {
    db.exec('BEGIN');
    try {
      for (const e of events) {
        const gid=e.source?.groupId;
        if (e.source?.type !== 'group' || !/^C[a-fA-F0-9]{32}$/.test(gid ?? '')) continue;
        db.prepare('INSERT OR IGNORE INTO groups(id,name) VALUES(?,?)').run(gid,gid);
        if (e.type==='leave' || e.type==='join') db.prepare('UPDATE groups SET active=? WHERE id=?').run(e.type==='join'?1:0,gid);
        if (e.type!=='message') continue;
        const g=db.prepare('SELECT * FROM groups WHERE id=?').get(gid);
        if (!g.active || g.mode==='off' || !JSON.parse(g.types).includes(e.message.type)) continue;
        if (g.mode==='keyword' && (e.message.type!=='text' || !e.message.text?.includes(g.keyword))) continue;
        const id=e.webhookEventId || e.message.id;
        if (typeof id!=='string') continue;
        // 不保存 replyToken；只保留可追溯的訊息欄位。
        const body=JSON.stringify({timestamp:e.timestamp,source:e.source,message:e.message});
        db.prepare("INSERT OR IGNORE INTO events VALUES(?,?,?,'pending',NULL)").run(id,gid,body);
      }
      db.exec('COMMIT');
    } catch(e) {db.exec('ROLLBACK');throw e;}
  }
  async function archive() {
    for (const row of db.prepare("SELECT * FROM events WHERE status='pending' LIMIT 10").all()) {
      let partial='';
      try {
        const e=JSON.parse(row.body), m=e.message;
        if (['image','video','audio','file'].includes(m.type)) {
          if (!/^\d+$/.test(m.id)) throw new Error('訊息 ID 格式不符');
          const res=await api(`https://api-data.line.me/v2/bot/message/${m.id}/content`,{},300000);
          if (!res.ok) throw new Error(`附件下載 HTTP ${res.status}`);
          if(!res.body)throw new Error('LINE 未回傳附件內容');
          const folder=path.join(root,'attachments',row.group_id);
          mkdirSync(folder,{recursive:true});
          const target=path.join(folder,attachmentName(m));
          partial=target+'.part';
          await pipeline(res.body,createWriteStream(partial));
          renameSync(partial,target);partial='';
          e.attachment=path.relative(root,target); // 原檔名保留於 message.fileName
        }
        db.prepare("UPDATE events SET body=?,status='saved',error=NULL WHERE id=?").run(JSON.stringify(e),row.id);
      } catch(e) {if(partial)rmSync(partial,{force:true});const timedOut=['AbortError','TimeoutError'].includes(e.name)||/timeout/i.test(e.message);db.prepare("UPDATE events SET status='failed',error=? WHERE id=?").run(timedOut?'附件下載超過 5 分鐘（影片可能過大或網路過慢）':e.message,row.id);}
    }
  }
  function saveGroup(g) {
    if (!['off','all','keyword'].includes(g.mode) || !Array.isArray(g.types) || g.types.some(t=>!['text','image','file','video','audio','location','sticker'].includes(t))) throw new Error('收件設定不正確');
    if (g.mode==='keyword' && !g.keyword?.trim()) throw new Error('請填關鍵字');
    if (!db.prepare('SELECT id FROM groups WHERE id=?').get(g.id)) throw new Error('找不到群組');
    db.prepare('UPDATE groups SET name=?,mode=?,types=?,keyword=? WHERE id=?').run(String(g.name).slice(0,100),g.mode,JSON.stringify(g.types),String(g.keyword ?? '').slice(0,100),g.id);
  }
  function queue(gid,text,due) {
    if (!db.prepare('SELECT id FROM groups WHERE id=? AND active=1').get(gid)) throw new Error('群組不存在或機器人已離開');
    if (typeof text!=='string' || !text.trim() || text.length>5000 || !Number.isFinite(due)) throw new Error('公告內容或時間不正確（最多 5000 字）');
    const id=randomUUID();
    db.prepare("INSERT INTO jobs VALUES(?,?,?,?,'pending',0,NULL,?)").run(id,gid,text,due,Date.now());return id;
  }
  async function sendDue(now=Date.now()) {
    if (!token) return;
    for (const j of db.prepare("SELECT * FROM jobs WHERE status='pending' AND due<=? ORDER BY due LIMIT 10").all(now)) {
      // 超過原定時間 10 分鐘或結果不明的舊公告，須人工確認。
      if (now-j.due>600000 || now-j.created>23*3600000 && j.attempts>0) {
        db.prepare("UPDATE jobs SET status='review',error='逾時，請確認後重新安排' WHERE id=?").run(j.id);continue;
      }
      if (!db.prepare('SELECT id FROM groups WHERE id=? AND active=1').get(j.group_id)) {
        db.prepare("UPDATE jobs SET status='failed',error='機器人已離開群組' WHERE id=?").run(j.id);continue;
      }
      db.prepare('UPDATE jobs SET attempts=attempts+1 WHERE id=?').run(j.id);
      try {
        const res=await api('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{'Content-Type':'application/json','X-Line-Retry-Key':j.id},body:JSON.stringify({to:j.group_id,messages:[{type:'text',text:j.text}]})});
        if (res.ok || res.status===409 && res.headers.get('x-line-accepted-request-id')) db.prepare("UPDATE jobs SET status='accepted',error=NULL WHERE id=?").run(j.id);
        else if (res.status===429 || res.status>=500) throw new Error(`LINE HTTP ${res.status}，稍後重試`);
        else db.prepare("UPDATE jobs SET status='failed',error=? WHERE id=?").run(`LINE HTTP ${res.status}`,j.id);
      } catch(e) {db.prepare('UPDATE jobs SET error=?,due=? WHERE id=?').run(e.message,now+60000,j.id);}
    }
  }
  return {db,ingest,archive,saveGroup,queue,sendDue};
}
