import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import {createSettings,defaultTemplate} from '../photo-inbox/settings.mjs';

function fixture(){const db=new DatabaseSync(':memory:');return {db,s:createSettings(db,{destination:path.join(os.tmpdir(),'synthetic-inbox')})};}
test('A16/A17 初始樣板、個人欄位、開關、資料隔離及快照',()=>{
 const {db,s}=fixture();try{
  const initial=s.resolveSnapshot('account','one');
  assert.deepEqual(initial.mode,{minutes:5,count:null});
  assert.deepEqual(initial.template.fields.filter(f=>f.enabled).map(f=>f.id),['receivedAt','project','location']);
  const t=s.getTemplate('default');t.fields.push({id:'inspector',label:'監造單位',showLabel:true,defaultValue:'合成監造',enabled:true,allowUserValue:true,allowUserToggle:true});
  t.fields.reverse();s.saveTemplate(t);
  s.updatePreferences('account','one',{values:{inspector:'合成工程團隊'},enabled:{inspector:false},mode:{minutes:10,count:5}});
  const first=s.resolveSnapshot('account','one');
  assert.equal(first.values.inspector,'合成工程團隊');assert.equal(first.enabled.inspector,false);
  assert.equal(first.template.fields[0].id,'inspector');assert.equal(s.resolveSnapshot('account','two').values.inspector,'合成監造');
  assert.equal(s.resolveSnapshot('other-account','one').values.inspector,'合成監造');
  assert.throws(()=>s.updatePreferences('account','one',{values:{sender:'冒用'}}),/未允許/);
  assert.throws(()=>s.updatePreferences('account','one',{enabled:{receivedAt:false}}),/未允許/);
  assert.throws(()=>s.updatePreferences('account','one',{destination:'forbidden'}),/不允許/);
  s.updatePreferences('account','one',{values:{inspector:'新值'}});
  assert.equal(first.values.inspector,'合成工程團隊');
  s.resetPreferences('account','one');assert.equal(s.resolveSnapshot('account','one').values.inspector,'合成監造');
 }finally{db.close();}
});
test('A17/A20 樣板複製改名刪除、開放範圍及過期選項拒絕',()=>{
 const {db,s}=fixture();try{
  const t=s.cloneTemplate('default','另一樣板');assert.notEqual(t.id,'default');
  s.updatePreferences('a','u',{templateId:t.id});const snapshot=s.resolveSnapshot('a','u');
  s.saveTemplate({...t,name:'改名',open:false});
  assert.equal(s.listTemplates({openOnly:true}).some(x=>x.id===t.id),false);
  assert.throws(()=>s.updatePreferences('a','u',{templateId:t.id}),/未開放/);
  assert.throws(()=>s.updatePreferences('a','u',{values:{location:'取消開放後修改'}}),/未開放/);
  assert.equal(s.resolveSnapshot('a','u').template.id,'default');
  assert.equal(snapshot.template.name,'另一樣板');
  s.deleteTemplate(t.id);assert.equal(snapshot.template.id,t.id);assert.equal(s.getTemplate(t.id),null);
  assert.throws(()=>s.deleteTemplate('default'),/另一個預設/);
  const newDefault=s.cloneTemplate('default','新全體預設');s.setDefault(newDefault.id);s.deleteTemplate('default');
  assert.equal(s.resetPreferences('a','u').template.id,newDefault.id);
 }finally{db.close();}
});
test('A12/A19 全體設定快照、資料匯出匯入及收到時間可改名',()=>{
 const {db,s}=fixture();try{
  const snapshot=s.resolveSnapshot('a','u');
  s.updateGlobal({mode:{minutes:'next',count:1},naming:{parts:['original']}});
  assert.equal(snapshot.mode.minutes,5);assert.equal(s.resolveSnapshot('a','u').mode.minutes,'next');
  assert.throws(()=>s.updateGlobal({mode:{minutes:0}}),/不正確/);
  assert.throws(()=>s.updateGlobal({naming:{parts:[]}}),/不正確/);
  const t=s.getTemplate('default');t.fields[0].label='拍攝時間';t.fields[0].showLabel=false;s.saveTemplate(t);
  assert.equal(s.getTemplate('default').fields[0].label,'拍攝時間');assert.equal(s.getTemplate('default').fields[0].showLabel,false);
  t.logo.data='synthetic-base64';t.logo.width=20;s.saveTemplate(t);
  const other=fixture();try{const imported=other.s.importTemplate(s.exportTemplate('default'));assert.notEqual(imported.id,'default');assert.deepEqual({...imported,id:'default'},s.getTemplate('default'));}finally{other.db.close();}
 }finally{db.close();}
});
test('#21 刪除自訂欄位後不再解析舊 LINE 自填值，既有快照不變',()=>{
 const {db,s}=fixture();try{
  const t=s.getTemplate('default');t.fields.push({id:'custom-inspection',label:'查驗項目',showLabel:true,defaultValue:'預設查驗',enabled:true,allowUserValue:true,allowUserToggle:true});s.saveTemplate(t);
  s.updatePreferences('account','user',{values:{'custom-inspection':'使用者查驗'},enabled:{'custom-inspection':false}});
  const active=s.resolveSnapshot('account','user');assert.equal(active.values['custom-inspection'],'使用者查驗');assert.equal(active.enabled['custom-inspection'],false);
  t.fields=t.fields.filter(f=>f.id!=='custom-inspection');s.saveTemplate(t);
  const after=s.resolveSnapshot('account','user');assert.equal(Object.hasOwn(after.values,'custom-inspection'),false);assert.equal(Object.hasOwn(after.enabled,'custom-inspection'),false);assert.equal(after.template.fields.some(f=>f.id==='custom-inspection'),false);
  assert.equal(active.values['custom-inspection'],'使用者查驗');assert.equal(active.template.fields.some(f=>f.id==='custom-inspection'),true);
  assert.throws(()=>s.updatePreferences('account','user',{values:{'custom-inspection':'失效值'}}),/未允許/);
 }finally{db.close();}
});
test('#24 內建欄位可移除，但至少保留一欄且 id、名稱仍受驗證',()=>{
 const {db,s}=fixture();try{
  const t=s.getTemplate('default');t.fields=t.fields.filter(f=>!['receivedAt','sender','logo','project','location'].includes(f.id));assert.equal(s.saveTemplate(t).fields.length,1);
  assert.throws(()=>s.saveTemplate({...t,fields:[]}),/至少要保留一個欄位/);
  assert.throws(()=>s.saveTemplate({...t,fields:[t.fields[0],{...t.fields[0]}]}),/欄位格式不正確/);
  assert.throws(()=>s.saveTemplate({...t,fields:[{...t.fields[0],label:'   '}]}),/欄位格式不正確/);
  assert.throws(()=>s.saveTemplate({...t,fields:[{...t.fields[0],label:'欄'.repeat(81)}]}),/欄位格式不正確/);
 }finally{db.close();}
});
test('#24 刪除有 LINE 自填值與個人開關的內建欄位後不再使用，既有快照保留',()=>{
 const {db,s}=fixture();try{
  const t=s.getTemplate('default'),project=t.fields.find(f=>f.id==='project');project.allowUserToggle=true;s.saveTemplate(t);
  s.updatePreferences('account','user',{values:{project:'使用者工程'},enabled:{project:false}});const active=s.resolveSnapshot('account','user');
  t.fields=t.fields.filter(f=>f.id!=='project');s.saveTemplate(t);const after=s.resolveSnapshot('account','user');
  assert.equal(Object.hasOwn(after.values,'project'),false);assert.equal(Object.hasOwn(after.enabled,'project'),false);assert.equal(after.template.fields.some(f=>f.id==='project'),false);
  assert.equal(active.values.project,'使用者工程');assert.equal(active.enabled.project,false);assert.equal(active.template.fields.some(f=>f.id==='project'),true);
  assert.throws(()=>s.updatePreferences('account','user',{values:{project:'失效值'}}),/未允許/);
 }finally{db.close();}
});
test('#26 舊樣板升級移除拍攝者與 logo.position，只有拍攝者時補收到時間',()=>{
 const db=new DatabaseSync(':memory:');try{
  db.exec(`CREATE TABLE photo_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE photo_templates(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE photo_preferences(account_id TEXT,user_id TEXT,body TEXT NOT NULL,PRIMARY KEY(account_id,user_id));`);
  const destination=path.join(os.tmpdir(),'synthetic-inbox'),global={destination,naming:{parts:['date','time','sender','sequence'],preserveFileName:true},mode:{minutes:5,count:null},defaultTemplateId:'default'};
  db.prepare('INSERT INTO photo_settings VALUES(?,?)').run('global',JSON.stringify(global));
  const old=defaultTemplate(),sender={id:'sender',label:'拍攝者',showLabel:true,defaultValue:'',enabled:true,allowUserValue:false,allowUserToggle:true};
  old.fields.splice(1,0,sender);old.logo.position='top-left';
  db.prepare('INSERT INTO photo_templates VALUES(?,?)').run('default',JSON.stringify(old));
  db.prepare('INSERT INTO photo_templates VALUES(?,?)').run('sender-only',JSON.stringify({...old,id:'sender-only',fields:[sender],logo:{...old.logo,position:'bottom-right'}}));
  const s=createSettings(db);for(const id of ['default','sender-only']){const upgraded=s.getTemplate(id);assert.equal(upgraded.fields.some(field=>field.id==='sender'),false);assert.equal(Object.hasOwn(upgraded.logo,'position'),false);}
  assert.deepEqual(s.getTemplate('sender-only').fields.map(field=>field.id),['receivedAt']);
 }finally{db.close();}
});
test('#26 settings 拒絕新增或匯入拍攝者，預設樣板也不再提供',()=>{
 const {db,s}=fixture();try{
  const template=s.getTemplate('default');assert.equal(template.fields.some(field=>field.id==='sender'),false);
  const sender={id:'sender',label:'拍攝者',showLabel:true,defaultValue:'',enabled:true,allowUserValue:false,allowUserToggle:false};
  assert.throws(()=>s.saveTemplate({...template,fields:[...template.fields,sender]}),/拍攝者欄位已停用/);
  assert.throws(()=>s.importTemplate(JSON.stringify({version:1,template:{...template,fields:[sender]}})),/拍攝者欄位已停用/);
 }finally{db.close();}
});
