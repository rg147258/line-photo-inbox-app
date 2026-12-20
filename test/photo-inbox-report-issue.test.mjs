import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildIssueReport,createIssueReporter,REPORT_ISSUE_ENABLED,REPORT_URL_LIMIT} from '../photo-inbox/desktop/report-issue.mjs';
import {openReportBrowser,browserScript} from '../photo-inbox/desktop/report-browser.mjs';
import {reportButton} from '../photo-inbox/desktop/report-view.mjs';
import {fixture,privateStrings} from './fixtures/photo-export.mjs';

const meta={version:'0.5.4-test1',windows:'10.0.26100'};
function decodedText(url){const p=new URL(url).searchParams;return `小幫手版本：${p.get('version')}\nWindows：${p.get('windows')}\n最近錯誤：${p.get('errors')}`;}
test('Issue19：既有出口反例 → 預覽／剪貼簿／網址一致且零洩漏，預覽固定至取消',async()=>{
 const {service}=fixture(),privateValues=[...privateStrings,'fake-key-19:example-secret','fake@example.invalid','C:\\Users\\Fake19\\photo.jpg'];
 try{
  for(const [i,value] of privateValues.entries())service.core.db.prepare('INSERT INTO inbox_events(account,id,received,kind,status,error,reply_status) VALUES(?,?,?,?,?,?,?)').run('local','private-19-'+i,1900000000000+i,'image','failed',value,'not_attempted');
  service.core.db.prepare('INSERT INTO inbox_events(account,id,received,kind,status,error,reply_status) VALUES(?,?,?,?,?,?,?)').run('local','very-long-19',1900000000010,'image','failed','假金鑰-'+ 'x'.repeat(100000),'not_attempted');
  let opened,copied,reads=0;const r=createIssueReporter({enabled:true,readReport:()=>{reads++;return {...meta,rows:service.exportErrors()};},openBrowser:url=>{opened=url;},writeClipboard:text=>{copied=text;}});
  const preview=await r.invoke('report.preview');assert.equal(reads,1);
  // New data after preview must not silently enter the browser/clipboard.
  service.core.db.prepare('INSERT INTO inbox_events(account,id,received,kind,status,error,reply_status) VALUES(?,?,?,?,?,?,?)').run('local','later',2000000000000,'image','failed','NEW_ERROR','not_attempted');
  await r.invoke('report.copy');await r.invoke('report.open');assert.equal(reads,1);
  assert.equal(preview.text,copied);assert.equal(copied,decodedText(opened));
  for(const value of privateValues)for(const output of [preview.text,copied,decodeURIComponent(opened)])assert.ok(!output.includes(value),value);
  assert.match(copied,/OTHER_ERROR/);assert.ok(opened.length<=REPORT_URL_LIMIT);
  const query=new URL(opened).searchParams;assert.deepEqual([...query.keys()],['template','version','windows','errors']);assert.equal(query.get('template'),'feedback.yml');
  await r.invoke('report.cancel');await assert.rejects(r.invoke('report.open'),/請先預覽/);
 }finally{await service.close();}
});
test('Issue19：零筆、超過五種、超長原文／版本及縮短網址',()=>{
 const empty=buildIssueReport({...meta,rows:[]});assert.match(empty.text,/最近錯誤：無/);assert.equal(empty.text,decodedText(empty.url));
 const rows=Array.from({length:9},(_,i)=>({received:i,error:'ERROR_'+i}));rows.push({received:9,error:'ERROR_8'});
 const five=buildIssueReport({...meta,rows});assert.equal(new URL(five.url).searchParams.get('errors').split('\n').length,5);assert.match(five.text,/ERROR_8 ×2/);assert.doesNotMatch(five.text,/ERROR_0/);
 // Keep the old cap, and actually force truncation even for the shorter test origin.
 const cap=Math.min(210,five.url.length-1),short=buildIssueReport({...meta,rows},cap);
 assert.ok(short.url.length<=cap&&cap<=210);assert.equal(new URL(short.url).searchParams.get('errors').split('\n').length,4);assert.equal(short.text,decodedText(short.url));assert.ok(short.text.length<five.text.length);
 const long=buildIssueReport({version:'1.2.'+'9'.repeat(10000),windows:'fake/path',rows:[{received:0,error:'OTHER_ERROR'}]});assert.equal(long.text,decodedText(long.url));assert.ok(long.url.length<=2000);
 assert.throws(()=>buildIssueReport({...meta,rows:[{error:'A'.repeat(100000)}]}),/無法準備/);
});
test('Issue19：關閉預設／開啟顯示、取消不開啟、拒絕所有參數及失敗去敏',async()=>{
 assert.equal(REPORT_ISSUE_ENABLED,false);assert.equal(reportButton(false),'');assert.match(reportButton(true),/回報問題/);
 let calls=0;const options={readReport:()=>({...meta,rows:[]}),openBrowser:()=>{calls++;throw Error('private-path-secret');},writeClipboard:()=>{calls++;}};
 const off=createIssueReporter(options);for(const op of ['report.preview','report.copy','report.open','report.cancel'])await assert.rejects(off.invoke(op),/不允許/);
 const on=createIssueReporter({...options,enabled:true});await assert.rejects(on.invoke('report.open'),/請先預覽/);
 await on.invoke('report.preview');await on.invoke('report.cancel');assert.equal(calls,0);
 for(const op of ['report.preview','report.copy','report.open','report.cancel'])for(const p of [{url:'https://evil.invalid'}, {version:'fake'}, {labels:'admin'},{enabled:true},['--evil'],null,'https://evil.invalid'])await assert.rejects(on.invoke(op,p),/不允許/);
 await on.invoke('report.preview');await assert.rejects(on.invoke('report.open'),e=>e.message==='無法打開瀏覽器，請按［複製內容］傳給作者');assert.equal(calls,1);
});
test('Issue19：Windows 使用受檢查桌面 COM；假執行函式驗證且不開真瀏覽器',async()=>{
 const {url}=buildIssueReport({...meta,rows:[]});let call;
 await openReportBrowser(url,{platform:'win32',systemRoot:'C:\\Windows',run:async(...args)=>{call=args;}});
 assert.equal(call[0],'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');assert.equal(call[2].windowsHide,true);assert.equal(call[2].timeout,15000);
 const script=Buffer.from(call[1].at(-1),'base64').toString('utf16le');assert.equal(script,browserScript(url));assert.match(script,/GetShellWindow/);assert.match(script,/elevated==0/);assert.match(script,/FindWindowSW/);assert.match(script,/Document.Application.ShellExecute/);assert.doesNotMatch(script,/Start-Process|runas|ExecutionPolicy/);
 for(const bad of ['file:///C:/evil.exe','https://evil.invalid','https://github.com/other/repo/issues/new',url+'&labels=admin',url+'&template=evil.yml',url+'#evil',url+'&evil=x'])await assert.rejects(openReportBrowser(bad,{run:()=>assert.fail('不可啟動')}));
 await assert.rejects(openReportBrowser(url,{platform:'linux',run:()=>assert.fail('不可啟動')}));
 await assert.rejects(openReportBrowser(url,{platform:'win32',systemRoot:'relative',run:()=>assert.fail('不可啟動')}));
});
test('Issue19：正式接線使用現有出口與主畫面驗證、範本可複選且標籤不走網址',async()=>{
 const main=await readFile(new URL('../photo-inbox/desktop/main.mjs',import.meta.url),'utf8');
 assert.match(main,/service\.exportErrors\(\).*request\(installedRoot,'transfer.errors'\)/);assert.match(main,/senderFrame!==win.webContents.mainFrame/);assert.match(main,/setWindowOpenHandler\(\(\)=>\(\{action:'deny'\}\)\)/);assert.match(main,/callback\(\{cancel:!ok\}\)/);
 assert.ok(main.indexOf("event.sender!==win?.webContents")<main.indexOf('reporter.invoke(op,p)'));
 const template=await readFile(new URL('../.github/ISSUE_TEMPLATE/feedback.yml',import.meta.url),'utf8');assert.match(template,/id: kind\s+attributes:\s+label: 類型\s+multiple: true/);assert.match(template,/labels: \["回饋"\]/);
 for(const id of ['version','windows','errors'])assert.ok(template.includes('id: '+id));
});

test('未核准回報來源時，正式程式沒有瀏覽器執行器，預覽不傳資料',async()=>{
 const {url}=buildIssueReport({...meta,rows:[{received:1,error:'READ_FAILED'}]});
 assert.equal(new URL(url).origin,'https://feedback.invalid');
 const source=await readFile(new URL('../photo-inbox/desktop/report-browser.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/child_process|\bexecFile\b|\bspawn\b|openExternal/);
 await assert.rejects(openReportBrowser(url),/未啟用/);
 const portal=await readFile(new URL('../photo-inbox/desktop/main.mjs',import.meta.url),'utf8');
 const wiring=portal.slice(portal.indexOf('const reporter='),portal.indexOf('const releaseEnabled='));
 assert.match(wiring,/createIssueReporter\(/);assert.doesNotMatch(wiring,/\benabled\s*:|\brun\s*:|process\.env|process\.argv/);
 const template=await readFile(new URL('../.github/ISSUE_TEMPLATE/feedback.yml',import.meta.url),'utf8');
 for(const id of ['kind','version','stage','what','screenshot','windows','errors','confirm'])assert.match(template,new RegExp('id: '+id+'\\s'));
 assert.match(template,/id: confirm[\s\S]*?金鑰、密碼、姓名、電話、帳號、群組、路徑[\s\S]*?required: true/);
 assert.match(template,/合成畫面/);
});
test('回報不接受換站、身分欄、路徑偽裝或未遮蔽資料，拒絕前後不啟動程序',async()=>{
 const {url}=buildIssueReport({...meta,rows:[]});
 const mutate=(key,value)=>{const u=new URL(url);u.searchParams.set(key,value);return u.href;};
 const variants=[url.replace('feedback.invalid','feedback.invalid.other.invalid'),url.replace('https://','http://'),
  url.replace('feedback.invalid','name@feedback.invalid'),url.replace('feedback.invalid','feedback.invalid:443'),
  url.replace('/test/','/other/../test/'),url.replace('/test/','/other/'),url+'#',url+'&errors=OK',
  mutate('version','private folder'),mutate('windows','user/name'),mutate('errors','READ_FAILED ×1\nprivate/path'),
  mutate('errors','OTHER ×1\n'.repeat(6).trim()),mutate('errors','A'.repeat(2010)),mutate('template','other.yml')];
 let called=0;
 for(const bad of variants)await assert.rejects(openReportBrowser(bad,{platform:'win32',systemRoot:'C:\\Windows',run:()=>{called++;}}),/不允許/);
 assert.equal(called,0);
});
