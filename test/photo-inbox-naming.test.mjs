import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {buildPaths,nextSequence,safeName,validateRoot} from '../photo-inbox/naming.mjs';
const input={root:path.join(os.tmpdir(),'synthetic-inbox'),event:{webhookEventId:'event1',source:{type:'user',userId:'synthetic-user'},message:{type:'image',id:'1'}},senderName:'合成人員',receivedAt:Date.parse('2026-11-27T16:00:00Z'),sequence:1};
test('A11 Windows 禁用名稱、超長中文與 UTF-16、穿越阻擋',()=>{
 for(const n of ['CON','nul.txt','LPT1.jpg','COM¹.txt'])assert.match(safeName(n),/^_/);
 assert.equal(safeName('a<>:"/\\|?*\0. '),'a__________');
 const a=buildPaths({...input,senderName:'長中文字'.repeat(100)});assert.ok(a.fileName.length<=120);assert.ok(a.watermarkPath.length<=240);assert.equal(a.date,'2026-11-28');
 const f=structuredClone(input);f.event.message={type:'file',id:'1',fileName:'../escape.txt'};assert.throws(()=>buildPaths(f),/穿越/);
 assert.throws(()=>validateRoot(path.join(input.root,'x'.repeat(140))),/128/);
 assert.throws(()=>buildPaths({...input,config:{parts:['group']}}),/空/);
});
test('A11 同名人／群組、原始名稱對照與同秒序號原子分配',()=>{
 const db=new DatabaseSync(':memory:');try{
  const seq=Array.from({length:50},()=>nextSequence(db,'same-second'));assert.equal(new Set(seq).size,50);
  const paths=seq.map(sequence=>buildPaths({...input,sequence}));assert.equal(new Set(paths.map(p=>p.originalPath)).size,50);
  const custom=buildPaths({...input,config:{parts:['sender']}});const custom2=buildPaths({...input,event:{...input.event,webhookEventId:'event2'},config:{parts:['sender']}});assert.notEqual(custom.originalPath,custom2.originalPath);assert.match(custom.watermarkPath,/_浮水印\.jpg$/);
  const another=structuredClone(input);another.event.source.userId='other-user';assert.notEqual(buildPaths(input).directory,buildPaths(another).directory);
  const file=structuredClone(input);file.event.message={type:'file',id:'1',fileName:'合成報告.pdf'};
  assert.equal(buildPaths(file).fileName,'合成報告.pdf');assert.equal(buildPaths(file).originalName,'合成報告.pdf');assert.equal(buildPaths({...file,sequence:2}).fileName,'合成報告_2.pdf');
  const g=structuredClone(input);g.event.source={type:'group',groupId:'g1',userId:'sender'};const g2=structuredClone(g);g2.event.source.groupId='g2';assert.notEqual(buildPaths({...g,groupName:'同名群組'}).directory,buildPaths({...g2,groupName:'同名群組'}).directory);
 }finally{db.close();}
});
test('文字訊息固定使用每日文字紀錄檔名，不受自訂命名或序號影響',()=>{
 const text={...input,event:{...input.event,message:{type:'text',id:'text-1'}}};
 const first=buildPaths({...text,sequence:1,config:{parts:['sender','sequence']}});
 const later=buildPaths({...text,sequence:99,config:{parts:['original']}});
 assert.equal(first.fileName,'2026-11-28_文字紀錄.txt');
 assert.equal(first.originalPath,later.originalPath);
});
test('#26 浮水印移除拍攝者不影響檔名的傳送者',()=>{
 const result=buildPaths({...input,config:{parts:['date','sender','sequence']}});
 assert.match(result.fileName,/20261128_合成人員_1\.jpg$/);
});
