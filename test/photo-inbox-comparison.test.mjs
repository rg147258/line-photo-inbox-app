import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createStore} from '../fixtures/legacy-baseline/core.mjs';
import {privateChatStore} from '../fixtures/legacy-baseline/private-chat.mjs';
import {createPhotoInbox} from '../photo-inbox/core.mjs';

const BASELINE='103e739dccbb3be7e2430da7e62ab27007715dc4a3ec3add64cc01af53ea2f0a';
const U='U'+'1'.repeat(32),OTHER='U'+'2'.repeat(32),G='C'+'1'.repeat(32);
const TIME=1806336000000;
// 合成 PNG 下載位元組；對照測試 renderer 為 stub，實際影像品質另由 watermark 測試驗收。
const MEDIA=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1cAAAAASUVORK5CYII=','base64');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const user={type:'user',userId:U},group={type:'group',groupId:G,userId:U};
function event(id,type='image',source=user,extra={}) {
  return {type:'message',webhookEventId:'comparison-'+id,timestamp:TIME,replyToken:'synthetic-'+id,source,message:{id:String(id),type,...(type==='text'?{text:'合成收件文字'}:{})},...extra};
}
const start=event(900,'image',user,{type:'postback',message:undefined,postback:{data:'photo:start'}});
const cases=[
  {id:'C01',label:'已啟用群組文字',events:[event(1,'text',group)],expected:{old:[1,0,0,0,0],new:[1,1,0,0,0]},reason:'舊流程僅在SQLite存群組文字；新規格4.3另存可直接讀取的UTF-8文字檔。',refs:'A04'},
  {id:'C02',label:'已啟用群組照片',events:[event(2,'image',group)],expected:{old:[1,1,0,0,0],new:[1,1,0,0,0]},reason:'收件、原始位元組及不加印不回圖相同；實際路徑由群組識別改為第6節名稱／日期／唯一檔名。',refs:'A04 A11'},
  {id:'C03',label:'停用群組照片',groupEnabled:false,events:[event(3,'image',group)],expected:{old:[0,0,0,0,0],new:[1,0,0,0,0]},reason:'兩者皆不下載；新流程只留去重及拒收狀態，避免重新啟用後補收停用期間重送。',refs:'A08'},
  {id:'C04',label:'已核准私訊模式外照片',events:[event(4)],expected:{old:[0,0,0,0,0],new:[1,1,0,0,0]},reason:'舊流程不收私訊媒體；新規格3.2保存核准私訊原圖。',refs:'A04'},
  {id:'C05',label:'已核准本人模式內照片',mode:true,events:[event(5)],expected:{old:[0,0,0,0,0],new:[1,1,1,1,0]},reason:'舊流程沒有拍照模式或浮水印；新流程另存浮水印並Reply本人，原圖SHA不變。',refs:'A04 A06 A13'},
  {id:'C06',label:'模式外轉傳照片（事件無剛拍標記）',events:[event(6)],expected:{old:[0,0,0,0,0],new:[1,1,0,0,0]},reason:'轉傳來源不靠事件推測；新規格2.3依模式外只存原圖、不回圖。',refs:'A05'},
  {id:'C07',label:'模式內轉傳照片（與普通圖片事件相同）',mode:true,events:[event(7)],expected:{old:[0,0,0,0,0],new:[1,1,1,1,0]},reason:'LINE無可靠轉傳標記；依2.3已接受限制，模式內轉傳仍加印，非誤稱可辨識剛拍。',refs:'A05'},
  {id:'C08',label:'本人模式內但其他已核准使用者傳圖',mode:true,events:[event(8,'image',{type:'user',userId:OTHER})],expected:{old:[0,0,0,0,0],new:[1,1,0,0,0]},reason:'新流程可收另一核准使用者原圖，但不共用本人模式。',refs:'A04'},
  {id:'C09',label:'未核准私訊照片',approved:false,events:[event(9)],expected:{old:[0,0,0,0,0],new:[1,0,0,0,0]},reason:'兩者不下載；新流程保留最少拒收去重索引，不保留照片及訊息全文。',refs:'A07'},
  {id:'C10',label:'未核准私訊文字',approved:false,events:[event(10,'text')],expected:{old:[1,0,0,0,1],new:[1,0,0,0,0]},reason:'舊private-chat.ingest在核准前已保存文字全文；新規格3.2必須在內容落地前拒收。',refs:'A07'},
  {id:'C11',label:'已啟用群組同事件重送',events:[event(11,'image',group),event(11,'image',group)],expected:{old:[1,1,0,0,0],new:[1,1,0,0,0]},reason:'兩者均依事件識別去重，只有一份原圖且SHA相同；第6節檔名結構不同。',refs:'A06 A09'},
  {id:'C12',label:'群組超長中文原始檔名',events:[event(12,'file',group,{message:{id:'12',type:'file',fileName:'合成名稱'.repeat(65)+'.png'}})],expected:{old:[1,1,0,0,0],new:[1,1,0,0,0]},reason:'兩者皆保存附件；新規格第6節將檔名限制120 UTF-16碼元、完整路徑240並保留唯一尾碼及原名索引，實際檔名不同。',refs:'A11'},
  {id:'C13',label:'同秒三張群組照片並行drain',events:[event(13,'image',group),event(14,'image',group),event(15,'image',group)],expected:{old:[3,3,0,0,0],new:[3,3,0,0,0]},reason:'兩者皆保存三張不覆寫；新規格以原子序號產生同秒唯一檔名。',refs:'A06 A11'},
  {id:'C14',label:'新join事件及相同join重送',join:true,events:[event(16,'image',group,{type:'join',message:undefined}),event(16,'image',group,{type:'join',message:undefined})],expected:{old:[0,0,0,0,0],new:[1,0,0,0,0]},notice:1,reason:'舊流程join只更新加入狀態，沒有提醒；新規格3.3預設停用且同事件只Reply提醒一次。',refs:'A08'},
];
const counts=s=>[s.indexed,s.originals,s.watermarks,s.imageReplies,s.privateTextPersisted];

test('階段1新舊對照：14組同合成事件、逐條差異斷言與原圖SHA-256證據',{skip:process.platform!=='win32'&&'僅支援 Windows：舊版中文長檔名超過 Linux 單一檔名 255 bytes 上限（NTFS 以字元計）'},async t=>{
  // 拆庫後使用固定舊版快照；五個模組逐位元組 SHA-256，包含轉接相依。
  const fixtureRoot=new URL('../fixtures/legacy-baseline/',import.meta.url);
  const fixtureBytes=readFileSync(new URL('manifest.json',fixtureRoot));
  const canonicalManifest=Buffer.from(fixtureBytes.toString('utf8').replaceAll('\r\n','\n'));
  assert.equal(sha(canonicalManifest),BASELINE,'固定樣本清單不得變更');
  assert.ok(fixtureBytes.equals(canonicalManifest)||fixtureBytes.equals(Buffer.from(canonicalManifest.toString().replaceAll('\n','\r\n'))));
  const manifest=JSON.parse(canonicalManifest);
  assert.equal(manifest.format,1);
  assert.deepEqual(Object.keys(manifest.files).sort(),['attachment-name.mjs','core.mjs','line-replies.mjs','private-chat.mjs','tasks.mjs']);
  const oldSourceHashes={};
  for(const [file,entry] of Object.entries(manifest.files)){
    const working=readFileSync(new URL(file,fixtureRoot));
    // 僅容許 Windows checkout LF→CRLF；不忽略其他位元組。
    const canonical=Buffer.from(working.toString('utf8').replaceAll('\r\n','\n'));
    assert.equal(sha(canonical),entry.sha256,file+'必須精確等於固定舊基準');
    assert.ok(working.equals(canonical)||working.equals(Buffer.from(canonical.toString().replaceAll('\n','\r\n'))),file+'僅允許完整的 LF 或 CRLF');
    oldSourceHashes[file]={fixtureSha256:entry.sha256,workingFileSha256:sha(working)};
  }
  const rows=[];
  for(const c of cases){
    const root=mkdtempSync(path.join(os.tmpdir(),'photo-compare-'));
    const destination=path.join(root,'new-out');mkdirSync(destination);
    const replies=[],oldDownloads=[],newDownloads=[];
    const old=createStore(path.join(root,'old'),'synthetic-token',async url=>{oldDownloads.push(url.split('/').at(-2));return new Response(MEDIA);});
    const privateApi=privateChatStore(old.db,{privateChat:()=>assert.fail('不得呼叫AI')},'synthetic-token',async()=>assert.fail('不得發送LINE'),{replies:{register:()=>false}});
    const line={download:async m=>{newDownloads.push(m.id);return new Response(MEDIA);},reply:async(token,messages)=>replies.push({token,messages}),profile:async()=>({displayName:'合成人員'})};
    const fresh=createPhotoInbox({appData:path.join(root,'new-data'),destination,line,now:()=>TIME,
      renderer:async({outputPath})=>writeFileSync(outputPath,Buffer.concat([MEDIA,Buffer.from('synthetic-watermark')])),
      publisher:{publish:()=>({url:'https://synthetic.invalid/images/mock'})}});
    try{
      const follow={type:'follow',webhookEventId:'setup-follow',timestamp:TIME,source:user};
      privateApi.ingest([follow]);
      if(c.approved!==false){privateApi.savePerson({userId:U,role:'user',name:'合成人員'});fresh.setUser(U,{name:'合成人員',state:'approved'});}
      fresh.setUser(OTHER,{name:'合成人員乙',state:'approved'});
      const join={type:'join',webhookEventId:'setup-join',timestamp:TIME,source:group,replyToken:'setup-join-reply'};
      old.ingest([join]);fresh.ingest([join]);await fresh.drain();
      old.saveGroup({id:G,name:'合成群組',mode:c.groupEnabled===false?'off':'all',types:['text','image','file','video'],keyword:''});
      fresh.setGroup(G,{name:'合成群組',enabled:c.groupEnabled!==false});
      if(c.mode){old.ingest([start]);privateApi.ingest([start]);fresh.ingest([start]);await fresh.drain();}
      replies.length=0;
      old.ingest(structuredClone(c.events));privateApi.ingest(structuredClone(c.events));fresh.ingest(structuredClone(c.events));
      await old.archive();await Promise.all([fresh.drain(),fresh.drain()]);
      const ids=new Set(c.events.map(e=>e.webhookEventId));
      const oldRows=old.db.prepare('SELECT * FROM events').all().filter(r=>ids.has(r.id));
      const privateRows=old.db.prepare("SELECT * FROM private_messages WHERE direction='in'").all().filter(r=>ids.has(r.id));
      const newRows=fresh.records().filter(r=>ids.has(r.id));
      const oldPaths=oldRows.map(r=>JSON.parse(r.body).attachment).filter(Boolean).map(p=>path.join(root,'old',p));
      const newPaths=newRows.filter(r=>r.original_path).map(r=>r.original_path);
      const oldResult={indexed:oldRows.length+privateRows.length,originals:oldPaths.length,watermarks:0,imageReplies:0,privateTextPersisted:privateRows.filter(r=>r.text).length,
        statuses:[...oldRows,...privateRows].map(r=>r.status),fileNames:oldPaths.map(p=>path.basename(p))};
      const newResult={indexed:newRows.length,originals:newPaths.length,watermarks:newRows.filter(r=>r.mode&&r.watermark_path&&existsSync(r.watermark_path)).length,
        imageReplies:replies.filter(r=>r.messages[0].type==='image').length,privateTextPersisted:0,statuses:newRows.map(r=>r.status),fileNames:newPaths.map(p=>path.basename(p))};
      assert.deepEqual(counts(oldResult),c.expected.old,`${c.id}舊結果`);assert.deepEqual(counts(newResult),c.expected.new,`${c.id}新結果`);
      assert.equal(replies.filter(r=>r.messages[0].type==='text').length,c.notice||0,`${c.id}提醒Reply次數`);
      const hashes={downloadSha256:sha(MEDIA),oldOriginalSha256:oldPaths.map(p=>sha(readFileSync(p))),newOriginalSha256:newPaths.filter(p=>!p.endsWith('.txt')).map(p=>sha(readFileSync(p)))};
      assert.ok([...hashes.oldOriginalSha256,...hashes.newOriginalSha256].every(h=>h===hashes.downloadSha256),`${c.id}原圖位元組不可改變`);
      assert.equal(new Set(newPaths).size,newPaths.length,`${c.id}檔名不可覆寫`);
      for(const file of newPaths){assert.ok(path.basename(file).length<=120);assert.ok(file.length<=240);}
      if(c.id==='C10'){
        assert.equal(privateRows[0].text,'合成收件文字');
        assert.equal(fresh.db.prepare('SELECT body FROM inbox_events WHERE id=?').get('comparison-10').body,null);
      }
      if(c.mode)assert.equal(fresh.records().find(r=>r.id===start.webhookEventId).reply_status,'sent');
      rows.push({id:c.id,event:c.label,acceptance:c.refs,old:oldResult,new:newResult,
        result:JSON.stringify({...oldResult})===JSON.stringify({...newResult})?'一樣':'不一樣',reason:c.reason,hashes,
        sourceEvents:c.events.map(({replyToken,...e})=>e),oldDownloads:oldDownloads.length,newDownloads:newDownloads.length});
    }finally{fresh.close();old.db.close();}
  }
  const folder=path.resolve('docs/photo-inbox/evidence');mkdirSync(folder,{recursive:true});
  const evidence={baseline:BASELINE,oldSourceHashes,scope:'同合成事件實跑舊core+private-chat ingest與新核心；renderer stub，非影像品質驗收；無正式LINE、無AI、無外網。',
    cases:rows,checksRelaxed:'無。核對固定清單和五個樣本的 SHA-256，另存實際讀取的檔案雜湊。'};
  writeFileSync(path.join(folder,'comparison.json'),JSON.stringify(evidence,null,2)+'\n','utf8');
  const brief=r=>`索引${r.indexed}／原檔${r.originals}／浮水印${r.watermarks}／回圖${r.imageReplies}／私訊全文${r.privateTextPersisted}`;
  const md=['# 階段1新舊對照證據','',`固定樣本清單 SHA-256 為 \`${BASELINE}\`。五個離線樣本均已核對，原始換行和實際讀取的兩種雜湊分別保留在 comparison.json。`,
    '',evidence.scope,'','比較欄位：索引筆數／原檔數（含UTF-8文字）／浮水印數／圖片Reply數／舊私訊全文筆數。相同收件行為仍會依第6節產生不同目錄、檔名，逐列說明。',
    '','| 編號／事件 | 舊結果 | 新結果 | 一樣／不一樣 | 原因／驗收 |','| --- | --- | --- | --- | --- |',
    ...rows.map(r=>`| ${r.id} ${r.event} | ${brief(r.old)} | ${brief(r.new)} | ${r.result} | ${r.reason} ${r.acceptance} |`),
    '',`合成下載原圖SHA-256：\`${sha(MEDIA)}\`。所有已存媒體逐檔重算均相同；每筆雜湊陣列、實際檔名、原事件（移除Reply token）附在comparison.json。`,
    '','為了通過而放寬的檢查：無。','', '重跑：`node --test test/photo-inbox-comparison.test.mjs`；內部14組逐條斷言，外層Node測試計數1項。',''];
  writeFileSync(path.join(folder,'comparison.md'),md.join('\n'),'utf8');
  assert.equal(rows.length,14);
});
