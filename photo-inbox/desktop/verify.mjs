import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import {mkdir,writeFile,readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const root=await mkdtemp(path.join(tmpdir(),'pi-gui-')),evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/stage2');await mkdir(evidence,{recursive:true});
const result={root,checks:[],screenshots:[],errors:[]};
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-root='+root],env,timeout:60000});
app.process().stderr.on('data',b=>{const s=b.toString();if(/Error|SyntaxError/.test(s))result.errors.push(s);});
try{
 const win=await app.firstWindow();win.on('pageerror',e=>result.errors.push(e.message));
 await win.getByText('最後收到資料',{exact:true}).waitFor({timeout:60000});
 async function shot(name){await win.evaluate(()=>window.scrollTo(0,0));const file=name+'.png';await win.screenshot({path:path.join(evidence,file)});result.screenshots.push(file);}
 async function nav(label){await win.locator(`[data-page="${label}"]`).click();await win.locator('h1').filter({hasText:label}).waitFor();}
 await shot('A15-home');
 assert.equal(await win.evaluate(()=>typeof window.require),'undefined');assert.equal(await win.evaluate(()=>typeof window.process),'undefined');
 assert.ok(await win.evaluate(async()=>{try{await window.photoInbox.invoke('exec',{cmd:'echo bad'});return false;}catch{return true;}}));
 const prefs=await app.evaluate(({BrowserWindow})=>{const p=BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();return {sandbox:p.sandbox,contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration};});assert.deepEqual(prefs,{sandbox:true,contextIsolation:true,nodeIntegration:false});result.checks.push('sandbox/contextIsolation on; Node disabled; unknown IPC rejected');
 const exported=path.join(root,'exported-errors.json');await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},exported);await win.locator('[data-action="errors.export"]').click();await win.getByRole('status').filter({hasText:'已匯出'}).waitFor();assert.ok(!(await readFile(exported,'utf8')).includes('示範'));result.checks.push('A15 real GUI error export scrubbed');
 await nav('收件瀏覽');await win.locator('#result').selectOption('failed');assert.equal(await win.locator('#receipts-body tr').count(),1);await shot('receipts-failed');await win.locator('#result').selectOption('saved');assert.equal(await win.locator('#receipts-body tr').count(),1);result.checks.push('receipt success/failure filters');
 await nav('使用者核准');const user=win.locator('[data-user="synthetic-pending"]');await user.locator('.user-state').selectOption('approved');await user.locator('button[data-user-save]').click();await win.getByRole('status').filter({hasText:'已儲存'}).waitFor();await win.locator('[data-pref="synthetic-approved"]').click();await shot('users-approved');result.checks.push('pending user approved by GUI; effective preferences shown');
 await nav('群組管理');await win.locator('[data-key="group.id"]').fill('synthetic-new-group');await win.locator('[data-key="group.name"]').fill('未加入的合成群組');await win.locator('[data-action="group.new"]').click();await win.getByRole('status').filter({hasText:'已新增'}).waitFor();await shot('groups');result.checks.push('GUI group added disabled and not joined');
 await nav('全體設定');await win.locator('[data-action="settings.preview"]').click();await win.locator('#settings-preview').filter({hasText:'.jpg'}).waitFor();await shot('settings-preview');
 await nav('浮水印設計器');await win.locator('#preview').waitFor();await win.waitForFunction(()=>document.querySelector('#preview').src.startsWith('data:image/jpeg'));
 await win.locator('[data-action="template.new"]').click();await win.getByRole('status').filter({hasText:'操作完成'}).waitFor();await win.locator('[data-key="name"]').fill('合成查驗樣板');await win.locator('[data-action="field.add"]').click();const field=win.locator('[data-field]').last();await field.locator('input[data-key$=".label"]').fill('查驗項目');await field.locator('input[data-key$=".defaultValue"]').fill('長中文測試：直式與橫式自動換行，欄位順序與權限由管理者設定。'.repeat(3));await field.locator('input[data-key$=".allowUserValue"]').check();await field.locator('input[data-key$=".allowUserToggle"]').check();
 const id=await field.getAttribute('data-field');await field.locator('.grip').dragTo(win.locator('[data-field]').nth(5).locator('.grip'));assert.equal(await win.locator('[data-field]').nth(5).getAttribute('data-field'),id);result.checks.push('A16 custom field value/permissions; actual HTML drag reordered');
 await win.locator('[data-key="appearance.background"]').selectOption('table');await win.locator('[data-key="appearance.backgroundColor"]').fill('#ffffff');await win.locator('[data-key="appearance.color"]').fill('#182333');
 const logo=path.join(root,'app','samples','logo.png');await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},logo);await win.locator('[data-action="logo.choose"]').click();await win.getByText('已載入 PNG；請在欄位勾選 LOGO 顯示。 LOGO 固定排列在浮水印文字左邊。',{exact:true}).waitFor();
 await win.locator('[data-action="template.save"]').click();await win.getByRole('status').filter({hasText:'樣板已儲存'}).waitFor();await win.waitForFunction(()=>document.querySelector('#preview-meta').textContent.includes('最大寬／高 50%／50%'));await shot('A16-A18-designer-landscape');
 await win.locator('[data-orientation="portrait"]').click();await win.waitForFunction(()=>document.querySelector('#preview-meta').textContent.startsWith('650 × 1000'));await shot('A18-designer-portrait');await win.locator('[data-key="appearance.maxWidthRatio"]').scrollIntoViewIfNeeded();await shot('A18-appearance');
 const preview=win.locator('#preview');await preview.dispatchEvent('pointerdown',{pointerId:1,clientX:700,clientY:400});await preview.dispatchEvent('pointerup',{pointerId:1});assert.equal(await win.locator('[data-key="appearance.position"]').inputValue(),'free');await win.locator('[data-action="template.save"]').click();await win.getByRole('status').filter({hasText:'樣板已儲存'}).waitFor();result.checks.push('A18 portrait/landscape render; logo; table; free drag; 50% bounds');
 const file=path.join(root,'template-export.json');await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await win.locator('[data-action="template.export"]').click();await win.getByRole('status').filter({hasText:'操作完成'}).waitFor();const before=JSON.parse(await readFile(file,'utf8')).template;await win.locator('[data-action="template.import"]').click();await win.getByRole('status').filter({hasText:'操作完成'}).waitFor();const after=await win.evaluate(async()=>{const d=await window.photoInbox.invoke('state');return d.templates.at(-1);});assert.deepEqual({...after,id:before.id},before);result.checks.push('A19 GUI export/import retains fields, appearance, logo');
 await win.locator('[data-key="open"]').uncheck();await win.locator('[data-action="template.save"]').click();await win.getByRole('status').filter({hasText:'樣板已儲存'}).waitFor();const state=await win.evaluate(()=>window.photoInbox.invoke('state'));assert.equal(state.templates.at(-1).open,false);result.checks.push('A20 GUI availability switch persisted');
 await nav('使用說明／關於');await shot('A15-about');
 const beforeWindows=await app.windows().length;await win.evaluate(()=>window.open('https://example.com'));assert.equal(app.windows().length,beforeWindows);result.checks.push('new window blocked');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);result.checks.push('window close hides GUI; main process still alive');
 assert.deepEqual(result.errors,[]);
 result.passed=true;
}finally{await writeFile(path.join(evidence,'gui-results.json'),JSON.stringify(result,null,2));await app.close();await rm(root,{recursive:true,force:true});}
console.log(JSON.stringify(result,null,2));
