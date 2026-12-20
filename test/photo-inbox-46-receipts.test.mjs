import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {createPhotoInbox} from '../photo-inbox/core.mjs';
import {buildPaths} from '../photo-inbox/naming.mjs';

const now=Date.UTC(2026,11,19,4,1,14),dm={type:'user',userId:'synthetic'};
const group={...dm,type:'group',groupId:'team'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const canvas=createCanvas(640,480);
canvas.getContext('2d').fillRect(0,0,640,480);
const samples={jpg:await canvas.encode('jpeg'),png:await canvas.encode('png'),webp:await canvas.encode('webp',90)};
const event=(id,source=dm,type='image',fileName='錯誤提示.gif')=>({
  webhookEventId:id,timestamp:now,source,type:'message',message:{type,id,fileName}
});
const start={webhookEventId:'start',type:'postback',source:dm,postback:{data:'photo:start'}};
function fixture(t,bytes,extra={}){
  const root=fs.mkdtempSync(path.join(tmpdir(),'pi-46-'));
  const appData=path.join(root,'data'),destination=path.join(root,'收件 測試');
  const downloads=[];
  const line={async download(m){
    downloads.push(m.id);
    return new Response(typeof bytes==='function'?bytes(m):bytes,{headers:{'content-type':'image/gif'}});
  }};
  const open=()=>createPhotoInbox({appData,destination,line,now:()=>now,...extra});
  let c=open();
  t.after(()=>{c.close();fs.rmSync(root,{recursive:true,force:true});});
  c.setUser('synthetic',{name:'合成人員'});
  c.settings.updateGlobal({naming:{parts:['sequence']}});
  const plan=id=>c.db.prepare("SELECT paths,sha FROM inbox_files WHERE event_id=? AND account='local'").get(id);
  const original=e=>buildPaths({root:destination,event:e,senderName:'合成人員',receivedAt:now,sequence:1,config:c.settings.getGlobal().naming});
  return {get c(){return c;},downloads,plan,original,destination,appData,reopen(){c.close();c=open();}};
}

for(const [ext,bytes] of Object.entries(samples))test('#46 群組及私訊依原圖內容命名並保留索引和位元 '+ext,async t=>{
  const f=fixture(t,bytes),{c}=f;
  c.ingest([{type:'join',source:group,webhookEventId:'join'}]);await c.drain();
  c.setGroup('team',{name:'示範工班',enabled:true});
  const events=[event('private'),event('team',group)];
  c.ingest(events);await c.drain();
  for(const [i,e] of events.entries()){
    const row=c.record(e.webhookEventId),plan=f.plan(row.id),paths=JSON.parse(plan.paths);
    assert.equal(row.status,'saved');assert.equal(row.mode,0);assert.equal(row.watermark_path,null);
    assert.equal(paths.fileName,(i+1)+'.'+ext);assert.equal(paths.originalPath,row.original_path);
    assert.equal(path.basename(row.original_path),paths.fileName);
    assert.equal(path.relative(f.destination,row.original_path).startsWith('一對一'),i===0);
    assert.deepEqual(fs.readFileSync(row.original_path),bytes);assert.equal(plan.sha,hash(bytes));
  }
  f.reopen();
  assert.equal(f.c.ingest(events.map(e=>({...e,deliveryContext:{isRedelivery:true}}))).accepted,0);
  await f.c.drain();assert.deepEqual(f.downloads,['private','team']);
  assert.equal(f.c.receiptPage({kind:'image'}).total,2);
});

test('#46 拍照模式保留快照和原檔，三種原圖的副本都是獨立 JPEG',{skip:process.platform!=='win32'},async t=>{
  const f=fixture(t,m=>samples[m.id]),{c}=f;
  c.ingest([start,...Object.keys(samples).map(id=>event(id))]);
  const old=c.mode('synthetic').snapshot.template;
  const changed=c.settings.getTemplate('default');changed.fields[0].label='更新後的標籤';
  c.settings.saveTemplate(changed);f.reopen();await f.c.drain();
  for(const [ext,original] of Object.entries(samples)){
    const row=f.c.record(ext);assert.equal(row.status,'saved');assert.equal(row.mode,1);
    assert.deepEqual(row.snapshot.template,old);
    assert.deepEqual(fs.readFileSync(row.original_path),original);assert.equal(path.extname(row.original_path),'.'+ext);
    assert.equal(row.watermark_path,path.join(path.dirname(row.original_path),path.parse(row.original_path).name+'_浮水印.jpg'));
    const copy=fs.readFileSync(row.watermark_path);
    assert.equal(copy.subarray(0,3).toString('hex'),'ffd8ff');assert.notDeepEqual(copy,original);
    const image=await loadImage(copy);assert.deepEqual([image.width,image.height],[640,480]);
  }
});

test('#46 同名 .jpg 不阻擋新 PNG，既有檔案及其位元不變',async t=>{
  const f=fixture(t,samples.png),e=event('png'),old=f.original(e);
  fs.mkdirSync(old.directory,{recursive:true});fs.writeFileSync(old.originalPath,'older',{flag:'wx'});
  f.c.ingest([e]);await f.c.drain();const row=f.c.record('png');
  assert.equal(row.status,'saved');assert.equal(path.basename(row.original_path),'1.png');
  assert.equal(fs.readFileSync(old.originalPath,'utf8'),'older');
  assert.deepEqual(fs.readFileSync(row.original_path),samples.png);
});

test('#46 新 PNG 不得把同名舊 JPEG 的浮水印副本當成本次回覆，重試保留原圖',async t=>{
  const sent=[];
  const renderer=async ({outputPath})=>fs.writeFileSync(outputPath,samples.jpg,{flag:'wx'});
  const publisher={async publish(file){sent.push(file);return 'https://synthetic.invalid/copy';}};
  const f=fixture(t,samples.png,{renderer,publisher}),e=event('mode-collision'),old=f.original(e);
  fs.mkdirSync(old.directory,{recursive:true});fs.writeFileSync(old.originalPath,'old',{flag:'wx'});
  fs.writeFileSync(old.watermarkPath,'old copy',{flag:'wx'});
  f.c.ingest([start,e]);await f.c.drain();
  const row=f.c.record(e.webhookEventId);
  assert.equal(row.status,'watermark_failed');assert.equal(row.watermark_path,null);assert.deepEqual(sent,[]);
  assert.equal(path.basename(row.original_path),'1.png');assert.deepEqual(fs.readFileSync(row.original_path),samples.png);
  assert.equal(fs.readFileSync(old.originalPath,'utf8'),'old');assert.equal(fs.readFileSync(old.watermarkPath,'utf8'),'old copy');
  fs.renameSync(old.watermarkPath,old.watermarkPath+'.kept');
  f.reopen();f.c.retry(row.id);await f.c.drain();assert.equal(f.c.record(row.id).status,'saved');
  assert.deepEqual(sent,[old.watermarkPath]);assert.deepEqual(fs.readFileSync(old.watermarkPath),samples.jpg);
  assert.deepEqual(f.downloads,[row.id]);
});

test('#46 副本已落盤但寫入索引前中斷，重開後核對原副本、不重複下載',async t=>{
  const f=fixture(t,samples.webp,{renderer:async ({outputPath})=>fs.writeFileSync(outputPath,samples.jpg,{flag:'wx'})});
  f.c.ingest([start,event('recover')]);await f.c.drain();
  const before=f.c.record('recover');assert.equal(before.status,'saved');
  const stat=fs.statSync(before.watermark_path,{bigint:true});
  f.c.db.prepare("UPDATE inbox_events SET watermark_path=NULL,status='processing' WHERE id='recover'").run();
  f.reopen();await f.c.drain();const after=f.c.record('recover');
  assert.equal(after.status,'saved');assert.equal(after.original_path,before.original_path);
  assert.equal(after.watermark_path,before.watermark_path);assert.deepEqual(f.downloads,['recover']);
  assert.equal(fs.statSync(after.watermark_path,{bigint:true}).mtimeNs,stat.mtimeNs);
});

test('#46 目標 WebP 被占用時保留下載和計畫，重開重試沿用序號不覆寫',async t=>{
  const f=fixture(t,samples.webp),e=event('blocked'),old=f.original(e);
  const target=path.join(old.directory,'1.webp');
  fs.mkdirSync(old.directory,{recursive:true});fs.writeFileSync(target,'existing',{flag:'wx'});
  f.c.ingest([e]);await f.c.drain();
  const plan=f.plan('blocked');
  assert.equal(f.c.record('blocked').error,'EXISTING_FILE_MISMATCH');
  assert.equal(f.c.record('blocked').original_path,null);assert.equal(plan.sha,null);
  assert.equal(JSON.parse(plan.paths).originalPath,target);assert(!fs.existsSync(old.originalPath));
  f.reopen();f.c.retry('blocked');await f.c.drain();assert.deepEqual(f.plan('blocked'),plan);
  assert.equal(fs.readFileSync(target,'utf8'),'existing');
  fs.renameSync(target,target+'.kept');f.c.retry('blocked');await f.c.drain();
  assert.equal(f.c.record('blocked').original_path,target);assert.equal(f.plan('blocked').paths,plan.paths);
  assert.deepEqual(fs.readFileSync(target),samples.webp);assert.deepEqual(f.downloads,['blocked']);
  f.c.ingest([event('next')]);await f.c.drain();assert.equal(path.basename(f.c.record('next').original_path),'2.webp');
});

test('#46 同名占用後暫存遺失，重下載若格式不同不得沿用錯誤副檔名',async t=>{
  let media=samples.jpg;
  const f=fixture(t,()=>media),e=event('blocked-again'),old=f.original(e);
  fs.mkdirSync(old.directory,{recursive:true});fs.writeFileSync(old.originalPath,'occupied',{flag:'wx'});
  f.c.ingest([e]);await f.c.drain();const plan=f.plan('blocked-again');assert.equal(plan.sha,null);
  const dir=path.join(f.appData,'staging'),ready=fs.readdirSync(dir).find(file=>file.endsWith('.ready'));
  fs.renameSync(path.join(dir,ready),path.join(dir,'older.bytes'));
  fs.renameSync(old.originalPath,old.originalPath+'.kept');media=samples.png;
  f.reopen();f.c.retry('blocked-again');await f.c.drain();
  assert.equal(f.c.record('blocked-again').error,'EXISTING_FILE_MISMATCH');
  assert.deepEqual(f.plan('blocked-again'),plan);assert(!fs.existsSync(old.originalPath));
});

for(const published of [false,true])test('#46 舊版已規劃的 .jpg 不重命名，已發佈='+published,async t=>{
  const f=fixture(t,samples.png),e=event('legacy'),old=f.original(e);
  f.c.ingest([e]);
  f.c.db.prepare('INSERT INTO inbox_files VALUES(?,?,?,?)').run('local','legacy',JSON.stringify(old),published?hash(samples.png):null);
  if(published){fs.mkdirSync(old.directory,{recursive:true});fs.writeFileSync(old.originalPath,samples.png,{flag:'wx'});}
  f.c.db.prepare("UPDATE inbox_events SET status='processing' WHERE id='legacy'").run();
  f.reopen();await f.c.drain();
  assert.equal(f.c.record('legacy').original_path,old.originalPath);assert.equal(path.extname(old.originalPath),'.jpg');
  assert.deepEqual(fs.readFileSync(old.originalPath),samples.png);assert.equal(f.plan('legacy').paths,JSON.stringify(old));
  assert.deepEqual(fs.readdirSync(old.directory),['1.jpg']);assert.deepEqual(fs.readdirSync(path.join(f.appData,'staging')),[]);
});

test('#46 目的地暫斷只下載一次，連回後從既有暫存判別副檔名',async t=>{
  const f=fixture(t,samples.webp);
  fs.renameSync(f.destination,f.destination+'.offline');f.c.checkDestination();f.c.ingest([event('resume')]);await f.c.drain();
  assert.equal(f.c.record('resume').status,'pending');assert(!f.plan('resume'));
  f.reopen();fs.renameSync(f.destination+'.offline',f.destination);f.c.checkDestination();await f.c.drain();
  assert.equal(path.basename(f.c.record('resume').original_path),'1.webp');assert.deepEqual(f.downloads,['resume']);
});

for(const changed of [false,true])test('#46 PNG 寫入中斷後依原計畫恢復，暫存變更='+changed,async t=>{
  const f=fixture(t,samples.png),copy=fs.copyFileSync;
  fs.copyFileSync=function(source,target,...args){
    if(String(source).endsWith('.part.ready')){
      fs.writeFileSync(target,'partial',{flag:'wx'});
      throw Object.assign(Error('synthetic disk full'),{code:'ENOSPC'});
    }
    return copy.call(this,source,target,...args);
  };
  syncBuiltinESMExports();
  try{f.c.ingest([event('interrupted')]);await f.c.drain();}
  finally{fs.copyFileSync=copy;syncBuiltinESMExports();}
  const plan=f.plan('interrupted'),{originalPath}=JSON.parse(plan.paths);
  assert.equal(f.c.record('interrupted').status,'pending');assert.equal(plan.sha,hash(samples.png));
  assert(!fs.existsSync(originalPath));
  if(changed){
    const dir=path.join(f.appData,'staging'),ready=fs.readdirSync(dir).find(file=>file.endsWith('.ready'));
    fs.writeFileSync(path.join(dir,ready),samples.webp);
  }
  f.reopen();f.c.checkDestination();await f.c.drain();
  const row=f.c.record('interrupted');
  assert.deepEqual(f.plan(row.id),plan);assert.deepEqual(f.downloads,[row.id]);
  if(changed){
    assert.equal(row.error,'EXISTING_FILE_MISMATCH');assert.equal(row.original_path,null);assert(!fs.existsSync(originalPath));
  }else{
    assert.equal(row.status,'saved');assert.equal(row.original_path,originalPath);assert.equal(path.extname(originalPath),'.png');
    assert.deepEqual(fs.readFileSync(originalPath),samples.png);
  }
});

test('#46 未知或偽造檔頭沿用舊規則，檔案及影片沿用本身命名',async t=>{
  const f=fixture(t,m=>m.id==='other'?Buffer.from('not an image'):m.id==='fake'?Buffer.from('RIFF0000WEBPVP8X0000000000000000'):samples.png);
  const unknown=event('other',dm,'image','hint.webp');unknown.message.imageFormat='webp';
  f.c.ingest([unknown,event('fake'),event('file',dm,'file','原名.pdf'),event('video',dm,'video')]);await f.c.drain();
  assert.deepEqual(f.c.records().map(r=>path.basename(r.original_path)),['1.jpg','2.jpg','原名_3.pdf','4.mp4']);
  assert.deepEqual(fs.readFileSync(f.c.record('file').original_path),samples.png);
});

test('#46 WebP 長檔名與收件路徑仍受限，來件不得自訂副檔名或越界',async t=>{
  const f=fixture(t,samples.webp);
  f.c.settings.updateGlobal({naming:{parts:['original','sender','sequence','original']}});
  const bad=event('bad',dm,'image','../outside.jpg'),ok=event('long',dm,'image','原始名稱'.repeat(40)+'.gif');
  f.c.ingest([bad,ok]);await f.c.drain();assert.equal(f.c.record('bad').status,'failed');
  const p=JSON.parse(f.plan('long').paths);assert.equal(path.extname(p.originalPath),'.webp');
  for(const file of [p.originalPath,p.watermarkPath]){
    assert(path.basename(file).length<=120&&file.length<=240);assert(file.startsWith(f.destination+path.sep));
  }
});

test('#46 JPEG、PNG 和 WebP 尺寸超限時不解碼、不存檔、不建立計畫',async t=>{
  const png=Buffer.from(samples.png);png.writeUInt32BE(20001,16);png.writeUInt32BE(10000,20);
  const jpg=Buffer.from('ffd8ffc000080827104e2101ffd9','hex');
  const webp=Buffer.alloc(30);webp.write('RIFF');webp.writeUInt32LE(22,4);webp.write('WEBPVP8X',8);
  webp.writeUInt32LE(10,16);webp.writeUIntLE(20000,24,3);webp.writeUIntLE(9999,27,3);
  const f=fixture(t,m=>({png,jpg,webp})[m.id]);f.c.ingest(['jpg','png','webp'].map(k=>event(k)));await f.c.drain();
  for(const row of f.c.records()){
    assert.equal(row.error,'IMAGE_PIXEL_LIMIT',row.id);assert.equal(row.original_path,null);assert(!f.plan(row.id));
  }
  assert.deepEqual(fs.readdirSync(path.join(f.appData,'staging')),[]);
});

test('#46 WebP 有損及無損容器依檔頭判斷，尺寸均受像素上限保護',async t=>{
  function header(type,w,h){
    const b=Buffer.alloc(30);
    b.write('RIFF');b.writeUInt32LE(22,4);b.write('WEBP'+type,8);b.writeUInt32LE(10,16);
    if(type==='VP8L'){
      b[20]=0x2f;b.writeUInt32LE((w-1)|((h-1)<<14),21);
    }else{
      b.writeUIntBE(0x9d012a,23,3);b.writeUInt16LE(w,26);b.writeUInt16LE(h,28);
    }
    return b;
  }
  const content={lossy:header('VP8 ',640,480),lossless:header('VP8L',640,480),
    big:header('VP8 ',15500,15500),bigL:header('VP8L',15500,15500)};
  const f=fixture(t,m=>content[m.id]);f.c.ingest(Object.keys(content).map(k=>event(k)));await f.c.drain();
  for(const k of ['lossy','lossless']){
    const file=f.c.record(k).original_path;assert.equal(path.extname(file),'.webp');assert.deepEqual(fs.readFileSync(file),content[k]);
  }
  for(const k of ['big','bigL'])assert.equal(f.c.record(k).error,'IMAGE_PIXEL_LIMIT');
});
