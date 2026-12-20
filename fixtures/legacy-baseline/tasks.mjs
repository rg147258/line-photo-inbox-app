import {randomUUID} from 'node:crypto';
export const STATUSES=['todo','doing','blocked','done','cancelled'];
export const OPEN_STATUSES=['todo','doing','blocked'];
// 期限以台灣日期判定，避免伺服器時區造成逾期誤判。
export const todayTW=(now=Date.now())=>new Date(now+8*3600000).toISOString().slice(0,10);
export const addDays=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const isOverdue=(t,now=Date.now())=>Boolean(t.due)&&t.due<todayTW(now)&&OPEN_STATUSES.includes(t.status);
export const isDueSoon=(t,days=3,now=Date.now())=>Boolean(t.due)&&!isOverdue(t,now)&&t.due<=addDays(todayTW(now),days)&&OPEN_STATUSES.includes(t.status);
export const formatCode=n=>'T-'+String(n).padStart(3,'0');

export function taskStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY,group_id TEXT,title TEXT NOT NULL,owner TEXT NOT NULL,due TEXT NOT NULL,status TEXT NOT NULL,progress INTEGER NOT NULL,note TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,completed INTEGER);
    CREATE TABLE IF NOT EXISTS task_history(id INTEGER PRIMARY KEY,task_id TEXT NOT NULL,snapshot TEXT NOT NULL,at INTEGER NOT NULL);`);
  // 既有資料庫補上短編號欄位，並依建立順序回填，讓 LINE 回報有可指定的編號。
  const columns=db.prepare('PRAGMA table_info(tasks)').all().map(c=>c.name);
  if(!columns.includes('seq')) {
    db.exec('ALTER TABLE tasks ADD COLUMN seq INTEGER');
    let n=0;
    for(const row of db.prepare('SELECT id FROM tasks ORDER BY created,id').all())
      db.prepare('UPDATE tasks SET seq=? WHERE id=?').run(++n,row.id);
  }
  // 歸檔欄位：有時間戳代表已歸檔，從清單隱藏但資料與修改紀錄都保留。
  if(!columns.includes('archived'))db.exec('ALTER TABLE tasks ADD COLUMN archived INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_seq ON tasks(seq)');
  const nextSeq=()=>(db.prepare('SELECT MAX(seq) AS m FROM tasks').get().m||0)+1;
  const withCode=t=>t&&{...t,code:formatCode(t.seq)};

  function save(input) {
    const text=(key,max)=>{if(typeof input[key]!=='string'||input[key].length>max)throw Error('欄位格式或長度不正確');return input[key].trim();};
    const title=text('title',200),owner=text('owner',100),note=text('note',3000),due=text('due',10);
    if(!title)throw Error('請填工作名稱');
    if(due && (!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))throw Error('期限日期不正確');
    if(!STATUSES.includes(input.status))throw Error('工作狀態不正確');
    if(!Number.isInteger(input.progress)||input.progress<0||input.progress>100)throw Error('進度須為 0 到 100 的整數');
    const progress=input.status==='done'?100:input.status==='todo'?0:input.progress;
    if(input.status!=='done'&&input.status!=='cancelled'&&progress===100)throw Error('進度 100% 請選已完成');
    const groupId=input.groupId||null;
    if(groupId&&!db.prepare('SELECT id FROM groups WHERE id=?').get(groupId))throw Error('找不到指定群組');
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=input.id?db.prepare('SELECT * FROM tasks WHERE id=?').get(input.id):null;
      if(input.id&&!old)throw Error('工作不存在');
      if(old?.archived)throw Error('此工作已歸檔，請先還原再編輯');
      if(old&&old.version!==input.version)throw Error('此工作已被更新，請重新整理後再編輯');
      const now=Date.now(),id=old?.id||randomUUID();
      const row={id,group_id:groupId,title,owner,due,status:input.status,progress,note,version:(old?.version||0)+1,created:old?.created||now,updated:now,completed:input.status==='done'?(old?.completed||now):null,seq:old?.seq??nextSeq()};
      db.prepare(`INSERT INTO tasks(id,group_id,title,owner,due,status,progress,note,version,created,updated,completed,seq)
        VALUES(@id,@group_id,@title,@owner,@due,@status,@progress,@note,@version,@created,@updated,@completed,@seq)
        ON CONFLICT(id) DO UPDATE SET group_id=excluded.group_id,title=excluded.title,owner=excluded.owner,due=excluded.due,status=excluded.status,progress=excluded.progress,note=excluded.note,version=excluded.version,updated=excluded.updated,completed=excluded.completed`).run(row);
      db.prepare('INSERT INTO task_history(task_id,snapshot,at) VALUES(?,?,?)').run(id,JSON.stringify({...row,code:formatCode(row.seq)}),now);
      db.exec('COMMIT');return withCode(row);
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  const list=()=>db.prepare('SELECT * FROM tasks WHERE archived IS NULL ORDER BY updated DESC,id').all().map(withCode);
  const archived=()=>db.prepare('SELECT * FROM tasks WHERE archived IS NOT NULL ORDER BY archived DESC').all().map(withCode);
  const bySeq=seq=>withCode(db.prepare('SELECT * FROM tasks WHERE seq=?').get(seq));
  // 歸檔不刪資料：工作從清單隱藏，修改紀錄與回報紀錄原樣保留，可隨時還原。
  function setArchived(id,on) {
    const row=db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    if(!row)throw Error('工作不存在');
    if(Boolean(row.archived)===Boolean(on))throw Error(on?'此工作已在歸檔區':'此工作未歸檔');
    const now=Date.now();
    db.prepare('UPDATE tasks SET archived=?,updated=? WHERE id=?').run(on?now:null,now,id);
    const after=db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    db.prepare('INSERT INTO task_history(task_id,snapshot,at) VALUES(?,?,?)')
      .run(id,JSON.stringify({...after,code:formatCode(after.seq),action:on?'歸檔':'還原'}),now);
    return withCode(after);
  }
  // 逾期／即將到期清單，可限定單一群組，供管理頁與提醒草稿使用。
  function overdue(groupId,{days=3,now=Date.now()}={}) {
    const rows=(groupId
      ?db.prepare('SELECT * FROM tasks WHERE group_id=? AND archived IS NULL').all(groupId)
      :db.prepare('SELECT * FROM tasks WHERE archived IS NULL').all()).map(withCode);
    const by=(a,b)=>(a.due||'').localeCompare(b.due||'')||a.seq-b.seq;
    return {overdue:rows.filter(t=>isOverdue(t,now)).sort(by),soon:rows.filter(t=>isDueSoon(t,days,now)).sort(by)};
  }
  return {save,list,archived,setArchived,bySeq,overdue,history:id=>db.prepare('SELECT snapshot,at FROM task_history WHERE task_id=? ORDER BY id DESC').all(id)};
}

// 逾期提醒草稿。只列事實欄位，不加催促語句，送出前由管理者過目。
export function buildOverdueMessage({overdue=[],soon=[]},{groupName='',today=todayTW()}={}) {
  if(!overdue.length&&!soon.length)return null;
  const line=t=>`${t.code}｜${t.title}｜負責人：${t.owner||'未指定'}｜期限：${t.due}｜進度：${t.progress}%`;
  const parts=[`【工作進度提醒】${today}${groupName?'｜'+groupName:''}`];
  if(overdue.length)parts.push('已逾期：\n'+overdue.map(line).join('\n'));
  if(soon.length)parts.push('即將到期：\n'+soon.map(line).join('\n'));
  parts.push('回報格式：#回報 工作編號 進度% 說明');
  return parts.join('\n\n').slice(0,4900);
}
