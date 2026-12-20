import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, renameSync} from 'node:fs';
import {lstat, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, unlink, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {createCanvas} from '@napi-rs/canvas';
import {createPhotoInbox, MAX_IMAGE_PIXELS} from '../photo-inbox/core.mjs';
import {createFolderImporter} from '../photo-inbox/folder-import.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';

const user = 'U' + '1'.repeat(32);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const photoCanvas = createCanvas(12, 8);
const photoContext = photoCanvas.getContext('2d');
function photo(index, format = 'image/png') {
  photoContext.fillStyle = '#' + index.toString(16).padStart(6, '0');
  photoContext.fillRect(0, 0, 12, 8);
  return photoCanvas.toBuffer(format);
}

async function fixture(t, {useJunction, ...options} = {}) {
  const temp = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(temp, 'lpi21-'));
  const source = path.join(root, 'source');
  const archive = path.join(root, 'out');
  const destination = useJunction ? path.join(root,'out-alias') : archive;
  const appData = path.join(root, 'data');
  mkdirSync(source);
  mkdirSync(archive);
  if(useJunction)await symlink(archive,destination,process.platform==='win32'?'junction':'dir');
  const incoming = new Map();
  const replies = [];
  const line = {
    download: async message => new Response(incoming.get(message.id)),
    reply: async (...args) => {replies.push(args);},
  };
  const core = createPhotoInbox({appData, destination, line});
  core.setUser(user, {name:'合成人員', state:'approved'});
  const importer = createFolderImporter({db:core.db, getDestination:()=>destination, ...options});
  t.after(async () => {
    await importer.shutdown();
    core.close();
    const actual = await realpath(root);
    assert.equal(path.dirname(actual), temp);
    assert.match(path.basename(actual), /^lpi21-[A-Za-z0-9]+$/);
    await rm(actual, {recursive:true});
  });
  const labels = {source, group:'虛構群組', album:'試驗相簿'};
  function event(id, bytes) {
    incoming.set(id, bytes);
    return {type:'message', webhookEventId:id, timestamp:Date.now(), source:{type:'user',userId:user},
      message:{id,type:'image'}};
  }
  return {root, source, destination, appData, core, importer, replies, labels, event};
}

async function snapshot(dir, relative = '') {
  const result = [];
  for (const entry of (await readdir(path.join(dir,relative))).sort()) {
    const name = path.join(relative,entry);
    const target = path.join(dir,name);
    const stat = await lstat(target,{bigint:true});
    if (stat.isDirectory()) result.push(...await snapshot(dir,name));
    else result.push({name, size:stat.size, sha:sha256(await readFile(target)), modified:stat.mtimeNs});
  }
  return result;
}

async function until(read, expected, timeout = 240000) {
  const end = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (expected(value)) return value;
    await delay(timeout>240000?250:25);
  } while (Date.now() < end);
  assert.fail('測試狀態未到達預期：' + JSON.stringify(value));
}
const finish = (importer,id) => until(()=>importer.status(id,0), row=>row.state!=='running');
async function execute(importer, preview) {
  importer.start(preview.id);
  return finish(importer,preview.id);
}

test('匯入預覽無寫檔，內容去重、原始資料完整，再匯入新增 0 張',async t=>{
  const f=await fixture(t);
  const botBytes=photo(10,'image/jpeg');
  const event=f.event('existing-bot-photo',botBytes);
  assert.deepEqual(f.core.ingest([event]),{accepted:1});
  await f.core.drain();
  const originalBot = f.core.record(event.webhookEventId);
  assert.equal(originalBot.status,'saved');
  const a=photo(11), b=photo(12);
  const nested=path.join(f.source,'子資料夾');
  mkdirSync(nested);
  await Promise.all([
    writeFile(path.join(f.source,'同名.png'),a),
    writeFile(path.join(f.source,'同內容不同名稱.png'),a),
    writeFile(path.join(f.source,'Bot原圖.jpg'),botBytes),
    writeFile(path.join(nested,'同名.png'),b),
  ]);
  const first=await f.importer.scan(f.labels);
  assert.equal(first.total,3);
  assert.equal(first.pending,1);
  assert.equal(first.duplicate,2);
  assert.equal(existsSync(first.directory),false);
  assert.equal(f.importer.history().length,0);
  const before=await snapshot(f.source);
  const full=await f.importer.scan({...f.labels,recursive:true});
  assert.deepEqual([full.total,full.pending,full.duplicate],[4,2,2]);
  const imported=await execute(f.importer,full);
  assert.deepEqual([imported.state,imported.added,imported.duplicate,imported.failed],['completed',2,2,0]);
  const saved=await snapshot(full.directory);
  assert.deepEqual(new Set(saved.map(file=>file.sha)),new Set([sha256(a),sha256(b)]));
  const repeat=await execute(f.importer,await f.importer.scan({...f.labels,recursive:true}));
  assert.deepEqual([repeat.added,repeat.duplicate],[0,4]);
  assert.deepEqual(await snapshot(f.source),before);
  assert.deepEqual(await snapshot(full.directory),saved);
  const controller=createController({service:{core:f.core,exportErrors:()=>[]},folder:f.appData,remote:true});
  const receipt=await controller.invoke('receipts.list',{scope:'manual'});
  assert.equal(receipt.total,2);
  assert.ok(receipt.rows.every(row=>row.scope==='manual'&&Number.isFinite(row.imported_at)&&row.received===undefined));
  assert.equal(await controller.invoke('file.open',{id:receipt.rows[0].id,variant:'original_path'}),receipt.rows[0].original_path);
  assert.equal(f.core.record(event.webhookEventId).original_path,originalBot.original_path);
  assert.equal(f.replies.length,0);
  t.diagnostic('首匯 2 張、同內容重複 2 張，含 1 張假 LINE 已收原圖。重跑新增 0 張。來源 4 張逐張比對大小、SHA-256 與奈秒修改時間一致。');
});

test('同名不同內容產生編號並保留兩張完整原圖', async t=>{
  const f=await fixture(t);
  const a=photo(21), b=photo(22);
  const nested=path.join(f.source,'巢狀');
  mkdirSync(nested);
  await Promise.all([writeFile(path.join(f.source,'原照.png'),a),writeFile(path.join(nested,'原照.png'),b)]);
  const preview=await f.importer.scan({...f.labels,recursive:true});
  const completed=await execute(f.importer,preview);
  assert.equal(completed.added,2);
  const files=await snapshot(completed.directory);
  assert.deepEqual(files.map(file=>file.name),['原照.png','原照_2.png']);
  assert.deepEqual(new Set(files.map(file=>file.sha)),new Set([sha256(a),sha256(b)]));
});

test('既有匯入檔案刪除、搬移或替換後可重新匯入', async t=>{
  const names=['照片1.png','照片2.png','照片3.png'];
  const cases=[
    ['刪除全部',3,false,async (files)=>Promise.all(files.map(unlink))],
    ['搬走全部',3,false,async (files,f)=>files.forEach((file,i)=>renameSync(file,path.join(f.root,names[i])))],
    ['換成同名不同內容與大小',1,true,async ([file])=>writeFile(file,photo(501,'image/jpeg'))],
    ['換成同大小不同內容',1,true,async ([file])=>{
      const original=await readFile(file);
      const different=photo(501);
      assert.equal(different.length,original.length);
      assert.notEqual(sha256(different),sha256(original));
      await writeFile(file,different);
    }],
    ['只刪其中一張',1,false,async ([file])=>unlink(file)],
    ['原路徑變成資料夾而無法讀成原圖',1,true,async ([file])=>{
      await unlink(file);
      mkdirSync(file);
    }],
  ];
  for(const [label,added,retained,change] of cases) await t.test(label,async t=>{
    const f=await fixture(t);
    const originals=names.map((name,i)=>photo(500+i*5));
    await Promise.all(names.map((name,i)=>writeFile(path.join(f.source,name),originals[i])));
    const first=await execute(f.importer,await f.importer.scan(f.labels));
    assert.deepEqual([first.added,first.duplicate],[3,0]);
    await change(names.map(name=>path.join(first.directory,name)),f);
    const next=await f.importer.scan(f.labels);
    assert.deepEqual([next.pending,next.duplicate],[added,3-added]);
    const result=await execute(f.importer,next);
    assert.deepEqual([result.state,result.added,result.duplicate,result.failed],['completed',added,3-added,0]);
    const entries=await readdir(result.directory,{withFileTypes:true});
    const files=entries.filter(entry=>entry.isFile()).map(entry=>entry.name).sort();
    const expectedNames=label.includes('資料夾')?names.slice(1):names.slice();
    if(retained)expectedNames.push('照片1_2.png');
    assert.deepEqual(files,expectedNames.sort());
    for(const [i,name] of names.entries()){
      const saved=i===0&&retained?'照片1_2.png':name;
      assert.equal(sha256(await readFile(path.join(result.directory,saved))),sha256(originals[i]));
    }
    t.diagnostic(`預覽 新增 ${next.pending}／重複 ${next.duplicate}；結果 新增 ${result.added}／重複 ${result.duplicate}／失敗 ${result.failed}；資料夾 ${entries.map(entry=>entry.name+(entry.isDirectory()?'/':'')).join('、')}`);
  });
});

test('Bot 原圖被刪後，預覽與正式匯入都能補存', async t=>{
  const f=await fixture(t);
  const names=['LINE-原圖一.jpg','LINE-原圖二.jpg'];
  const samples=[photo(0x480000,'image/jpeg'),photo(0x00c0ff,'image/jpeg')];
  assert.notEqual(sha256(samples[0]),sha256(samples[1]));
  for(const [i,name] of names.entries()){
    const bytes=samples[i];
    await writeFile(path.join(f.source,name),bytes);
    assert.deepEqual(f.core.ingest([f.event(name,bytes)]),{accepted:1});
  }
  await f.core.drain();
  const before=await f.importer.scan(f.labels);
  assert.deepEqual([before.pending,before.duplicate],[0,2]);
  const healthy=await execute(f.importer,before);
  assert.deepEqual(healthy.duplicates.map(row=>row.location),['LINE 收件','LINE 收件']);
  assert.equal(existsSync(healthy.directory),false);
  await unlink(f.core.record(names[0]).original_path);
  const preview=await f.importer.scan(f.labels);
  assert.deepEqual([preview.pending,preview.duplicate],[1,1]);
  const result=await execute(f.importer,preview);
  assert.deepEqual([result.state,result.added,result.duplicate,result.failed],['completed',1,1,0]);
  assert.deepEqual(await readdir(result.directory),[names[0]]);
  t.diagnostic(`預覽 新增 ${preview.pending}／重複 ${preview.duplicate}；結果 新增 ${result.added}／重複 ${result.duplicate}／失敗 ${result.failed}；資料夾 ${names[0]}`);
  const afterPreview=await f.importer.scan(f.labels);
  assert.deepEqual([afterPreview.pending,afterPreview.duplicate],[0,2]);
  await unlink(f.core.record(names[1]).original_path);
  const late=await execute(f.importer,afterPreview);
  assert.deepEqual([late.state,late.added,late.duplicate,late.failed],['completed',1,1,0]);
  const saved=await snapshot(late.directory);
  assert.deepEqual(saved.map(row=>row.name).sort(),names.slice().sort());
  for(const row of saved)assert.equal(row.sha,sha256(await readFile(path.join(f.source,row.name))));
  t.diagnostic(`預覽後才刪 Bot 原圖：預覽新增 0／重複 2；結果新增 1／重複 1；資料夾 ${saved.map(row=>row.name).join('、')}`);
});

test('正式匯入重新核對同大小的舊檔，保留舊內容並顯示仍有效的相簿位置', async t=>{
  const f=await fixture(t);
  const bytes=photo(500), different=photo(501);
  assert.equal(bytes.length,different.length);
  await writeFile(path.join(f.source,'原照.png'),bytes);
  const first=await execute(f.importer,await f.importer.scan(f.labels));
  const preview=await f.importer.scan({...f.labels,album:'第二相簿'});
  assert.deepEqual([preview.pending,preview.duplicate],[0,1]);
  await writeFile(path.join(first.directory,'原照.png'),different);
  const second=await execute(f.importer,preview);
  assert.deepEqual([second.state,second.added,second.duplicate],['completed',1,0]);
  assert.equal(sha256(await readFile(path.join(first.directory,'原照.png'))),sha256(different));
  assert.equal(sha256(await readFile(path.join(second.directory,'原照.png'))),sha256(bytes));
  const third=await execute(f.importer,await f.importer.scan({...f.labels,album:'第三相簿'}));
  assert.deepEqual([third.state,third.added,third.duplicate],['completed',0,1]);
  assert.deepEqual(third.duplicates.map(({name,location})=>[name,location]),[['原照.png','虛構群組／相簿_第二相簿']]);
  assert.equal(existsSync(third.directory),false);
  assert.deepEqual(f.importer.errors('test'),[]);
});

test('收件根目錄在重複預覽前或正式匯入前失聯時阻擋匯入', async t=>{
  const f=await fixture(t);
  await writeFile(path.join(f.source,'原照.png'),photo(512));
  await execute(f.importer,await f.importer.scan(f.labels));
  const preview=await f.importer.scan(f.labels);
  assert.deepEqual([preview.pending,preview.duplicate],[0,1]);
  renameSync(f.destination,path.join(f.root,'收件離線'));
  const offline=await execute(f.importer,preview);
  assert.deepEqual([offline.state,offline.added,offline.duplicate,offline.failed],['partial',0,0,1]);
  assert.match(offline.error,/收件位置已變更、中斷/);
  await assert.rejects(f.importer.scan(f.labels),/收件磁碟已接上/);
  assert.equal(existsSync(f.destination),false);
});

test('收件根目錄的目錄連結可辨認 Bot 原圖，來源變更時不誤報重複', async t=>{
  const f=await fixture(t,{useJunction:true});
  const bytes=photo(0x480000,'image/jpeg');
  const source=path.join(f.source,'原照.jpg');
  const event=f.event('alias-original',bytes);
  f.core.ingest([event]);
  await f.core.drain();
  assert.ok(f.core.record(event.webhookEventId).original_path.startsWith(f.destination+path.sep));
  await writeFile(source,bytes);
  const preview=await f.importer.scan(f.labels);
  assert.deepEqual([preview.pending,preview.duplicate],[0,1]);
  const result=await execute(f.importer,preview);
  assert.deepEqual(result.duplicates.map(row=>row.location),['LINE 收件']);
  const next=await f.importer.scan(f.labels);
  await writeFile(source,photo(0x00c0ff,'image/jpeg'));
  const changed=await execute(f.importer,next);
  assert.deepEqual([changed.state,changed.added,changed.duplicate,changed.failed],['partial',0,0,1]);
  assert.match(changed.issues[0].reason,/來源檔案已變更/);
});

test('系統檔零計數，HEIC、影片、格式不支援與副檔名不符分開提示', async t=>{
  const f=await fixture(t);
  const nested=path.join(f.source,'._合法子資料夾');
  mkdirSync(nested);
  for(const name of ['Thumbs.DB','desktop.ini','.DS_Store','._原照.jpg']){
    await writeFile(path.join(f.source,name),'合成系統檔');
    await writeFile(path.join(nested,name),'合成系統檔');
  }
  const empty=await f.importer.scan({...f.labels,recursive:true});
  assert.deepEqual([empty.total,empty.pending,empty.unsupported,empty.failed],[0,0,0,0]);
  const emptyResult=await execute(f.importer,empty);
  assert.equal(emptyResult.state,'completed');
  assert.equal(existsSync(emptyResult.directory),false);
  for(const name of ['手機.HEIC','手機二.heif','短片.MOV','短片二.mp4','不支援.tiff','格式錯.jpg','可匯入.png']){
    await writeFile(path.join(nested,name),photo(513));
  }
  const preview=await f.importer.scan({...f.labels,recursive:true});
  assert.deepEqual([preview.total,preview.pending,preview.unsupported,preview.failed],[7,1,6,0]);
  const result=await execute(f.importer,preview);
  assert.deepEqual([result.state,result.added,result.unsupported,result.failed],['partial',1,6,0]);
  const reasons=Object.fromEntries(result.issues.map(row=>[path.basename(row.name),row.reason]));
  assert.deepEqual(reasons,{
    '手機.HEIC':'iPhone 的 HEIC 照片目前不支援，請先轉成 JPG',
    '手機二.heif':'iPhone 的 HEIC 照片目前不支援，請先轉成 JPG',
    '短片.MOV':'影片目前不支援','短片二.mp4':'影片目前不支援',
    '不支援.tiff':'圖片格式目前不支援','格式錯.jpg':'圖片格式不支援，或副檔名與內容不符',
  });
  assert.deepEqual(await readdir(result.directory),['可匯入.png']);
  assert.deepEqual(new Set(preview.unsupportedReasons),new Set(Object.values(reasons)));
  const exported=JSON.stringify(f.importer.errors('test'));
  for(const word of [...Object.keys(reasons),f.labels.group,f.labels.album,f.root])assert.ok(!exported.includes(word));
});

test('同批首選來源在預覽後失聯，改從同內容備份匯入', async t=>{
  const gate=Promise.withResolvers();
  const f=await fixture(t,{availableBytes:()=>gate.promise});
  const bytes=photo(36);
  await Promise.all([
    writeFile(path.join(f.source,'候選一.png'),bytes),
    writeFile(path.join(f.source,'候選二.png'),bytes),
  ]);
  const preview=await f.importer.scan(f.labels);
  assert.deepEqual([preview.pending,preview.duplicate],[1,1]);
  f.importer.start(preview.id);
  try{
    const row=f.core.db.prepare("SELECT name FROM folder_import_items WHERE batch=? AND state='pending'").get(preview.id);
    renameSync(path.join(f.source,row.name),path.join(f.root,'被外部移走的測試來源.png'));
  }finally{gate.resolve(1_000_000n);}
  const result=await finish(f.importer,preview.id);
  assert.deepEqual([result.state,result.added,result.failed,result.duplicate],['partial',1,1,0]);
  const [saved]=await snapshot(result.directory);
  assert.equal(saved.sha,sha256(bytes));
});

test('已發布尚未記錄的中斷回收以內容核對，保留不同內容的同名既有檔案', async t=>{
  const f=await fixture(t);
  const a=photo(41),b=photo(42),different=photo(43);
  await Promise.all([writeFile(path.join(f.source,'一號.png'),a),writeFile(path.join(f.source,'二號.png'),b)]);
  const prior=await execute(f.importer,await f.importer.scan(f.labels));
  const rows=f.core.db.prepare('SELECT idx,name,target FROM folder_import_items WHERE batch=? ORDER BY idx').all(prior.id);
  assert.equal(rows.length,2);
  const changed=rows.find(row=>row.name==='二號.png');
  await writeFile(changed.target,different);
  for(const row of rows){
    const temp=path.join(prior.directory,'.'+prior.id+'-'+row.idx+'.part');
    await writeFile(temp,row.name==='一號.png'?a:b);
  }
  // Represent a process interruption after writing both final names but
  // before committing the corresponding results to SQLite.
  f.core.db.prepare("UPDATE folder_import_items SET state='copying',imported=NULL WHERE batch=?").run(prior.id);
  f.core.db.prepare("UPDATE folder_import_batches SET state='running',ended=NULL WHERE id=?").run(prior.id);
  assert.equal(f.importer.status(prior.id).state,'interrupted');
  const next=await f.importer.scan(f.labels);
  assert.deepEqual([next.pending,next.duplicate],[1,1]);
  assert.deepEqual([f.importer.status(prior.id).added,f.importer.status(prior.id).failed],[1,1]);
  const recovered=await execute(f.importer,next);
  assert.deepEqual([recovered.state,recovered.added,recovered.duplicate],['completed',1,1]);
  const result=await snapshot(prior.directory);
  assert.deepEqual(Object.fromEntries(result.map(file=>[file.name,file.sha])),{
    '一號.png':sha256(a),'二號.png':sha256(different),'二號_2.png':sha256(b)
  });
});

test('拒絕危險名稱、重疊來源、捷徑、偽副檔名、壞圖和超限，保留其他照片', async t=>{
  const maxBytes=4096;
  const f=await fixture(t,{maxBytes});
  const child=path.join(f.destination,'子資料夾');
  const outside=path.join(f.root,'外部');
  mkdirSync(child);
  mkdirSync(outside);
  for(const group of ['..','含..名稱','CON','LPT9.照片','斜線/名稱','超'.repeat(51)]){
    await assert.rejects(f.importer.scan({...f.labels,group}),/不合法字元|保留名稱/);
  }
  for(const source of [f.destination,child,f.root]){
    await assert.rejects(f.importer.scan({...f.labels,source}),/上層均不能/);
  }
  const link=path.join(f.source,'外部連結');
  await symlink(outside,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(f.importer.scan({...f.labels,source:link}),/選擇資料夾本身/);
  const oversized=path.join(f.source,'私密大檔.png');
  const pixels=photo(23);
  pixels.writeUInt32BE(MAX_IMAGE_PIXELS + 1,16);
  await Promise.all([
    writeFile(path.join(outside,'外部原照.png'),photo(27)),
    writeFile(path.join(f.source,'內部原照.png'),photo(24)),
    writeFile(path.join(f.source,'私密捷徑.lnk'),'合成捷徑'),
    writeFile(path.join(f.source,'私密偽裝.jpg'),photo(25)),
    writeFile(path.join(f.source,'私密壞圖.png'),photo(26).subarray(0,25)),
    writeFile(path.join(f.source,'超大像素.png'),pixels),
    writeFile(oversized,photo(28)),
  ]);
  await truncate(oversized,maxBytes+1);
  const preview=await f.importer.scan({...f.labels,recursive:true});
  assert.deepEqual([preview.total,preview.pending,preview.unsupported,preview.failed],[7,1,3,3]);
  const completed=await execute(f.importer,preview);
  assert.equal(completed.state,'partial');
  assert.deepEqual(await readdir(completed.directory),['內部原照.png']);
  assert.deepEqual(new Set(completed.issues.map(row=>row.reason)),new Set([
    '捷徑或連結已略過','圖片格式不支援，或副檔名與內容不符','圖片已損毀或無法解碼',
    '檔案超過收件大小上限','照片超過收件像素上限',
  ]));
  const controller=createController({service:{core:f.core,exportErrors:()=>[]},folder:f.appData,remote:true});
  const exported=await controller.invoke('transfer.errors');
  assert.equal(exported.length,6);
  assert.ok(exported.every(row=>row.id==='folder-import'&&/^IMPORT_[A-Z]+$/.test(row.error)));
  const json=JSON.stringify(exported);
  for(const secret of [f.labels.group,f.labels.album,f.root,'私密','外部連結','超大像素'])assert.ok(!json.includes(secret));
  t.diagnostic('拒絕 6 個名稱、3 種重疊來源，7 個檔案項目只存 1 張。超大檔用 4,096 位元組注入上限測試，像素用正式上限。匯出 6 筆無來源私密欄位。');
});

test('預覽取消、匯入中取消、空間不足與收件目錄失聯，最後只補未保存照片', async t=>{
  const total=28;
  let pause;
  let available=1_000_000n;
  const f=await fixture(t,{availableBytes:async()=>available,preferReceipts:async()=>{
    if(pause&&f.importer.status(pause.id).added>0){
      pause.entered=true;
      await pause.release.promise;
    }
  }});
  async function stopAfterProgress(preview, action){
    pause={id:preview.id,entered:false,release:Promise.withResolvers()};
    f.importer.start(preview.id);
    try{
      await until(()=>f.importer.status(preview.id),row=>pause.entered||row.state!=='running');
      assert.equal(pause.entered,true);
      action();
    }finally{
      pause.release.resolve();
      pause=null;
    }
    return finish(f.importer,preview.id);
  }
  for(let i=0;i<total;i++)await writeFile(path.join(f.source,`照片${i}.png`),photo(200+i));
  const discard=await f.importer.scan(f.labels);
  assert.equal(f.importer.cancel(discard.id),true);
  assert.throws(()=>f.importer.start(discard.id),/重新預覽/);
  assert.equal(existsSync(discard.directory),false);

  available=0n;
  const noSpace=await execute(f.importer,await f.importer.scan(f.labels));
  assert.deepEqual([noSpace.state,noSpace.added,noSpace.failed],['partial',0,total]);
  assert.match(noSpace.error,/空間不足/);
  assert.equal(existsSync(noSpace.directory),false);

  available=1_000_000n;
  const retry=await f.importer.retry(noSpace.id);
  assert.equal(retry.pending,total);
  const cancelled=await stopAfterProgress(retry,()=>f.importer.cancel(retry.id));
  assert.equal(cancelled.state,'cancelled');
  assert.ok(cancelled.added>0&&cancelled.cancelled>0);

  const disconnected=path.join(f.root,'out-offline');
  const next=await f.importer.scan(f.labels);
  assert.equal(next.pending,total-cancelled.added);
  const failed=await stopAfterProgress(next,()=>renameSync(f.destination,disconnected));
  assert.equal(failed.state,'partial');
  assert.ok(failed.failed>0&&failed.issues.some(row=>/中斷/.test(row.reason)));
  renameSync(disconnected,f.destination);
  const resumed=await execute(f.importer,await f.importer.scan(f.labels));
  assert.deepEqual([resumed.state,resumed.added,resumed.duplicate],['completed',total-cancelled.added-failed.added,cancelled.added+failed.added]);
  const files=await snapshot(resumed.directory);
  assert.equal(files.length,total);
  assert.ok(files.every(file=>!file.name.endsWith('.part')));
  t.diagnostic(`空間不足寫入 0。取消前寫入 ${cancelled.added}。目的地離線前寫入 ${failed.added}。恢復後補匯 ${resumed.added}，最後 ${total} 張且無暫存檔。`);
});

test('並行匯入 1,000 張時管理介面可讀，假 LINE 10 張全數寫入', async t=>{
  let controller;
  t.after(()=>controller?.shutdown());
  const f=await fixture(t);
  for(let index=0;index<1000;index+=20){
    await Promise.all(Array.from({length:20},(_,n)=>{
      const i=index+n;
      return writeFile(path.join(f.source,`圖-${i}.png`),photo(1000+i));
    }));
  }
  controller=createController({service:{core:f.core,exportErrors:()=>[]},folder:f.appData,remote:true});
  const scanStart=performance.now();
  const scan=await controller.invoke('import.scan',f.labels);
  const {value:preview}=await until(()=>controller.invoke('import.preview',scan),row=>!row.pending);
  const scanMs=Math.round(performance.now()-scanStart);
  assert.deepEqual([preview.total,preview.pending,preview.duplicate],[1000,1000,0]);
  const importStart=performance.now();
  const started=await controller.invoke('import.start',{id:preview.id});
  assert.deepEqual([started.state,started.added,started.pending],['running',0,1000]);
  const readStatus=()=>controller.invoke('import.status',{id:preview.id});
  await until(readStatus,row=>row.added>0&&row.state==='running');
  const payloads=Array.from({length:10},(_,i)=>photo(3000+i,'image/jpeg'));
  const events=payloads.map((bytes,i)=>f.event(`while-import-${i}`,bytes));
  assert.deepEqual(f.core.ingest(events),{accepted:10});
  const beforeDrain=performance.now();
  await f.core.drain();
  const batch=await readStatus();
  assert.equal(batch.state,'running');
  const news=await controller.invoke('receipts.list',{scope:'user'});
  assert.equal(news.total,10);
  assert.ok(news.rows.every(row=>row.status==='saved'&&row.original_path));
  for(const [i,event] of events.entries()){
    const receipt=f.core.record(event.webhookEventId);
    assert.equal(sha256(await readFile(receipt.original_path)),sha256(payloads[i]));
  }
  const receivedMs=Math.round(performance.now()-beforeDrain);
  const result=await until(readStatus,row=>row.state!=='running',45*60*1000);
  assert.deepEqual([result.state,result.added,result.failed],['completed',1000,0]);
  assert.equal((await controller.invoke('receipts.list',{scope:'manual'})).total,1000);
  const saved=await readdir(result.directory);
  assert.equal(saved.length,1000);
  assert.ok(saved.every(name=>/^圖-[0-9]+\.png$/.test(name)));
  for(const i of [0,499,999]){
    assert.equal(sha256(await readFile(path.join(result.directory,`圖-${i}.png`))),sha256(photo(1000+i)));
  }
  const importMs=Math.round(performance.now()-importStart);
  t.diagnostic(`預覽 1000 張（${scanMs} ms），開始 0/1000。並行管理入口回傳 10/10 假 LINE 已存，逐張 SHA-256 相符（收件、管理查詢、核對共 ${receivedMs} ms，當時匯入進度 ${batch.added}/1000）。全批成功 1000/1000（${importMs} ms），收件瀏覽可見 1000 張手動匯入。`);
});
