import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const noticeFile=new URL('../photo-inbox/installer/使用前須知.txt',import.meta.url);
const uiFile=new URL('../photo-inbox/desktop/ui.js',import.meta.url);

test('Issue 19：後台說明頁禁止已淘汰舊句',async()=>{
 const ui=await readFile(uiFile,'utf8'),about=ui.slice(ui.indexOf('function about(){'),ui.indexOf('\n',ui.indexOf('function about(){')));
 for(const old of ['圖片連結 24 小時後失效','圖片網址 24 小時失效，可能影響日後重新下載','更新由後台按鈕操作','媒體可能過期，不保證歷史補收','核對通道、webhook、憑證與圖文選單狀態'])assert.ok(!about.includes(old),old);
});

test('Issue 17：隨包須知保留 UTF-8 無 BOM 與 CRLF，禁止過時說法及固定版號',async()=>{
 const bytes=await readFile(noticeFile),text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 assert.notDeepEqual([...bytes.subarray(0,3)],[239,187,191],'維持原檔無 BOM');
 assert.ok(!text.endsWith('\r\n'),'維持原檔末尾無換行');
 assert.doesNotMatch(text,/(?<!\r)\n|\r(?!\n)|\uFFFD/);
 for(const old of ['圖片網址 24 小時失效，可能影響日後重新下載','更新由後台按鈕操作','媒體可能過期，不保證歷史補收','核對通道、webhook、憑證與圖文選單狀態','0.5.1'])assert.ok(!text.includes(old),old);
});

test('Issue 17：隨包與後台都說清楚移除、更新、暫時網址與三種位置',async()=>{
 const notice=await readFile(noticeFile,'utf8'),ui=await readFile(uiFile,'utf8');
 const about=ui.slice(ui.indexOf('function about(){'),ui.indexOf('\n',ui.indexOf('function about(){')));
 for(const [name,text] of [['隨包須知',notice],['使用說明／關於',about]]){
  for(const expected of ['預設保留收件資料、設定與 LINE 金鑰','同時清除設定與 LINE 金鑰','再次確認','清除設定、索引與金鑰','不會列出舊照片','下載核定的新版本','執行新版安裝檔','不必先解除安裝','未核定更新包時','不是公開版的一鍵下載','回傳浮水印照片用的暫時網址有效期為 24 小時','並非 LINE 原圖的下載期限','不會刪除收件資料夾內已存的原圖與浮水印照片','程式安裝、照片收件與內部資料是不同位置','背景','能寫入','Windows 文件資料夾下的 LINE收件','本機 ProgramData','一般 Windows 帳號開後台尚未完成實機確認'])assert.ok(text.includes(expected),`${name} 缺少：${expected}`);
 }
});

test('Issue 17：連線說明分清漏收、Quick Tunnel、兩種憑證與可觀察的狀態',async()=>{
 for(const file of [noticeFile,uiFile]){
  const text=await readFile(file,'utf8');
  for(const expected of ['恢復連線後不一定補得回來','官方未保證保存天數','測試與開發用臨時通道','沒有可用性保證','Channel secret','Channel access token','Access token','連線與執行狀態','執行中','已核對','已設定','圖文選單已建立','不能證明 Channel secret 正確','確認後台有收到並存檔'])assert.ok(text.includes(expected),expected);
 }
});

test('Issue 17：精靈完成頁限定浮水印暫時網址，不宣稱 LINE 原圖 24 小時過期',async()=>{
 const native=await readFile(new URL('../photo-inbox/installer/native.cs',import.meta.url),'utf8');
 assert.match(native,/回傳浮水印照片的暫時網址 24 小時失效，已存照片保留/);
 assert.doesNotMatch(native,/模式內相簿／轉傳照片可能加印；圖片網址 24 小時失效/);
});
