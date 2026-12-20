import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fixture,cases,privateStrings,searchPrivateStrings} from './fixtures/photo-export.mjs';
import {sanitizeErrorExport} from '../photo-inbox/export-errors.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';

test('出口逐欄允許清單；合成舊 DB 原文不變，實際匯出檔零命中',async()=>{
 const {service,root}=fixture();
 try{
  const before=service.core.records(),rows=service.exportErrors();assert.equal(rows.length,cases.length);
  rows.forEach((r,i)=>{
   const c=cases[i];assert.equal(r.error,c.expected,c.label);assert.equal(r.redactedCount,c.count,c.label);
   assert.equal(r.id,createHash('sha256').update(before[i].id).digest('hex').slice(0,12));
   assert.equal(r.received,before[i].received);assert.equal(r.version,'photo-inbox-stage-1');
   assert.equal(r.reply,c.label==='reply 自由 safeCode'?'OTHER_ERROR':(c.reply??'not_attempted').toUpperCase());
   if(c.destination)assert.equal(r.destinationChange,c.count===2?'OTHER_ERROR':'INVALID_SNAPSHOT_ROOT');
  });
  const file=path.join(root,'export.json'),controller=createController({service,folder:root,dialogs:{save:async()=>file}});
  assert.equal(await controller.invoke('errors.export'),true);
  const serialized=readFileSync(file,'utf8');assert.deepEqual(JSON.parse(serialized),rows);
  for(const result of searchPrivateStrings(serialized))assert.deepEqual([result.rawMatches,result.escapedMatches,result.decodedMatches],[0,0,0],result.value);
  for(const result of searchPrivateStrings(JSON.stringify(before)))assert.ok(result.decodedMatches>0,'搜尋須能偵測合成 DB 中的原文：'+result.value);
  assert.deepEqual(service.core.records(),before,'出口不得修改本機資料庫');
  assert.deepEqual(await createController({service,folder:root,remote:true}).invoke('transfer.errors'),rows);
 }finally{await service.close();}
});

test('嚴格完整代碼長度、型別、空值；未知小寫不自動升大寫',()=>{
 const run=value=>sanitizeErrorExport({version:'test',id:'hash',received:0,error:value});
 for(const value of ['A','A'.repeat(65),'ENOENT\n','ENOENT\r','ENOENT\r\n',' ENOENT','ENOENT ','error','sent',0,false,{},['ENOENT'],undefined])assert.deepEqual([run(value).error,run(value).redactedCount],['OTHER_ERROR',1]);
 for(const value of ['AB','A'.repeat(64),'LINE_HTTP_401','OTHER_ERROR'])assert.deepEqual([run(value).error,run(value).redactedCount],[value,0]);
 assert.deepEqual([run(null).error,run(null).redactedCount],[null,0]);
 assert.equal(run('浮水印失敗:'+'A'.repeat(64)).error,'OTHER_ERROR');
});

test('選單與回覆固定映射，不信任自由值或額外欄位',()=>{
 const base={version:'test',id:'rich-menu',received:0,error:'LINE_HTTP_401'};
 for(const stage of ['credentials','list','create','image','default','cleanup','complete'])assert.equal(sanitizeErrorExport({...base,stage}).stage,stage.toUpperCase());
 for(const reply of ['sent','not_attempted','missing_token','expired','already_used','unknown','failed_or_unknown','image_unavailable'])assert.equal(sanitizeErrorExport({...base,reply}).reply,reply.toUpperCase());
 for(const reply of ['PUBLIC_IMAGE_TOO_LARGE','PUBLIC_IMAGE_PREVIEW_TOO_LARGE','PUBLIC_BASE_URL_INVALID','PUBLIC_IMAGE_NOT_READY','PUBLIC_IMAGE_FORMAT_UNSUPPORTED','PUBLIC_IMAGE_PROCESSING_FAILED','PUBLIC_IMAGE_STAGING_UNAVAILABLE','PUBLIC_IMAGE_CLEANUP_FAILED','IMAGE_PUBLISHER_UNAVAILABLE'])assert.equal(sanitizeErrorExport({...base,reply}).reply,reply);
 const row=sanitizeErrorExport({...base,error:'text',stage:privateStrings[0],reply:privateStrings[1],destinationChange:privateStrings[2],secret:'must not be exported'});
 assert.equal(row.redactedCount,4);assert.equal(row.stage,'OTHER_ERROR');assert.equal(row.reply,'OTHER_ERROR');assert.equal(row.destinationChange,'OTHER_ERROR');assert.equal(Object.hasOwn(row,'secret'),false);
});
