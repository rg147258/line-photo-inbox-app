// Issue #27 會安裝及移除程式，只允許在一次性的 GitHub Windows runner 執行。
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {createHash,createHmac} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// Reject local, self-hosted, automatic, mismatched or network-enabled runs before any writes.
if(process.platform!=='win32'||process.arch!=='x64'||process.env.GITHUB_ACTIONS!=='true'||
   process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_JOB!=='issue27-current'||
   process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.env.RUNNER_OS!=='Windows'||process.env.RUNNER_ARCH!=='X64'||
   process.env.PHOTO_INBOX_CI!=='1'||process.env.PHOTO_INBOX_DISABLE_TUNNEL!=='1'){
 throw Error('Manual synthetic test requires its dedicated GitHub-hosted Windows job');
}
const version='0.4.6',root=path.resolve('verification/issue27-current'),packages=path.join(root,'packages'),evidence=path.join(root,'evidence');
const install=path.join(process.env.ProgramFiles,'LINEPhotoInbox Issue27 E2E'),data=path.join(process.env.ProgramData,'LINEPhotoInbox'),destination=path.join(process.env.RUNNER_TEMP,'Issue27 合成收件');
const config=path.join(process.env.RUNNER_TEMP,'issue27-current-config.json'),secret='c'.repeat(32),token='fake-token-issue27-current',account='U'+'d'.repeat(32),port=18947;
const checks=[];
// Never adopt a pre-existing product directory.
for(const folder of [data,install,packages,config])await assert.rejects(stat(folder),error=>error.code==='ENOENT');
await mkdir(packages,{recursive:true});await mkdir(evidence,{recursive:true});await mkdir(destination,{recursive:true});
function execute(file,args,options={}){return spawnSync(file,args,{encoding:'utf8',windowsHide:true,timeout:300000,...options});}
function run(file,args,options={}){const result=execute(file,args,options);if(result.error)throw result.error;if(result.status!==0)throw Error(`${path.basename(file)} exited ${result.status}: ${result.stderr||result.stdout}`);return result.stdout;}
function ps(script){return run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script]);}
async function waitFor(fn,label,timeout=90000){let error;const end=Date.now()+timeout;while(Date.now()<end){try{return await fn();}catch(cause){error=cause;await new Promise(resolve=>setTimeout(resolve,500));}}throw Error(`${label}: ${error?.message}`);}
async function containsBytes(file,needle){let tail=Buffer.alloc(0);for await(const chunk of createReadStream(file)){const joined=Buffer.concat([tail,chunk]);if(joined.includes(needle))return true;tail=joined.subarray(Math.max(0,joined.length-needle.length+1));}return false;}
async function findBytes(folder,needle,found=[]){try{for(const entry of await readdir(folder,{withFileTypes:true})){const full=path.join(folder,entry.name);if(entry.isDirectory())await findBytes(full,needle,found);else if(await containsBytes(full,needle))found.push(full);}}catch(error){if(error.code!=='ENOENT')throw error;}return found;}
async function tree(folder,base=folder,rows=[]){for(const entry of await readdir(folder,{withFileTypes:true})){const full=path.join(folder,entry.name),relative=path.relative(base,full);if(entry.isDirectory()){rows.push({path:relative,type:'directory'});await tree(full,base,rows);}else{const bytes=await readFile(full);rows.push({path:relative,type:'file',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}}return rows;}
async function exists(file){try{await stat(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function serviceRunning(){assert.equal(ps("(Get-CimInstance Win32_Service -Filter \"Name='LINEPhotoInbox'\").State").trim(),'Running');const health=JSON.parse(await readFile(path.join(data,'health.json'),'utf8'));assert.equal(health.version,version);assert.equal(health.ready,true);assert.equal(health.synthetic,true);assert.equal(health.host,'127.0.0.1');return true;}
async function postEvent(event){const raw=JSON.stringify({destination:account,events:[event]}),response=await fetch(`http://127.0.0.1:${port}/webhook`,{method:'POST',body:raw,redirect:'error',credentials:'omit',headers:{'content-type':'application/json','x-line-signature':createHmac('sha256',secret).update(raw).digest('base64')}});assert.equal(response.status,200);}

let request;
try{
 await writeFile(config,JSON.stringify({installLocation:install,desktopShortcut:true,destination,secret,token,synthetic:true,syntheticAccountId:account,allowNetwork:false,disableSleep:false,quickTunnel:false,port}));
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
 const installer=path.join(packages,`LINEPhotoInbox-${version}-Setup.exe`),initialEvidence=path.join(evidence,'initial-install');
 run(installer,['/CI-WIZARD-INSTALL='+initialEvidence,'/CONFIG='+config]);await waitFor(serviceRunning,'首次安裝');
 ({request}=await import('./client.mjs'));await postEvent({type:'join',webhookEventId:'issue27-join',timestamp:Date.now(),source:{type:'group',groupId:'issue27-group'}});await waitFor(async()=>{assert.ok((await request(data,'state')).groups.some(group=>group.id==='issue27-group'));return true;},'建立合成群組');await request(data,'group.save',{id:'issue27-group',name:'Issue27 合成群組',enabled:true});
 await postEvent({type:'message',webhookEventId:'issue27-text',timestamp:Date.now(),source:{type:'group',groupId:'issue27-group',userId:'issue27-user'},message:{id:'issue27-message',type:'text',text:'Issue27 合成收件'}});await waitFor(async()=>{assert.ok((await request(data,'receipts.list',{page:1,pageSize:10})).rows.some(row=>row.id==='issue27-text'&&row.status==='saved'));return true;},'合成收件');
 const syntheticPhoto=path.join(destination,'合成收件照片.jpg');await writeFile(syntheticPhoto,Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0xff,0xd9]));
 const destinationBefore=await tree(destination);

 const keepEvidence=path.join(evidence,'uninstall-keep');run(path.join(install,'Uninstall.exe'),['/CI-UNINSTALL-EVIDENCE='+keepEvidence]);
 const keep=JSON.parse(await readFile(path.join(keepEvidence,'uninstall-wizard.json'),'utf8'));assert.equal(keep.defaultChecked,false);assert.equal(keep.cleanInternalData,false);assert.equal(await exists(path.join(data,'config.json')),true);assert.equal(await exists(path.join(data,'credentials.bin')),true);assert.equal(await exists(path.join(data,'install-location.json')),true);
 const reinstallEvidence=path.join(evidence,'reinstall-retained');run(installer,['/CI-REINSTALL-EVIDENCE='+reinstallEvidence]);await waitFor(serviceRunning,'不勾清除後重新安裝');const reinstall=JSON.parse(await readFile(path.join(reinstallEvidence,'reinstall-wizard.json'),'utf8'));assert.equal(reinstall.mode,'reinstall');assert.equal(reinstall.credentialRequired,false);assert.deepEqual(await tree(destination),destinationBefore);checks.push('一般模式移除預設不勾清除，資料保留且重裝仍走 #20 的重新安裝流程');

 const safeConfig=await readFile(path.join(data,'config.json')),dangerous=JSON.parse(safeConfig.toString('utf8'));dangerous.destination=path.join(data,'data','危險收件');await writeFile(path.join(data,'config.json'),JSON.stringify(dangerous));
 const dangerousDataBefore=await tree(data),dangerousInstallBefore=await tree(install),dangerEvidence=path.join(evidence,'uninstall-dangerous');const dangerResult=execute(path.join(install,'Uninstall.exe'),['/CI-UNINSTALL-EVIDENCE='+dangerEvidence,'/CI-UNINSTALL-CLEAR']);assert.equal(dangerResult.status,1,dangerResult.stderr||dangerResult.stdout);assert.deepEqual(await tree(data),dangerousDataBefore);assert.deepEqual(await tree(install),dangerousInstallBefore);await serviceRunning();assert.equal(ps("Test-Path 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LINEPhotoInbox'").trim(),'True');checks.push('收件目錄落在內部資料目錄時，清除安全檢查停止，檔案、服務、登錄與程式均未刪除');
 await writeFile(path.join(data,'config.json'),safeConfig);

 const clearEvidence=path.join(evidence,'uninstall-clear');run(path.join(install,'Uninstall.exe'),['/CI-UNINSTALL-EVIDENCE='+clearEvidence,'/CI-UNINSTALL-CLEAR']);const clear=JSON.parse(await readFile(path.join(clearEvidence,'uninstall-wizard.json'),'utf8'));assert.equal(clear.cleanInternalData,true);assert.equal(await exists(path.join(data,'install-location.json')),false);if(await exists(data))assert.deepEqual(await readdir(data),[]);assert.deepEqual(await tree(destination),destinationBefore);assert.equal(await exists(syntheticPhoto),true);checks.push('勾選清除並再次確認後，內部資料與 install-location.json 清除，合成收件照片仍在原資料夾');

 const freshEvidence=path.join(evidence,'fresh-after-clean');run(installer,['/CI-WIZARD-INSTALL='+freshEvidence,'/CONFIG='+config]);await waitFor(serviceRunning,'清除後首次安裝');const wizardState=JSON.parse(await readFile(path.join(freshEvidence,'wizard-state.json'),'utf8'));assert.equal(wizardState[0].title,'歡迎／適用條件');assert.ok(wizardState.some(page=>page.title==='LINE 憑證'));const receipts=await request(data,'receipts.list',{page:1,pageSize:10});assert.equal(receipts.total,0);assert.deepEqual(await tree(destination),destinationBefore);checks.push('清除後重裝從首次安裝精靈開始並要求 LINE 憑證；新索引不列出舊收件，舊照片仍存在');

 const needle=Buffer.from(secret),matches=[...await findBytes(install,needle),...await findBytes(data,needle),...await findBytes(evidence,needle)];assert.deepEqual(matches,[]);await writeFile(path.join(root,'credential-leak-scan.json'),JSON.stringify({searched:['完整安裝目錄','完整 ProgramData（含 log）','Issue #27 E2E 證據'],matches:0},null,2)+'\n');checks.push('安裝目錄、ProgramData／log 與 E2E 證據找不到合成金鑰明文');
 const comparison=[
  {scenario:'移除並清除內部資料',clearSelected:clear.cleanInternalData,keptFiles:destinationBefore.length,freshReceiptCount:receipts.total},
  {scenario:'移除但不清除',defaultChecked:keep.defaultChecked,mode:reinstall.mode,credentialRequired:reinstall.credentialRequired},
  {scenario:'危險重疊設定',refused:dangerResult.status===1}
 ];
 await writeFile(path.join(root,'comparison.json'),JSON.stringify({current:version,rows:comparison},null,2)+'\n');
 await writeFile(path.join(root,'result.json'),JSON.stringify({passed:true,version,checks,comparison,screenshots:{option:path.join(clearEvidence,'uninstall-clean-option.png'),confirmation:path.join(clearEvidence,'uninstall-clean-confirm.png'),freshWizard:path.join(freshEvidence,'wizard-03-drawtobitmap.png')}},null,2)+'\n');
}catch(error){await writeFile(path.join(root,'result.json'),JSON.stringify({passed:false,checks,error:error.stack},null,2)+'\n');throw error;}
