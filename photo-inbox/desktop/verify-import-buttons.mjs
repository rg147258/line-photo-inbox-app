import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function verifyImportButtons({root,win,nav,fakeOpen,inventory,record}){
 const source=path.join(root,'folder-import');
 await mkdir(source);
 const valid=await readFile(path.join(root,'app','samples','logo.png'));
 for(let i=0;i<32;i++)await writeFile(path.join(source,`重複-${i}.png`),valid);
 for(let i=0;i<31;i++)await writeFile(path.join(source,`損壞-${i}.png`),valid.subarray(0,12));
 const button=action=>win.locator(`[data-import="${action}"]`).first();
 const preview=win.locator('#import-preview'),job=win.locator('#import-job');

 await nav('匯入照片');
 await fakeOpen(source);
 await button('choose').click();
 await win.getByText(source,{exact:true}).waitFor();
 await record('import.choose','選擇合成來源資料夾並核對顯示路徑');
 await win.getByLabel('群組名稱').fill('按鈕驗證群組');
 await win.getByLabel('相簿名稱').fill('合成匯入相簿');
 await button('scan').click();
 await preview.waitFor();
 assert.match(await preview.innerText(),/預計新增\s+1\b/);
 assert.match(await preview.innerText(),/重複\s+31\b/);
 await inventory('匯入照片預覽');
 await record('import.scan','預覽 1 張新增及 31 張重複');
 await button('cancel').click();
 await preview.waitFor({state:'hidden'});
 assert.equal(await job.count(),0);
 await record('import.cancel','取消後回到來源設定');

 await button('scan').click();
 await preview.waitFor();
 await button('start').click();
 const partial=job.getByRole('heading',{name:'匯入有未完成項目',exact:true});
 await partial.waitFor();
 assert.match(await job.innerText(),/新增\s+1\b/);
 assert.match(await job.innerText(),/失敗\s+31\b/);
 await inventory('匯入照片結果');
 await record('import.start','新增 1 張並逐張列出重複與失敗');

 const waitForRows=(table,count)=>win.waitForFunction(({table,count})=>
  document.querySelectorAll('#import-job table')[table]?.tBodies[0]?.rows.length===count,{table,count});
 for(const [next,previous,table] of [['next','previous',0],['duplicateNext','duplicatePrevious',1]]){
  assert.equal(await job.locator('table').nth(table).locator('tbody tr').count(),30);
  await button(next).click();
  await waitForRows(table,1);
  await record('import.'+next,'明細的第二頁顯示最後一筆');
  await button(previous).click();
  await waitForRows(table,30);
  await record('import.'+previous,'明細回到第一頁並顯示 30 筆');
 }

 await button('retry').click();
 await preview.waitFor();
 assert.match(await preview.innerText(),/共\s+31 張/);
 assert.match(await preview.innerText(),/重複\s+0\b/);
 await record('import.retry','只有 31 張失敗照片進入重試預覽');
 await button('cancel').click();
 await preview.waitFor({state:'hidden'});
 await button('history').click();
 await partial.waitFor();
 assert.match(await job.innerText(),/失敗\s+31\b/);
 await record('import.history','從最近的匯入重新開啟結果並核對張數');
}
