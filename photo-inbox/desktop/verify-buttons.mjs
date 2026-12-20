// 明確合成模式：逐一實點後台各種按鈕，記錄按後畫面；不啟動安裝器／背景服務。
import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import {mkdir,mkdtemp,readFile,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {verifyBrandIcon} from './verify-brand-icon.mjs';
import {verifyImportButtons} from './verify-import-buttons.mjs';

const argument=name=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3);
const evidence=path.resolve(argument('evidence')||'verification/fix1/desktop');await mkdir(evidence,{recursive:true});
const nativeDialogs=process.argv.includes('--native-dialogs');
if(nativeDialogs&&(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'))throw Error('原生對話框截圖只允許在 GitHub Windows runner');
// Windows runner 的 TEMP 可能使用 8.3 短路徑。資料夾選擇的測試回傳實際路徑。
const root=await realpath(await mkdtemp(path.join(tmpdir(),'pi-buttons-'))),env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const result={scope:'合成資料／模擬 LINE；未在真 LINE 手機或使用者電腦驗收',buttons:[],inventory:[],screenshots:[],nativeDialogs:[],errors:[]};
const app=await electron.launch({executablePath:electronPath,args:['--force-device-scale-factor=1',path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-buttons','--verification-root='+root],env,timeout:60000});
const run=promisify(execFile);let win,sequence=0;
function slug(value){return value.replace(/[^A-Za-z0-9.-]/g,'-');}
async function capture(id,target=win){const file=String(++sequence).padStart(3,'0')+'-'+slug(id)+'.png';await target.screenshot({path:path.join(evidence,file),fullPage:true});result.screenshots.push(file);return file;}
async function record(id,description,target=win){const screenshot=await capture(id,target);result.buttons.push({id,description,screenshot});}
async function nav(name){await win.locator(`[data-page="${name}"]`).click();await win.locator('h1').filter({hasText:name}).waitFor();}
async function state(){return win.evaluate(()=>window.photoInbox.invoke('state'));}
async function idle(){await win.waitForFunction(()=>document.querySelector('#notice')?.textContent!==null);await win.waitForTimeout(180);}
async function clickAction(name){await win.locator(`[data-action="${name}"]`).click();await idle();}
async function fakeOpen(file){await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);}
async function fakeSave(file){await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);}
async function inventory(page){
 const buttons=await win.locator('button:not(#appearance-name[hidden])').evaluateAll(nodes=>nodes.map(n=>({text:n.textContent.trim(),id:n.id||null,action:n.dataset.action||null,page:n.dataset.page||null,orientation:n.dataset.orientation||null,delta:n.dataset.delta||null,deleteField:!!n.dataset.deleteField,variant:n.dataset.variant||null,receiptPage:n.dataset.receiptPage??null,pref:!!n.dataset.pref,userSave:!!n.dataset.userSave,groupSave:!!n.dataset.groupSave,importAction:n.dataset.import||null})));
 result.inventory.push({page,buttons});
}
async function nativeCapture(id,locator,title){
 if(!nativeDialogs)return;
 await app.evaluate(({dialog})=>{dialog.showOpenDialog=globalThis.__nativeDialogs.open;dialog.showSaveDialog=globalThis.__nativeDialogs.save;});
 await locator.click();await win.waitForTimeout(700);
 try{
  const foreground=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class PhotoDialogEvidence { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n); }
'@; $s=[Text.StringBuilder]::new(1024); [void][PhotoDialogEvidence]::GetWindowText([PhotoDialogEvidence]::GetForegroundWindow(),$s,1024); [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $s.ToString()`],{windowsHide:true});
  assert.ok(foreground.stdout.includes(title),'原生對話框前景標題不符：'+foreground.stdout);
  const shot=await app.evaluate(async({desktopCapturer})=>{const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:1920,height:1080}});const source=sources[0];if(!source||source.thumbnail.isEmpty())throw Error('無法取得實際桌面影像');const b=source.thumbnail.toBitmap();let lo=255,hi=0;for(let i=0;i<b.length;i+=64){lo=Math.min(lo,b[i]);hi=Math.max(hi,b[i]);}if(hi-lo<20)throw Error('桌面影像近乎單色，不能冒稱有效截圖');return {png:source.thumbnail.toPNG().toString('base64'),display:source.display_id};});
  const screenshot=String(++sequence).padStart(3,'0')+'-'+id+'-native.png';await writeFile(path.join(evidence,screenshot),Buffer.from(shot.png,'base64'));result.screenshots.push(screenshot);result.nativeDialogs.push({id,title:foreground.stdout.trim(),screenshot,method:'Electron desktopCapturer actual screen + foreground title readback',review:'需目視確認不是黑圖／無關桌面'});
 }finally{
  await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$w=New-Object -ComObject WScript.Shell; $w.SendKeys('{ESC}')"],{windowsHide:true});await win.waitForTimeout(400);
 }
}
async function doc(action,expected){const opened=app.waitForEvent('window',{timeout:15000});await clickAction(action);const doc=await opened;if(action==='document.tutorial'){await doc.waitForURL(url=>url.protocol==='file:'&&decodeURIComponent(path.basename(url.pathname))===expected,{timeout:15000});assert.equal(decodeURIComponent(path.basename(new URL(doc.url()).pathname)),expected);await doc.waitForTimeout(1500);await record(action,'系統預設 PDF 開啟請求成功；同檔 '+expected+' 以 Electron PDF 預覽擷圖',doc);await doc.close();return;}await doc.getByRole('heading',{name:expected,exact:true}).waitFor();const text=await doc.locator('pre').innerText();assert.ok(text.trim());assert.ok(!/雲端合成驗收|Codex|\bCI\b/.test(text));await record(action,'實際開啟隨包 '+expected+'，唯讀文字視窗',doc);await doc.close();}

try{
 win=await app.firstWindow();win.on('pageerror',error=>result.errors.push(error.message));win.on('console',message=>{if(message.type()==='error')result.errors.push(message.text());});await win.getByText('最後收到資料',{exact:true}).waitFor({timeout:60000});
 result.brandIcon=await verifyBrandIcon({app,win,evidence});
 await app.evaluate(({dialog})=>{globalThis.__nativeDialogs={open:dialog.showOpenDialog,save:dialog.showSaveDialog};});
 win.on('dialog',dialog=>dialog.accept());
 const confirmChanges=()=>{
  new MutationObserver(()=>{
   const d=document.querySelector('.theme-question[open]');
   if(d&&!d.textContent.startsWith('確定刪除『'))d.querySelector('button').click();
  }).observe(document,{childList:true,subtree:true});
 };
 await win.addInitScript(confirmChanges);
 await win.evaluate(confirmChanges);

 // Inventory is based on every initial page and one added custom field; row instances share a button kind.
 const pageNames=await win.locator('[data-page]').evaluateAll(nodes=>nodes.map(n=>n.dataset.page));
 for(const page of pageNames){await nav(page);if(page==='浮水印設計器'){await clickAction('field.add');}
  await inventory(page);await record('nav.'+page,'點導覽進入「'+page+'」');
 }
 await nav('首頁');await win.locator('#refresh').click();await record('refresh','重新讀取後台資料');
 await clickAction('richMenu.rebuild');await win.locator('#rich-menu-status').filter({hasText:'憑證無效'}).waitFor();await record('richMenu.rebuild.failure','模擬錯誤憑證：首頁保持可用、顯示圖文選單未建立與原因');
 await clickAction('richMenu.rebuild');await win.getByRole('heading',{name:'圖文選單已建立',exact:true}).waitFor();await record('richMenu.rebuild','同一按鈕重試，模擬建立／附圖／設預設後顯示完成');
 await clickAction('webhook.reconfigure');await win.locator('#notice').filter({hasText:'WEBHOOK_URL_UNAVAILABLE'}).waitFor();await record('webhook.reconfigure','模擬尚無 tunnel 網址：按重新設定後顯示可診斷代碼，後台保持可用');
 await clickAction('destination.recheck');await record('destination.recheck','顯示存檔位置已恢復或仍無法使用');
 await clickAction('update.check');await win.locator('#notice').filter({hasText:'開發預覽版未安裝'}).waitFor();await record('update.check','未安裝的合成後台提示不能管理更新；安裝版更新另由 Installer E2E 實測');
 await clickAction('update.install');await win.locator('#notice').filter({hasText:'必須使用安裝版'}).waitFor();await record('update.install','實點更新並接受確認，顯示未安裝不可更新；不在本機跑安裝檔');
 await nativeCapture('errors.export',win.locator('[data-action="errors.export"]'),'錯誤紀錄.json');
 const errorFile=path.join(root,'errors.json');await fakeSave(errorFile);await clickAction('errors.export');await win.locator('#notice').filter({hasText:'已匯出'}).waitFor();assert.ok((await readFile(errorFile,'utf8')).startsWith('['));await record('errors.export','對話框選擇以合成路徑注入；實際匯出檔存在，去敏 JSON');
 await clickAction('go.receipts');await record('go.receipts','實點查看全部收件後開啟收件瀏覽');
 const previousPage=win.getByRole('button',{name:'上一頁',exact:true}),nextPage=win.getByRole('button',{name:'下一頁',exact:true});assert.equal(await previousPage.isDisabled(),true);assert.equal(await nextPage.isDisabled(),true);await record('receipts.previous','單頁合成資料時，上一頁按鈕正確停用');await record('receipts.next','單頁合成資料時，下一頁按鈕正確停用；25 件實際翻頁另由 Issue #18 驗收覆蓋');
 const original=win.locator('[data-open="synthetic-text"][data-variant="original_path"]');
  let nextWindow=app.waitForEvent('window',{timeout:15000});await original.click();let opened=[await nextWindow];assert.equal(app.windows().filter(w=>w!==win).length,1);await opened[0].locator('pre').waitFor();await record('file.open.original_path','實點原件，實際讀取已授權 TXT 並開唯讀視窗',opened[0]);await opened[0].close();
  const watermarked=win.locator('[data-open="buttons-image"][data-variant="watermark_path"]');await watermarked.waitFor();nextWindow=app.waitForEvent('window',{timeout:15000});await watermarked.click();opened=[await nextWindow];assert.equal(app.windows().filter(w=>w!==win).length,1);await opened[0].locator('img').waitFor();await opened[0].waitForFunction(()=>document.querySelector('img').naturalWidth>0);await record('file.open.watermark_path','實點浮水印，實際讀取已授權 JPEG 並開圖片視窗',opened[0]);await opened[0].close();
 for(const sizeMb of [3,9,19])for(const extension of ['jpg','png'])for(const variant of ['original_path','watermark_path']){
  const id=`large-${sizeMb}mb-${extension}`,button=win.locator(`[data-open="${id}"][data-variant="${variant}"]`),next=app.waitForEvent('window',{timeout:15000});
  await button.click();const preview=await next;await preview.locator('img').waitFor({timeout:15000});
  const dimensions=await preview.locator('img').evaluate(image=>({naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight}));
  assert.ok(dimensions.naturalWidth>0&&dimensions.naturalHeight>0,`${sizeMb} MB ${extension} ${variant} 圖片未解碼`);
  result.buttons.push({id:`file.open.${variant}.${sizeMb}mb.${extension}`,description:`Windows Electron 實際開啟 ${sizeMb} MB ${extension.toUpperCase()} 並驗證 naturalWidth > 0`,dimensions});
  await preview.close();
 }
 {
  const next=app.waitForEvent('window',{timeout:15000});await win.locator('[data-open="large-3mb-txt"][data-variant="original_path"]').click();const preview=await next;
  await preview.locator('pre').waitFor({timeout:15000});assert.ok((await preview.locator('pre').innerText()).startsWith('大型文字預覽驗收'));
  result.buttons.push({id:'file.open.original_path.3mb.txt',description:'Windows Electron 實際開啟超過網址上限的 3 MB TXT'});await preview.close();
 }
 await nav('使用者核准');await win.locator('[data-pref]').first().click();await record('user.preferences','展開個人偏好與有效設定');await win.locator('[data-user-save]').first().click();await win.locator('#notice').filter({hasText:'已儲存'}).waitFor();await record('user.save','儲存該使用者的顯示名稱／狀態');
 await nav('群組管理');await win.locator('[data-key="group.id"]').fill('synthetic-buttons-group');await win.locator('[data-key="group.name"]').fill('按鈕驗證群組');await clickAction('group.new');await win.locator('#notice').filter({hasText:'已新增'}).waitFor();await record('group.new','新增群組後顯示未加入、預設停用');await win.locator('[data-group-save]').first().click();await win.locator('#notice').filter({hasText:'已儲存'}).waitFor();await record('group.save','群組儲存後重新讀回');
 await nav('全體設定');
 await win.click('#open-appearance');
 await win.locator('#appearance[open]').waitFor();
 await record('appearance.open','從全體設定開啟外觀。編輯與匯入測試另見 verify-appearance.mjs。');
 await win.click('#ap-close');
 await app.evaluate(({shell})=>{globalThis.__verificationOpenPaths=[];shell.openPath=async target=>{globalThis.__verificationOpenPaths.push(target);return '';};});await clickAction('destination.open');assert.deepEqual(await app.evaluate(()=>globalThis.__verificationOpenPaths),[path.join(root,'receipts')]);await record('destination.open','呼叫 shell.openPath，參數精確等於目前生效的收件資料夾');await nativeCapture('folder.choose',win.locator('[data-action="folder.choose"]'),'選擇收件資料夾');await fakeOpen(path.join(root,'receipts'));await clickAction('folder.choose');assert.equal(await win.locator('[data-key="destination"]').inputValue(),path.join(root,'receipts'));await record('folder.choose','選擇合成收件資料夾並填入欄位；實際原生對話框另列');await clickAction('settings.preview');await win.locator('#settings-preview').filter({hasText:'.jpg'}).waitFor();await record('settings.preview','顯示新收件檔名與保存路徑預覽');await clickAction('settings.save');await win.locator('#notice').filter({hasText:'設定已儲存'}).waitFor();await record('settings.save','確認後儲存，提示只影響新資料');
 await win.locator('[data-key="secret"]').fill('synthetic-secret');await win.locator('[data-key="token"]').fill('synthetic-token');await clickAction('credentials.save');await win.locator('#notice').filter({hasText:/憑證已加密儲存|安全儲存/}).waitFor();await record('credentials.save','Windows 加密保存合成憑證／若不可用明示錯誤，未冒稱已連線');
 await clickAction('service.restart');await win.locator('#notice').filter({hasText:'必須使用安裝版'}).waitFor();await record('service.restart','實點套用新憑證並重啟，未安裝版拒絕；真正 SCM 重啟僅由隔離 Installer E2E 驗證');
 await nav('浮水印設計器');assert.equal(await win.locator('[data-field="sender"]').count(),0);assert.equal((await state()).fieldDefaults.some(field=>field.id==='sender'),false);assert.equal(await win.locator('[data-key="restoreFieldId"] option').filter({hasText:'拍攝者'}).count(),0);await record('issue26.default.no-sender','預設樣板沒有拍攝者，「＋ 加回欄位」的來源清單也沒有拍攝者');
 await clickAction('template.new');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await record('template.new','建立一份新樣板並切換至它');await clickAction('template.clone');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await record('template.clone','複製目前樣板');await clickAction('field.add');let custom=win.locator('[data-field^="custom-"]').last();await custom.locator('input[data-key$=".label"]').fill('保留的自訂欄位');await record('field.add','新增第一個自訂文字欄位');
 const received=win.locator('[data-field="receivedAt"]');await received.locator('input[data-key$=".label"]').fill('拍照時間');await win.waitForTimeout(300);await record('field.rename','收到時間改名為拍照時間，預覽重新產生並使用新名稱');
 await nativeCapture('logo.choose',win.locator('[data-action="logo.choose"]'),'選擇 PNG LOGO');await fakeOpen(path.join(root,'app','samples','logo.png'));await clickAction('logo.choose');await win.getByText(/已載入 PNG；請在欄位勾選 LOGO 顯示。/).waitFor();await record('logo.choose','載入實際合成 PNG，預覽顯示 LOGO 已載入');
 const changePreview=async action=>{const before=await win.locator('#preview').getAttribute('src');await action();await win.waitForFunction(old=>{const image=document.querySelector('#preview');return image?.naturalWidth>0&&image.src!==old;},before);};
 await changePreview(()=>win.locator('[data-key="appearance.position"]').selectOption('top-left'));await record('issue26.logo.top-left.landscape','橫式左上：LOGO 固定在文字左側，整組位於左上');
 await changePreview(async()=>{await win.locator('[data-orientation="portrait"]').click();await win.locator('[data-key="appearance.position"]').selectOption('middle-center');await win.locator('[data-key="appearance.background"]').selectOption('block');});await record('issue26.logo.middle-center.portrait.block','直式正中且有半透明底框：底框包住 LOGO 與文字');
 await changePreview(async()=>{await win.locator('[data-orientation="landscape"]').click();await win.locator('[data-key="appearance.position"]').selectOption('bottom-right');await win.locator('[data-key="appearance.background"]').selectOption('table');});await record('issue26.logo.bottom-right.landscape.table','橫式右下且有小白板表格：底框包住 LOGO 與文字');
 await win.locator('[data-orientation="portrait"]').click();await win.waitForFunction(()=>document.querySelector('#preview-meta').textContent.startsWith('650 × 1000'));const beforeDrag=await win.locator('#preview').getAttribute('src'),previewBox=await win.locator('#preview').boundingBox();await win.mouse.move(previewBox.x+previewBox.width*.25,previewBox.y+previewBox.height*.35);await win.mouse.down();await win.mouse.move(previewBox.x+previewBox.width*.68,previewBox.y+previewBox.height*.62);await win.mouse.up();await win.waitForFunction(old=>document.querySelector('#preview')?.src!==old,beforeDrag);assert.equal(await win.locator('[data-key="appearance.position"]').inputValue(),'free');await record('issue26.logo.free.portrait','直式預覽實際拖放一次，LOGO 與文字整組移到自由位置');
 for(const id of ['receivedAt','logo','project']){const row=win.locator(`[data-field="${id}"]`),label=await row.locator('input[data-key$=".label"]').inputValue();await row.getByRole('button',{name:'刪除',exact:true}).click();assert.equal(await win.locator('#question-body').textContent(),`確定刪除『${label}』？`);await win.keyboard.press('Enter');await row.waitFor({state:'detached'});assert.equal(await win.locator(`[data-field="${id}"]`).count(),0);}
 await win.locator('[data-field^="custom-"]').scrollIntoViewIfNeeded();await win.waitForFunction(()=>document.querySelector('#preview')?.naturalWidth>0);await record('field.delete','收到時間、LOGO、工程名稱皆可刪除；拍攝者從預設與可加回清單永久移除');
 await win.locator('[data-move][data-delta="-1"]').last().click();await record('field.move.up','實點欄位上移，順序更新');await win.locator('[data-move][data-delta="1"]').nth(1).click();await record('field.move.down','實點欄位下移，順序更新');
 await clickAction('template.save');await win.locator('#notice').filter({hasText:'樣板已儲存'}).waitFor();const savedTemplateId=await win.locator('[data-key="templateId"]').inputValue();await record('template.save','樣板儲存後讀回');
 await clickAction('template.default');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await win.reload();await win.getByText('最後收到資料',{exact:true}).waitFor({timeout:60000});await nav('浮水印設計器');await win.waitForFunction(()=>document.querySelector('#preview')?.naturalWidth>0);for(const id of ['receivedAt','sender','logo','project'])assert.equal(await win.locator(`[data-field="${id}"]`).count(),0);const savedState=(await state()).templates.find(template=>template.id===savedTemplateId);assert.ok(savedState.logo.data,'刪除 LOGO 欄位不得刪掉樣板 LOGO 圖檔');await record('field.delete.persisted','儲存並重新載入後台後三個刪除欄位與拍攝者都不存在，LOGO 圖檔仍保留');
 await win.locator('[data-key="restoreFieldId"]').selectOption('project');await clickAction('field.restore');assert.equal(await win.locator('[data-field="project"]').count(),1);assert.equal(await win.locator('[data-key="restoreFieldId"] option').filter({hasText:'拍攝者'}).count(),0);await record('field.restore','「＋ 加回欄位」可加回工程名稱，但清單永遠不列拍攝者');await clickAction('template.save');await win.locator('#notice').filter({hasText:'樣板已儲存'}).waitFor();
 const validTemplate=(await state()).templates.find(template=>template.id===savedTemplateId),senderField={id:'sender',label:'拍攝者',showLabel:true,defaultValue:'',enabled:true,allowUserValue:false,allowUserToggle:false};await assert.rejects(win.evaluate(template=>window.photoInbox.invoke('template.save',template),{...validTemplate,fields:[...validTemplate.fields,senderField]}));await assert.rejects(win.evaluate(template=>window.photoInbox.invoke('template.save',template),{...validTemplate,fields:[]}),/至少要保留一個欄位/);result.checks??=[];result.checks.push('controller 拒絕新增 sender，且空欄位仍以「至少要保留一個欄位」拒絕；sender 精確錯誤由 controller 單元測試驗證');
 while(await win.locator('[data-field]').count()){const row=win.locator('[data-field]').first(),count=await win.locator('[data-field]').count();await row.getByRole('button',{name:'刪除',exact:true}).click();await win.keyboard.press('Enter');await win.waitForFunction(n=>document.querySelectorAll('[data-field]').length<n,count);}assert.equal(await win.locator('[data-field]').count(),0);await clickAction('template.save');await win.locator('#notice').filter({hasText:'至少要保留一個欄位'}).waitFor();await record('template.save.empty-rejected','前端刪到零欄位時不能儲存，顯示中文提示「至少要保留一個欄位」');await win.locator('#refresh').click();await win.waitForTimeout(300);await nav('浮水印設計器');await clickAction('logo.clear');await record('logo.clear','LOGO 欄位已刪除時仍可清除保留的 LOGO 圖檔，不會發生畫面錯誤');
 const templateFile=path.join(root,'template.json');
 // showOpenDialog/showSaveDialog restore uses retained native functions before each native test.
 await nativeCapture('template.export',win.locator('[data-action="template.export"]'),'樣板.json');await fakeSave(templateFile);await clickAction('template.export');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();assert.ok(JSON.parse(await readFile(templateFile,'utf8')).template);await record('template.export','另存路徑由合成注入，真實匯出 JSON 已讀回');
 await nativeCapture('template.import',win.locator('[data-action="template.import"]'),'選擇樣板 JSON');await fakeOpen(templateFile);await clickAction('template.import');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await record('template.import','選取合成匯出檔，實際匯入並切換至新樣板');
 for(const o of ['portrait','landscape']){await win.locator(`[data-orientation="${o}"]`).click();await win.waitForFunction(o=>document.querySelector('#preview-meta').textContent.startsWith(o==='portrait'?'650 × 1000':'1000 × 650'),o);await record('orientation.'+o,'切換'+o+'照片，實際重新產生浮水印預覽');}
 await clickAction('template.default');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await record('template.default','設為全體預設後讀回標記');await clickAction('template.clone');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await clickAction('template.delete');await win.locator('#notice').filter({hasText:'操作完成'}).waitFor();await record('template.delete','接受刪除確認，移除非預設合成樣板後切回可用樣板');
 await nav('使用說明／關於');await doc('document.notice','使用前須知.txt');await doc('document.tutorial','LINE拍照收件小幫手_教學.pdf');
 await verifyImportButtons({root,win,nav,fakeOpen,inventory,record});
 const covered=new Set(result.buttons.map(row=>row.id));const missing=[],unmapped=[];
 for(const {page,buttons} of result.inventory)for(const b of buttons){let id=b.action||b.importAction&&'import.'+b.importAction||b.page&&'nav.'+b.page||b.orientation&&'orientation.'+b.orientation||b.delta&&'field.move.'+(b.delta==='-1'?'up':'down')||b.deleteField&&'field.delete'||b.variant&&'file.open.'+b.variant||b.receiptPage!==null&&'receipts.'+(b.text==='上一頁'?'previous':'next')||b.pref&&'user.preferences'||b.userSave&&'user.save'||b.groupSave&&'group.save'||b.id==='refresh'&&'refresh'||b.id==='open-appearance'&&'appearance.open';if(!id)unmapped.push({page,button:b});else if(!covered.has(id))missing.push(id);}
 result.unmapped=unmapped;result.missing=[...new Set(missing)];assert.deepEqual(result.unmapped,[]);assert.deepEqual(result.missing,[]);assert.deepEqual(result.errors,[]);result.passed=true;
}catch(error){result.error=error.stack;if(win)await capture('failure').catch(()=>{});throw error;}
finally{await writeFile(path.join(evidence,'buttons-manifest.json'),JSON.stringify(result,null,2)+'\n');await app.close();}
console.log(JSON.stringify({passed:result.passed,buttons:result.buttons.length,nativeDialogs:result.nativeDialogs.length,missing:result.missing,evidence},null,2));
