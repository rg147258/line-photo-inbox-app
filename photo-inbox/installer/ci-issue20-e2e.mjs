// Issue #20 的破壞性安裝測試只允許在一次性的 GitHub Windows runner 執行。
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,readdir,stat,unlink,rename} from 'node:fs/promises';
import {createHash,createHmac} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Reject local, self-hosted, automatic, mismatched or network-enabled runs before any writes.
if(process.platform!=='win32'||process.arch!=='x64'||process.env.GITHUB_ACTIONS!=='true'||
   process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_JOB!=='issue20-current'||
   process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.env.RUNNER_OS!=='Windows'||process.env.RUNNER_ARCH!=='X64'||
   process.env.PHOTO_INBOX_CI!=='1'||process.env.PHOTO_INBOX_DISABLE_TUNNEL!=='1'){
 throw Error('Manual synthetic test requires its dedicated GitHub-hosted Windows job');
}
const version='0.4.5',root=path.resolve('verification/issue20-current'),packages=path.join(root,'packages'),evidence=path.join(root,'evidence');
const install=path.join(process.env.ProgramFiles,'LINEPhotoInbox Issue20 E2E'),data=path.join(process.env.ProgramData,'LINEPhotoInbox'),destination=path.join(process.env.RUNNER_TEMP,'Issue20 新版收件');
const config=path.join(process.env.RUNNER_TEMP,'issue20-current-config.json'),secret='b'.repeat(32),token='fake-token-issue20-current',account='U'+'e'.repeat(32);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),checks=[];
// Never adopt a pre-existing product directory.
for(const folder of [data,install,packages,config])await assert.rejects(stat(folder),error=>error.code==='ENOENT');
await mkdir(packages,{recursive:true});await mkdir(evidence,{recursive:true});
function run(file,args,options={}){const result=spawnSync(file,args,{encoding:'utf8',windowsHide:true,timeout:300000,...options});if(result.error)throw result.error;if(result.status!==0)throw Error(`${path.basename(file)} exited ${result.status}: ${result.stderr||result.stdout}`);return result.stdout;}
function ps(script){return run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script]);}
async function waitFor(fn,label,timeout=90000){let error;const end=Date.now()+timeout;while(Date.now()<end){try{return await fn();}catch(cause){error=cause;await new Promise(resolve=>setTimeout(resolve,500));}}throw Error(`${label}: ${error?.message}`);}
async function containsBytes(file,needle){let tail=Buffer.alloc(0);for await(const chunk of createReadStream(file)){const joined=Buffer.concat([tail,chunk]);if(joined.includes(needle))return true;tail=joined.subarray(Math.max(0,joined.length-needle.length+1));}return false;}
async function findBytes(folder,needle,found=[]){for(const entry of await readdir(folder,{withFileTypes:true})){const full=path.join(folder,entry.name);if(entry.isDirectory())await findBytes(full,needle,found);else if(await containsBytes(full,needle))found.push(full);}return found;}
async function serviceRunning(){assert.equal(ps("(Get-CimInstance Win32_Service -Filter \"Name='LINEPhotoInbox'\").State").trim(),'Running');const health=JSON.parse(await readFile(path.join(data,'health.json'),'utf8'));assert.equal(health.version,version);assert.equal(health.ready,true);assert.equal(health.synthetic,true);assert.equal(health.host,'127.0.0.1');return true;}
async function postEvent(event){const raw=JSON.stringify({destination:account,events:[event]}),response=await fetch('http://127.0.0.1:18947/webhook',{method:'POST',body:raw,redirect:'error',credentials:'omit',headers:{'content-type':'application/json','x-line-signature':createHmac('sha256',secret).update(raw).digest('base64')}});assert.equal(response.status,200);}
async function receipt(id,text){await postEvent({type:'message',webhookEventId:id,timestamp:Date.now(),source:{type:'group',groupId:'issue20-group',userId:'issue20-user'},message:{id:id+'-message',type:'text',text}});await waitFor(async()=>{const rows=(await request(data,'receipts.list',{page:1,pageSize:10})).rows;assert.ok(rows.some(row=>row.id===id&&row.status==='saved'));return true;},id+' 收件');}

let request;
try{
 await writeFile(config,JSON.stringify({installLocation:install,desktopShortcut:true,destination,secret,token,synthetic:true,syntheticAccountId:account,allowNetwork:false,disableSleep:false,quickTunnel:false,port:18947}));
 run(process.execPath,['photo-inbox/installer/build.mjs','--version='+version,'--output='+packages],{timeout:600000});
 const report=JSON.parse(await readFile(path.join(packages,`build-${version}.json`),'utf8'));
 assert.equal(report.version,version);
 assert.equal(report.installer.file,`LINEPhotoInbox-${version}-Setup.exe`);
 for(const entry of [report,report.installer]){
  assert.equal(Object.hasOwn(entry,'layout'),false);
  assert.equal(Object.hasOwn(entry,'driveSource'),false);
 }
 const binary=path.join(packages,report.installer.file);
 assert.equal((await stat(binary)).size,report.installer.bytes);
 assert.ok(report.installer.bytes>0&&report.installer.bytes<=2*1024**3);
 const checksum=createHash('sha256');
 for await(const chunk of createReadStream(binary))checksum.update(chunk);
 assert.equal(checksum.digest('hex'),report.installer.sha256);
 const sleepTimeouts=()=>run('powercfg.exe',['/query','SCHEME_CURRENT','SUB_SLEEP','STANDBYIDLE']).match(/0x[0-9a-fA-F]{8}/g).slice(-2);
 // 只讓 Windows PowerShell 子程序建立自己的模組路徑，避免載入呼叫端的 PowerShell 7 模組。
 const parentSecurity=()=>{
  const env={...process.env};
  for(const key of Object.keys(env))if(key.toUpperCase()==='PSMODULEPATH')delete env[key];
  const script=[
   "$ErrorActionPreference='Stop'",
   'foreach($root in @($env:ProgramFiles,$env:ProgramData)){',
   ' $descriptor=(Get-Acl -LiteralPath $root -ErrorAction Stop).Sddl',
   " if([string]::IsNullOrWhiteSpace($descriptor)){throw 'PARENT_ACL_EMPTY'}",
   ' $descriptor',
   '}'
  ].join('\n');
  const rows=run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env}).trim().split(/\r?\n/);
  assert.ok(rows.length===2&&rows.every(row=>row.trim().length>0&&row.includes('D:')),'PARENT_ACL_INCOMPLETE');
  // 比對兩份完整描述，錯誤報告只顯示摘要，避免留下帳戶識別資訊。
  return digest(JSON.stringify(rows));
 };
 const originalParents=parentSecurity();
 assert.ok(originalParents.length>0);
 const originalTimeouts=sleepTimeouts();
 assert.equal(originalTimeouts.length,2);
 const installer=path.join(packages,`LINEPhotoInbox-${version}-Setup.exe`),wizard=path.join(evidence,'fresh-install');
 // Use this same current build for the wizard document checks. The risk-path
 // scenario requires an existing, protected parent. Never relax an ACL.
 const preview=path.join(evidence,'current-wizard');
 const scratch=await mkdtemp(path.join(process.env.ProgramFiles,'LPI-Synthetic-'));
 await mkdir(path.join(scratch,'OneDrive'));
 const tutorial='LINE拍照收件小幫手_教學.pdf';
 const pdf=await readFile(path.resolve('docs/photo-inbox/tutorial',tutorial));
 assert.equal(report.tutorial.file,tutorial);assert.equal(report.tutorial.sha256,digest(pdf));
 assert.equal(report.tutorial.bytes,pdf.length);
 run(installer,['/CI-WIZARD-EVIDENCE='+preview,'/CONFIG='+config],{env:{...process.env,TEMP:scratch,TMP:scratch}});
 const readPreview=async name=>JSON.parse(await readFile(path.join(preview,name),'utf8'));
 const pages=await readPreview('wizard-state.json'),actions=await readPreview('button-actions.json');
 const titles=['歡迎／適用條件','LINE 準備','LINE 憑證','存檔位置','檔名','拍照模式','浮水印','背景與電源','通道與連線','使用前須知／完成'];
 assert.deepEqual(pages.map(p=>[p.page,p.title]),titles.map((title,i)=>[i+1,title]));
 const captures=actions.filter(row=>row.page===2&&row.actualClick===true&&row.button==='帳號申請與設定教學');
 assert.equal(captures.length,1);assert.equal(captures[0].result,tutorial+'（系統預設 PDF 程式）');
 assert.equal(captures[0].file,'button-line-tutorial-default-pdf.png');
 const image=await readFile(path.join(preview,captures[0].file));
 assert.deepEqual([...image.subarray(0,8)],[137,80,78,71,13,10,26,10]);
 assert.ok(image.length>24&&image.readUInt32BE(16)>0&&image.readUInt32BE(20)>0);
 const credentials=await readPreview('credential-states.json');
 assert.deepEqual(credentials.map(row=>row.case),['blank','whitespace','secret-only','token-only','invalid','invalid-token','filled']);
 for(const row of credentials){
  assert.equal(row.nextEnabled,row.case==='filled');assert.equal(row.advanced,row.case==='filled');
  assert.equal(row.credentialsMasked,true);assert.ok(row.hint.length>0);
  assert.ok((await stat(path.join(preview,row.file))).size>0);
 }
 checks.push('本次一般版精靈逐頁驗證，教學按鈕、PDF 雜湊、擷取檔及七種合成輸入均符合預期');
 run(installer,['/CI-WIZARD-INSTALL='+wizard,'/CONFIG='+config]);await waitFor(serviceRunning,'新版一般模式首次安裝');
 assert.equal(digest(await readFile(path.join(install,'versions',version,tutorial))),digest(pdf));
 assert.deepEqual(sleepTimeouts(),originalTimeouts,'未勾選應保留插電與電池設定');
 assert.equal(parentSecurity(),originalParents,'首次安裝不更動共用目錄權限');
 await assert.rejects(stat(path.join(data,'.wizard-input.json')),error=>error.code==='ENOENT');
 ({request}=await import('./client.mjs'));await postEvent({type:'join',webhookEventId:'issue20-join',timestamp:Date.now(),source:{type:'group',groupId:'issue20-group'}});await waitFor(async()=>{assert.ok((await request(data,'state')).groups.some(group=>group.id==='issue20-group'));return true;},'合成群組建立');await request(data,'group.save',{id:'issue20-group',name:'Issue20 合成群組',enabled:true});await receipt('issue20-fresh','新版一般模式首次安裝收件');
 const configHash=digest(await readFile(path.join(data,'config.json'))),credentialHash=digest(await readFile(path.join(data,'credentials.bin'))),settings=await request(data,'state');
 checks.push('乾淨 runner 以一般模式完成新版首次精靈，服務正常並收到合成訊息');

 run(path.join(install,'Uninstall.exe'),['/S']);const preservedBefore=await readdir(destination,{recursive:true});
 const retainedEvidence=path.join(evidence,'reinstall-retained');run(installer,['/CI-REINSTALL-EVIDENCE='+retainedEvidence]);await waitFor(serviceRunning,'保留金鑰重新安裝');
 const retained=JSON.parse(await readFile(path.join(retainedEvidence,'reinstall-wizard.json'),'utf8'));assert.equal(parentSecurity(),originalParents,'保留設定重裝不改共用目錄權限');assert.deepEqual(sleepTimeouts(),originalTimeouts,'保留設定重裝不改電源');assert.equal(retained.credentialRequired,false);assert.equal(retained.credentialInputCount,0);assert.equal(digest(await readFile(path.join(data,'config.json'))),configHash);assert.equal(digest(await readFile(path.join(data,'credentials.bin'))),credentialHash);assert.deepEqual((await request(data,'state')).groups,settings.groups);assert.deepEqual(await readdir(destination,{recursive:true}),preservedBefore);await receipt('issue20-retained','移除後保留金鑰重新安裝收件');
 checks.push('新版移除後一般模式重新安裝沿用設定、收件、使用者／群組與 DPAPI 憑證，不顯示金鑰欄位');

 run(path.join(install,'Uninstall.exe'),['/S']);await unlink(path.join(data,'credentials.bin'));
 const missingEvidence=path.join(evidence,'reinstall-missing-key'),credentialEnv={...process.env,PHOTO_INBOX_CI_SECRET:secret,PHOTO_INBOX_CI_TOKEN:token};run(installer,['/CI-REINSTALL-EVIDENCE='+missingEvidence],{env:credentialEnv});await waitFor(serviceRunning,'補貼金鑰重新安裝');
 const missing=JSON.parse(await readFile(path.join(missingEvidence,'reinstall-wizard.json'),'utf8'));assert.equal(missing.credentialRequired,true);assert.equal(missing.credentialInputCount,2);assert.equal(missing.prompt,'金鑰不見了，請重新貼上');assert.equal(digest(await readFile(path.join(data,'config.json'))),configHash);await receipt('issue20-rekeyed','刪金鑰後補貼重新安裝收件');
 checks.push('金鑰不存在時只顯示兩個遮罩輸入欄與「金鑰不見了，請重新貼上」，補貼後服務正常');

 run(path.join(install,'Uninstall.exe'),['/S']);const movedInstall=install+'-手動移走';await rename(install,movedInstall);const missingFolderEvidence=path.join(evidence,'reinstall-missing-folder');run(installer,['/CI-REINSTALL-EVIDENCE='+missingFolderEvidence]);await waitFor(serviceRunning,'安裝資料夾消失後重新安裝');const missingFolder=JSON.parse(await readFile(path.join(missingFolderEvidence,'reinstall-wizard.json'),'utf8'));assert.equal(missingFolder.credentialRequired,false);checks.push('install-location.json 保留但安裝資料夾不存在時，仍進入重新安裝畫面並成功啟動服務');

 const needle=Buffer.from(secret),matches=[...await findBytes(install,needle),...await findBytes(data,needle),...await findBytes(evidence,needle)];assert.deepEqual(matches,[]);await writeFile(path.join(root,'credential-leak-scan.json'),JSON.stringify({searched:['完整安裝目錄','完整 ProgramData（含 log）','合成精靈紀錄'],matches:0},null,2)+'\n');checks.push('完整安裝目錄與 ProgramData／log 找不到合成金鑰明文');
 await writeFile(path.join(root,'result.json'),JSON.stringify({passed:true,version,checks,screenshots:{reinstall:path.join(retainedEvidence,'reinstall-confirm.png'),missingKey:path.join(missingEvidence,'reinstall-missing-key.png')}},null,2)+'\n');
}catch(error){await writeFile(path.join(root,'result.json'),JSON.stringify({passed:false,checks,error:error.stack},null,2)+'\n');throw error;}
