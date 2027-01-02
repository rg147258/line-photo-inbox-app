import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {verifyReleaseManifest,verifySignedUpdate} from '../photo-inbox/installer/client.mjs';

test('發行簽章核對版本、檔名、大小、SHA-256 及更新說明',async t=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const root=await mkdtemp(path.join(tmpdir(),'pi-release-verify-'));
 const current='0.5.9';
 const bytes=Buffer.from('synthetic release package, never executed');
 const releaseFields=(version,fileBytes=bytes)=>({
  version,filename:`LINEPhotoInbox-${version}-Setup.exe`,size:fileBytes.length,
  sha256:createHash('sha256').update(fileBytes).digest('hex'),notes:'改善收件！\n第二行說明。'
 });
 const signFields=fields=>({...fields,signature:sign(null,Buffer.from(JSON.stringify(fields),'utf8'),privateKey).toString('base64')});
 const fields=releaseFields('0.5.10');
 const signed=signFields(fields);
 const installer=path.join(root,fields.filename);
 await writeFile(installer,bytes);

 const verify=(file=installer,manifest=signed,version=current)=>verifySignedUpdate(file,JSON.stringify(manifest),version,publicKey);
 const stillReceiving=/目前仍是 0\.5\.9，收件照常/;
 const reject=async (promise,reason)=>await assert.rejects(promise,error=>{
  assert.match(error.message,reason);
  assert.match(error.message,stillReceiving);
  return true;
 });

 await t.test('未設定金鑰直接回未啟用，無須解析資訊或讀取安裝檔',async()=>{
  const expected={available:false,message:'發行更新未啟用，目前仍是 0.5.9，收件照常'};
  assert.deepEqual(verifyReleaseManifest('不是 JSON',current,null),expected);
  assert.deepEqual(await verifySignedUpdate(path.join(root,'missing.exe'),'不是 JSON',current,null),expected);
 });

 await t.test('正確的簽章可核對，只重排欄位及排版仍可通過',async()=>{
  assert.deepEqual(await verify(),{available:true,...fields});
  const reordered=Object.fromEntries(Object.entries(signed).reverse());
  assert.deepEqual(verifyReleaseManifest(JSON.stringify(reordered,null,2),current,publicKey),{available:true,...fields});
 });

 await t.test('只改一個 byte 或實際檔案大小不符，皆拒絕',async()=>{
  const changed=Buffer.from(bytes);
  changed[0]^=1;
  try{
   await writeFile(installer,changed);
   await reject(verify(),/SHA-256/);
   await writeFile(installer,bytes.subarray(1));
   await reject(verify(),/大小不符/);
  }finally{await writeFile(installer,bytes);}
 });

 await t.test('錯誤簽章、另一把公鑰、錯誤演算法的公鑰皆拒絕',async()=>{
  const changed=Buffer.from(signed.signature,'base64');
  changed[0]^=1;
  await reject(verify(installer,{...signed,signature:changed.toString('base64')}),/簽章/);
  const otherKey=generateKeyPairSync('ed25519').publicKey;
  await reject(verifySignedUpdate(installer,JSON.stringify(signed),current,otherKey),/簽章/);
  const wrongAlgorithm=generateKeyPairSync('x25519').publicKey;
  await reject(verifySignedUpdate(installer,JSON.stringify(signed),current,wrongAlgorithm),/公開金鑰/);
 });

 await t.test('改動已簽欄位或把舊版簽章套在新版包上，皆拒絕',async()=>{
  await reject(verify(installer,{...signed,notes:signed.notes.replace('善','進')}),/簽章/);
  await reject(verify(installer,{...signed,size:signed.size+1}),/簽章/);
  await reject(verify(installer,{...signed,sha256:'0'.repeat(64)}),/簽章/);
  await reject(verify(installer,{...signed,version:'0.5.11',filename:'LINEPhotoInbox-0.5.11-Setup.exe'}),/簽章/);
  const old=signFields(releaseFields('0.5.8',Buffer.from('previous synthetic package')));
  await reject(verify(installer,{...signed,signature:old.signature}),/簽章/);
 });

 await t.test('較舊、相同、版本格式不符，皆拒絕',async()=>{
  for(const [version,reason] of [['0.5.8',/較舊/],['0.5.9',/相同/]]){
   const update=await verify(installer,signFields(releaseFields(version)));
   assert.equal(update.available,false);
   assert.match(update.message,reason);
   assert.match(update.message,stillReceiving);
  }
  await reject(verify(installer,signFields(releaseFields('0.5.10-rc.1'))),/格式/);
 });

 await t.test('多餘、缺少或重複欄位，皆拒絕',async()=>{
  const extra={...signed,extra:true};
  const {notes,...missing}=signed;
  await reject(verify(installer,extra),/格式/);
  await reject(verify(installer,missing),/格式/);
  const duplicate=JSON.stringify(signed).replace('{','{"notes":"重複欄位",');
  await reject(verifySignedUpdate(installer,duplicate,current,publicKey),/格式/);
 });

 await t.test('路徑混入檔名，或同內容被改成另一個檔名，皆拒絕',async()=>{
  const unsafe=signFields({...fields,filename:`..\\${fields.filename}`});
  await reject(verify(installer,unsafe),/檔名/);
  const renamed=path.join(root,'renamed.exe');
  await writeFile(renamed,bytes);
  await reject(verify(renamed),/檔名/);
 });
});
