import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {RELEASE_PUBLIC_KEY} from '../photo-inbox/installer/client.mjs';

const read=name=>readFile(name,'utf8');
const noticeName='使用前須知.txt',pdfName='LINE拍照收件小幫手_教學.pdf';

test('隨包說明｜登入版、服務版與 D 槽專用包分開說明，名稱符合後台',async()=>{
 const [notice,ui,view,main]=await Promise.all([
  read('photo-inbox/installer/'+noticeName),read('photo-inbox/desktop/ui.js'),
  read('photo-inbox/desktop/release-view.mjs'),read('photo-inbox/desktop/main.mjs'),
 ]);
 const about=ui.split('<h3>更新方式</h3>')[1].split('<h3>版本與作者</h3>')[0];
 if(RELEASE_PUBLIC_KEY!==null)assert.equal(createPublicKey(RELEASE_PUBLIC_KEY).asymmetricKeyType,'ed25519');
 assert.match(main,/releaseEnabled=Boolean\(session&&RELEASE_PUBLIC_KEY&&!independent\)/);
 const labels=['檢查更新','下載並更新','這版先不要','自動檢查新版','儲存設定','取消'];
 for(const text of [notice,about]){
  for(const item of [...labels,'D 槽獨立模式','-D 專用安裝包',
   '核定的本機更新包','手動安裝一次','GitHub','預設開啟','24 小時','連線必要資料','不傳 LINE 資料',
   '電腦名稱、公司或使用者名稱','並確認後才會下載','SHA-256','發行簽章','暫停收件','重新開啟後台','版本與收件狀態']){
   assert.ok(text.includes(item),'缺少更新操作或適用條件 '+item);
  }
  assert.doesNotMatch(text,/只核對管理者事先核定的本機更新包|關閉防毒|略過核對|自動安裝新版/);
 }
 for(const item of ['新版查詢未啟用','登入版啟用線上更新後','服務版未開放線上更新','開始功能表的登入版捷徑','Choose.exe'])assert.ok(notice.includes(item),item);
 for(const item of ['本版尚未啟用線上更新','一般版啟用線上更新後'])assert.ok(about.includes(item),item);
 for(const label of labels)assert.ok((ui+view).includes(label));
 assert.ok(!notice.includes('release-review')&&!about.includes('release-review'));
});

test('發行工具僅供作者使用，客戶端包裝只取必要產品與共用教學',async t=>{
 const [build,native,desktop,author,docs]=await Promise.all([
  read('photo-inbox/installer/build.mjs'),read('photo-inbox/installer/native.cs'),
  read('photo-inbox/desktop/main.mjs'),read('tools/release.mjs'),read('docs/photo-inbox/RELEASE-CHECK.md'),
 ]);
 assert.match(build,/cp\(path\.join\(repo,'photo-inbox'\),path\.join\(app,'photo-inbox'\)/);
 assert.match(build,/cp\(path\.join\(here,'使用前須知\.txt'\),path\.join\(payload,'使用前須知\.txt'\)\)/);
 assert.match(build,/cp\(tutorialPdf,path\.join\(payload,tutorialName\)\)/);
 assert.ok(build.includes("path.join(here,'使用前須知.txt')},before-use.txt"));
 assert.ok(build.includes('tutorialResource},'+'$'+'{tutorialAlias}'));
 assert.ok(native.includes('resource=tutorial?"line-tutorial.pdf":"before-use.txt"'));
 assert.ok(desktop.includes("notice:'"+noticeName+"',tutorial:'"+pdfName+"'"));
 assert.doesNotMatch(build,/tools[\\/]|['"]tools['"]|\.pptx|release-review|release-notes|release-manifest\.json/);
 const files=await readdir('photo-inbox',{recursive:true});
 assert.deepEqual(files.filter(name=>/(?:^|[\\/])(?:release\.mjs|release-(?:manifest|review)\.json|release-notes\.txt)|\.(?:pem|key|p12|pfx|pptx)$/i.test(name)),[]);
 for(const filename of files.filter(name=>/\.[cm]?js$/.test(name))){
  assert.doesNotMatch(await read(path.join('photo-inbox',filename)),/tools[\\/]release\.mjs|--public-key=|release-review\.json/);
 }
 assert.doesNotMatch(author,/generateKeyPair|process\.env|fetch\s*\(|node:(?:child_process|https?|net|tls)|--private-key|--upload/);
 for(const word of ['prepare','sign','verify','release-manifest.json','independent-d-v1','driveSource','草稿','更高版號','私鑰','不產生、不保存','本機假站']){
  assert.ok(docs.includes(word),word);
 }
 const root=await mkdtemp(path.join(tmpdir(),'release-package-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const output=path.join(root,'package.json');
 const built=spawnSync(process.execPath,['photo-inbox/installer/build.mjs','--version=0.5.10','--payload-package-output='+output],
  {encoding:'utf8',windowsHide:true,timeout:15_000});
 assert.equal(built.status,0,built.stderr);
 assert.deepEqual(await readdir(root),['package.json']);
 const pkg=await read(output);
 assert.equal(JSON.parse(pkg).version,'0.5.10');
 assert.doesNotMatch(pkg,/tools[\\/]release|release-manifest|release-review|--public-key|--private-key/);
});
