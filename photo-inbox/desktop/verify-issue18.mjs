import {_electron as electron} from 'playwright-core';
import electronPath from 'electron';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const evidence=path.resolve(process.env.PHOTO_INBOX_EVIDENCE||'docs/photo-inbox/evidence/issue18');
await mkdir(evidence,{recursive:true});
const root=await mkdtemp(path.join(tmpdir(),'pi-issue18-')),env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:electronPath,args:[path.resolve('photo-inbox/desktop/main.mjs'),'--synthetic-verification','--verification-paging','--verification-root='+root],env,timeout:120000});
const result={synthetic:true,count:25,pages:[],buttons:{},filtersResetToFirstPage:false,screenshots:[]};
try{
 const win=await app.firstWindow();await win.locator('[data-page="收件瀏覽"]').click();await win.locator('#receipts-body tr').nth(9).waitFor({timeout:120000});
 const first=await win.evaluate(()=>window.photoInbox.invoke('receipts.list',{page:1,pageSize:10}));
 assert.equal('rows' in await win.evaluate(()=>window.photoInbox.invoke('state')),false);assert.equal(first.total,25);assert.equal(first.pages,3);assert.equal(first.rows.length,10);assert.equal(first.rows[0].id,'paging-25');
 result.pages.push({page:1,count:first.rows.length,first:first.rows[0].id,last:first.rows.at(-1).id});
 await win.screenshot({path:path.join(evidence,'收件分頁-第1頁.png'),fullPage:true});result.screenshots.push('收件分頁-第1頁.png');
 await win.getByRole('button',{name:'下一頁',exact:true}).click();await win.getByText('第 2／3 頁',{exact:true}).waitFor();
 const second=await win.evaluate(()=>window.photoInbox.invoke('receipts.list',{page:2,pageSize:10}));assert.equal(second.rows.length,10);result.pages.push({page:2,count:10,first:second.rows[0].id,last:second.rows.at(-1).id});
 await win.screenshot({path:path.join(evidence,'收件分頁-第2頁.png'),fullPage:true});result.screenshots.push('收件分頁-第2頁.png');
 for(const name of ['開啟原件','開啟浮水印']){await win.getByRole('button',{name,exact:true}).first().click();await win.waitForTimeout(1000);const preview=app.windows().find(candidate=>candidate!==win);assert.ok(preview,`${name} 未開啟預覽視窗：${await win.locator('#notice').textContent()}`);await preview.locator('img').waitFor();result.buttons[name]=true;await preview.close();}
 await app.evaluate(({shell})=>{globalThis.__issue18Locations=[];shell.showItemInFolder=target=>globalThis.__issue18Locations.push(target);});
 await win.getByRole('button',{name:'開啟檔案位置',exact:true}).first().click();const locations=await app.evaluate(()=>globalThis.__issue18Locations);assert.equal(locations.length,1);assert.equal(locations[0],second.rows[0].original_path);result.buttons['開啟檔案位置']=true;
 await win.locator('#scope').selectOption('group');await win.getByText('第 1／1 頁',{exact:true}).waitFor();assert.equal(await win.locator('#receipts-body tr').count(),1);assert.match(await win.locator('#receipts-body').textContent(),/沒有符合條件/);result.filtersResetToFirstPage=true;
 await win.locator('#scope').selectOption('');await win.getByText('第 1／3 頁',{exact:true}).waitFor();await win.getByRole('button',{name:'下一頁',exact:true}).click();await win.getByText('第 2／3 頁',{exact:true}).waitFor();await win.getByRole('button',{name:'下一頁',exact:true}).click();await win.getByText('第 3／3 頁',{exact:true}).waitFor();
 const third=await win.evaluate(()=>window.photoInbox.invoke('receipts.list',{page:3,pageSize:10}));assert.equal(third.rows.length,5);result.pages.push({page:3,count:5,first:third.rows[0].id,last:third.rows.at(-1).id});
 result.passed=true;
}finally{await app.close();}
await writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
await writeFile(path.join(evidence,'comparison.md'),`| 項目 | 舊做法 | 新做法 |\n| --- | --- | --- |\n| 收件載入 | 一次載入全部，再由畫面篩選 | 服務端每次只查當頁 10 件 |\n| 25 件分頁 | 1 頁 25 件 | 3 頁：10／10／5 |\n| 排序 | 寫入順序由舊到新 | 收到時間新到舊；第 1 件 paging-25 |\n| 一般模式更新 | 10 頁首次安裝精靈，需重填 2 組金鑰 | 2 步：確認更新 → 完成；不重填金鑰 |\n`,'utf8');
console.log(JSON.stringify(result,null,2));
