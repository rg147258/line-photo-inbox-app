import {randomUUID} from 'node:crypto';
import {validateRoot} from './naming.mjs';

const copy = value => structuredClone(value);
const builtins = [
  ['receivedAt','收到時間',true,false], ['project','工程名稱',true,true],
  ['location','位置／工項',true,true], ['note','備註',false,true],
  ['logo','LOGO',false,false],
];
export function defaultTemplate() {
  return {id:'default',name:'預設樣板',open:true,timeFormat:'YYYY-MM-DD HH:mm:ss',
    fields:builtins.map(([id,label,enabled,allowUserValue])=>({id,label,showLabel:true,defaultValue:'',enabled,allowUserValue,allowUserToggle:false})),
    appearance:{position:'bottom-right',x:0.5,y:0.5,margin:20,fontFamily:'Microsoft JhengHei',fontSize:24,color:'#FFFFFF',bold:false,lineSpacing:1.2,background:'block',backgroundColor:'#000000',backgroundOpacity:0.5,opacity:1,scale:'medium',maxWidthRatio:0.5,maxHeightRatio:0.5},
    logo:{data:null,width:15,opacity:1}};
}
function modeCheck(mode) {
  if (![5,10,30,'next'].includes(mode.minutes)||![1,5,10,null].includes(mode.count)) throw Error('拍照時間或張數不正確');
}
function validateTemplate(input) {
  const t=copy(input);
  if(typeof t.id!=='string'||!t.id||typeof t.name!=='string'||!t.name.trim()||typeof t.open!=='boolean'||!Array.isArray(t.fields))throw Error('樣板格式不正確');
  if(!t.fields.length)throw Error('至少要保留一個欄位');
  const seen=new Set();
  for(const f of t.fields){
    if(typeof f.id!=='string'||!f.id||seen.has(f.id)||typeof f.label!=='string'||!f.label.trim()||f.label.length>80||typeof f.defaultValue!=='string')throw Error('欄位格式不正確');
    if(f.id==='sender')throw Error('拍攝者欄位已停用');
    seen.add(f.id);
    for(const k of ['enabled','showLabel','allowUserValue','allowUserToggle'])if(typeof f[k]!=='boolean')throw Error('欄位權限格式不正確');
    if(['receivedAt','sender','logo'].includes(f.id)&&f.allowUserValue)throw Error('系統欄位不能由使用者填值');
  }
  if(!t.appearance||!t.logo)throw Error('缺少外觀或 LOGO 設定');
  delete t.logo.position;
  return t;
}

// 僅由本機受信任管理介面呼叫管理方法；傳入 LINE 事件只能使用偏好方法。
export function createSettings(db,{destination,allowInvalidDestination=false}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS photo_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photo_templates(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photo_preferences(account_id TEXT,user_id TEXT,body TEXT NOT NULL,PRIMARY KEY(account_id,user_id));`);
  if(!db.prepare('SELECT 1 FROM photo_settings WHERE key=?').get('global')){
    if(!destination&&!allowInvalidDestination)throw Error('必須提供已知文件資料夾或指定的收件目的地');
    // Desktop can retain a paused configuration so its management UI can repair it.
    if(!allowInvalidDestination)validateRoot(destination);
    const global={destination,naming:{parts:['date','time','sender','sequence'],preserveFileName:true},mode:{minutes:5,count:null},defaultTemplateId:'default'};
    db.prepare('INSERT INTO photo_settings VALUES(?,?)').run('global',JSON.stringify(global));
    db.prepare('INSERT INTO photo_templates VALUES(?,?)').run('default',JSON.stringify(defaultTemplate()));
  }
  // #26: persisted templates are upgraded in place. Receipt snapshots live in
  // inbox_events and are intentionally not rewritten, so queued photos keep
  // the exact template that was captured when they entered photo mode.
  const receivedAtDefault=defaultTemplate().fields.find(field=>field.id==='receivedAt');
  for(const row of db.prepare('SELECT id,body FROM photo_templates').all()){
    const template=JSON.parse(row.body);let changed=false;
    if(Array.isArray(template.fields)&&template.fields.some(field=>field.id==='sender')){
      template.fields=template.fields.filter(field=>field.id!=='sender');changed=true;
      if(!template.fields.length)template.fields=[copy(receivedAtDefault)];
    }
    if(template.logo&&Object.hasOwn(template.logo,'position')){delete template.logo.position;changed=true;}
    if(changed)db.prepare('UPDATE photo_templates SET body=? WHERE id=?').run(JSON.stringify(template),row.id);
  }
  const getGlobal=()=>JSON.parse(db.prepare('SELECT value FROM photo_settings WHERE key=?').get('global').value);
  function destinationError(){try{validateRoot(getGlobal().destination);return null;}catch(error){return error.message;}}
  const getTemplate=id=>{const r=db.prepare('SELECT body FROM photo_templates WHERE id=?').get(id);return r?JSON.parse(r.body):null;};
  function listTemplates({openOnly=false}={}){return db.prepare('SELECT body FROM photo_templates ORDER BY rowid').all().map(r=>JSON.parse(r.body)).filter(t=>!openOnly||t.open);}
  function updateGlobal(patch){
    if(Object.keys(patch).some(k=>!['destination','naming','mode','defaultTemplateId','autoCheckUpdates'].includes(k))||
       (Object.hasOwn(patch,'autoCheckUpdates')&&typeof patch.autoCheckUpdates!=='boolean'))throw Error('不允許的全體設定');
    const old=getGlobal(),g={...old,...copy(patch),naming:{...old.naming,...patch.naming},mode:{...old.mode,...patch.mode}};
    validateRoot(g.destination);modeCheck(g.mode);
    if(!Array.isArray(g.naming.parts)||!g.naming.parts.length||g.naming.parts.every(p=>p==='group')||g.naming.parts.some(p=>!['date','time','sender','group','sequence','original'].includes(p))||typeof g.naming.preserveFileName!=='boolean')throw Error('檔名組合不正確');
    if(!getTemplate(g.defaultTemplateId))throw Error('預設樣板不存在');
    db.prepare('UPDATE photo_settings SET value=? WHERE key=?').run(JSON.stringify(g),'global');return copy(g);
  }
  function saveTemplate(input){
    const t=validateTemplate({...input,id:input.id||randomUUID()});
    db.prepare('INSERT INTO photo_templates VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(t.id,JSON.stringify(t));return copy(t);
  }
  function cloneTemplate(id,name){const t=getTemplate(id);if(!t)throw Error('樣板不存在');return saveTemplate({...t,id:randomUUID(),name:name||`${t.name} 副本`});}
  function deleteTemplate(id){if(id===getGlobal().defaultTemplateId)throw Error('請先指定另一個預設樣板');if(!getTemplate(id))throw Error('樣板不存在');db.prepare('DELETE FROM photo_templates WHERE id=?').run(id);}
  function setDefault(id){return updateGlobal({defaultTemplateId:id});}
  function getPreferences(accountId,userId){const r=db.prepare('SELECT body FROM photo_preferences WHERE account_id=? AND user_id=?').get(accountId,userId);return r?JSON.parse(r.body):{};}
  function resolveSnapshot(accountId,userId){
    const g=getGlobal(),p=getPreferences(accountId,userId);
    const selected=p.templateId&&getTemplate(p.templateId);
    const fallback=getTemplate(g.defaultTemplateId);
    const t=selected?.open?selected:(fallback?.open?fallback:null);
    if(!t)return copy({...g,mode:{...g.mode,...p.mode},template:null,values:{},enabled:{}});
    const values={},enabled={};
    for(const f of t.fields){
      values[f.id]=f.allowUserValue&&Object.hasOwn(p.values||{},f.id)?p.values[f.id]:f.defaultValue;
      enabled[f.id]=f.allowUserToggle&&Object.hasOwn(p.enabled||{},f.id)?p.enabled[f.id]:f.enabled;
    }
    return copy({...g,mode:{...g.mode,...p.mode},template:t,values,enabled});
  }
  function updatePreferences(accountId,userId,patch){
    if(!accountId||!userId||Object.keys(patch).some(k=>!['templateId','values','enabled','mode'].includes(k)))throw Error('不允許的個人設定');
    const old=getPreferences(accountId,userId),p={...old,...copy(patch)};
    if(Object.hasOwn(patch,'templateId')){const t=getTemplate(patch.templateId);if(!t?.open)throw Error('樣板未開放或不存在');if(old.templateId!==patch.templateId){p.values={};p.enabled={};}}
    const t=getTemplate(p.templateId||getGlobal().defaultTemplateId);if(!t)throw Error('樣板不存在');
    if(p.templateId&&!t.open)throw Error('樣板未開放或不存在，請重新選擇或恢復預設');
    for(const key of ['values','enabled']){
      if(patch[key]&&(typeof patch[key]!=='object'||Array.isArray(patch[key])))throw Error('欄位設定不正確');
      p[key]={...(p[key]||{}),...(patch[key]||{})};
      for(const [id,value] of Object.entries(patch[key]||{})){
        const f=t.fields.find(f=>f.id===id);
        if(!f||!(key==='values'?f.allowUserValue:f.allowUserToggle)||typeof value!==(key==='values'?'string':'boolean'))throw Error('欄位未允許個人修改');
      }
    }
    p.mode={...old.mode,...patch.mode};modeCheck({...getGlobal().mode,...p.mode});
    db.prepare('INSERT INTO photo_preferences VALUES(?,?,?) ON CONFLICT(account_id,user_id) DO UPDATE SET body=excluded.body').run(accountId,userId,JSON.stringify(p));
    return resolveSnapshot(accountId,userId);
  }
  function resetPreferences(accountId,userId){db.prepare('DELETE FROM photo_preferences WHERE account_id=? AND user_id=?').run(accountId,userId);return resolveSnapshot(accountId,userId);}
  function exportTemplate(id){const t=getTemplate(id);if(!t)throw Error('樣板不存在');return JSON.stringify({version:1,template:t});}
  function importTemplate(json){const data=JSON.parse(json);if(data.version!==1)throw Error('樣板檔版本不正確');return saveTemplate({...data.template,id:randomUUID()});}
  return {getGlobal,destinationError,updateGlobal,getTemplate,listTemplates,saveTemplate,cloneTemplate,deleteTemplate,setDefault,getPreferences,updatePreferences,resetPreferences,resolveSnapshot,exportTemplate,importTemplate};
}
