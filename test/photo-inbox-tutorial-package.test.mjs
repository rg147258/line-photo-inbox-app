import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';

const tutorialName='LINE拍照收件小幫手_教學.pdf';
const tutorial=path.resolve('docs/photo-inbox/tutorial',tutorialName);

test('精靈第 2 頁、後台與安裝 payload 使用同一份正式 PDF',async()=>{
 const [native,build,desktop,pdf]=await Promise.all([
  readFile('photo-inbox/installer/native.cs','utf8'),
  readFile('photo-inbox/installer/build.mjs','utf8'),
  readFile('photo-inbox/desktop/main.mjs','utf8'),
  readFile(tutorial)
 ]);
 assert.equal(path.basename(tutorial),tutorialName);
 assert.ok((await stat(tutorial)).isFile());
 assert.ok(pdf.subarray(0,5).equals(Buffer.from('%PDF-')),'正式教學檔必須是 PDF');
 assert.match(native,new RegExp(`filename=tutorial\\?"${tutorialName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}"`));
 assert.match(native,/resource=tutorial\?"line-tutorial\.pdf"/);
 assert.match(native,/ProcessStartInfo\(file\)\{UseShellExecute=true\}/,'精靈必須交給系統預設 PDF 程式');
 assert.match(build,new RegExp(`const tutorialName='${tutorialName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}'`));
 assert.match(build,/await cp\(tutorialPdf,path\.join\(payload,tutorialName\)\)/,'PDF 必須寫入安裝 payload');
 assert.match(desktop,new RegExp(`tutorial:'${tutorialName.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}'`));
 assert.match(desktop,/await shell\.openPath\(pdf\)/,'後台必須交給系統預設 PDF 程式');
 assert.match(desktop,/buttonsMode\?viewPdfEvidence\(pdf\):true/,'合成驗證必須擷取同一 PDF 的可見內容證據');
 assert.doesNotMatch(native,/LINE官方帳號申請與設定教學_準備中/);
});

test('建置保留既有 2 GiB 安裝檔上限，E2E 以新版精靈擷取 PDF 按鈕證據',async()=>{
 const [build,e2e]=await Promise.all([readFile('photo-inbox/installer/build.mjs','utf8'),readFile('photo-inbox/installer/ci-issue20-e2e.mjs','utf8')]);
 assert.match(build,/const maxInstallerBytes=2\*1024\*\*3/);
 assert.match(build,/if\(installerBytes>maxInstallerBytes\)throw Error\(`INSTALLER_SIZE_LIMIT_EXCEEDED_/);
 assert.match(e2e,/run\(process\.execPath,\['photo-inbox\/installer\/build\.mjs','--version='\+version/);
 assert.match(e2e,/const installer=path\.join\(packages,`LINEPhotoInbox-\$\{version\}-Setup\.exe`\)/);
 assert.match(e2e,/run\(installer,\['\/CI-WIZARD-EVIDENCE='\+preview/,'必須是本次建置的精靈');
 assert.match(e2e,/run\(installer,\['\/CI-WIZARD-INSTALL='\+wizard/,'首次安裝和逐頁擷取使用同一份一般版');
 assert.match(e2e,/row\.page===2&&row\.actualClick===true&&row\.button==='帳號申請與設定教學'/);
 assert.match(e2e,/assert\.equal\(captures\[0\]\.file,'button-line-tutorial-default-pdf\.png'\)/);
 assert.match(e2e,/report\.tutorial\.sha256,digest\(pdf\)/);
 assert.match(e2e,/path\.join\(install,'versions',version,tutorial\)\)\),digest\(pdf\)/);
 assert.doesNotMatch(e2e,/--native-source|--d-drive/);
});
