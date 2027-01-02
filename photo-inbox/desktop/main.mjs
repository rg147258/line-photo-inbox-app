import {app,BrowserWindow,ipcMain,dialog,shell,Menu,Tray,nativeImage,safeStorage,protocol,clipboard} from 'electron';
import {createAppearanceStore} from './appearance-store.mjs';
import {allowsDesktopRequest} from './desktop-request.mjs';
import path from 'node:path';
import {readFileSync,existsSync,renameSync} from 'node:fs';
import {createLoginSession,loginStartup} from './login-host.mjs';
import {safeChild} from './channel-guard.mjs';
import os from 'node:os';
import {PRODUCT_VERSION} from '../version.mjs';
import {execFileSync} from 'node:child_process';
import {activeContext,profilePath,storageGuard,bindProfile} from '../installer/independent.mjs';
import {createIssueReporter} from './report-issue.mjs';
import {openReportBrowser} from './report-browser.mjs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPhotoService} from '../service.mjs';
import {DESTINATION_RECHECK_MS} from '../destination.mjs';
import {createController} from './controller.mjs';
import {request,verifyPinnedUpdate,launchPinnedUpdate,restartInstalledService,UpdateVerificationError,RELEASE_PUBLIC_KEY} from '../installer/client.mjs';
import {createReleaseChecker} from '../installer/release-check.mjs';
import {cleanReleaseDownload,cleanInterruptedLogin,createReleaseDownload} from '../installer/release-download.mjs';
import {createLoginReleaseInstall} from '../installer/login-release-install.mjs';
import {createReleaseUpdates} from './release-updates.mjs';
import {createAutoStart,AUTO_START_ARGUMENT,shouldShowForLaunch} from './auto-start.mjs';
import {createDesktopStopChannel} from './shutdown-channel.mjs';
import {connectLoginUpdate,loginUpdateLaunch} from './login-update-ready.mjs';

const here=path.dirname(fileURLToPath(import.meta.url)),page=new URL('./index.html',import.meta.url).href;
const iconPath=path.resolve(here,'../assets/app.ico');
const brandImagePath=path.resolve(here,'../assets/app.png');
protocol.registerSchemesAsPrivileged([{scheme:'photo-inbox-preview',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const loginRoot=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).photoInboxLogin===true?path.resolve(process.execPath,'../..'):null;
app.setName(loginRoot?'LINEPhotoInbox-Login':'LINEPhotoInbox');
if(process.platform==='win32')app.setAppUserModelId(loginRoot?'LINEPhotoInbox.Login':'LINEPhotoInbox');
const testMode=process.argv.includes('--synthetic-verification');
const buttonsMode=testMode&&process.argv.includes('--verification-buttons');
const pagingMode=testMode&&process.argv.includes('--verification-paging');
const testRoot=process.argv.find(a=>a.startsWith('--verification-root='))?.slice('--verification-root='.length);
const installedRoot=process.argv.find(a=>a.startsWith('--installed-root='))?.slice('--installed-root='.length);
const backendEvidence=process.argv.find(a=>a.startsWith('--ci-open-backend-evidence='))?.slice('--ci-open-backend-evidence='.length);
const autoStartLaunch=!shouldShowForLaunch(process.argv);
if(installedRoot&&(!path.isAbsolute(installedRoot)||testMode))throw Error('安裝管理環境不正確');
if(testMode&&!testRoot)throw Error('合成驗證需隔離目錄');
const independent=activeContext({root:installedRoot,version:PRODUCT_VERSION,desktop:true});
if(loginRoot){
 if(process.platform!=='win32'||installedRoot||testMode||independent||backendEvidence||!app.isPackaged)throw Error('LOGIN_INVALID');
 for(const dir of ['Profile','Photos','Data','Runtime'])safeChild(loginRoot,path.join(loginRoot,dir));
 bindProfile(app,path.join(loginRoot,'Profile'));
}else if(independent){
 // These locations have to be set synchronously before 'ready' and before
 // taking the per-profile single-instance lock, even on a cold boot.
 const profile=profilePath(execFileSync(independent.host,['--independent-profile'],{
  windowsHide:true,encoding:'utf8',maxBuffer:1024,timeout:15000,stdio:['ignore','pipe','ignore']
 }),independent.profiles);
 const verifyProfile=storageGuard(independent,profile);
 verifyProfile();
 bindProfile(app,profile);
 setInterval(()=>{try{verifyProfile();}catch{app.exit(72);}},1000).unref();
}else if(testMode)app.setPath('userData',path.resolve(testRoot,'electron'));
else app.setPath('userData',path.join(app.getPath('appData'),'LINEPhotoInbox'));
let loginLaunch={allowed:true};
if(loginRoot)try{
 loginLaunch=loginUpdateLaunch(loginRoot,process.argv);
 if(!loginLaunch.allowed)dialog.showErrorBox('登入版更新','上次更新還沒完成，目前沒有收件。請用開始功能表的登入版捷徑復原，或重新開啟更新包內的 Choose.exe。');
}
catch{
 loginLaunch={allowed:false};
 dialog.showErrorBox('登入版更新','更新進度紀錄無法讀取。請重新開啟 Choose.exe 檢查，並保留安裝資料夾。');
}
if(!loginLaunch.allowed||!app.requestSingleInstanceLock()){app.quit();}else{
 void app.whenReady().then(async()=>{
 const confirmLoginUpdate=loginLaunch.id?await connectLoginUpdate(loginRoot,loginLaunch.id,()=>app.exit(1)):null;
 let rendererReady,loginReleaseReady=false;
 const loginUiReady=confirmLoginUpdate?new Promise(resolve=>{rendererReady=resolve;}):null;
 if(backendEvidence){
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.PHOTO_INBOX_CI!=='1'||!installedRoot||!path.isAbsolute(backendEvidence))throw Error('CI 後台截圖環境不正確');
  const ciConfig=JSON.parse(await readFile(path.join(installedRoot,'config.json'),'utf8'));if(ciConfig.synthetic!==true)throw Error('CI 後台截圖只允許合成安裝');
 }
 const folder=loginRoot?path.join(loginRoot,'Data','inbox'):testMode?path.resolve(testRoot,'app'):path.join(app.getPath('userData'),'photo-inbox');
 const destination=loginRoot?path.join(loginRoot,'Photos'):testMode?(process.argv.find(a=>a.startsWith('--verification-destination='))?.slice('--verification-destination='.length)??path.resolve(testRoot,'receipts')):path.join(app.getPath('documents'),'LINE收件');
 await mkdir(folder,{recursive:true});
 const verification=(buttonsMode||pagingMode)?await import('./verify-fixture.mjs'):null;
 const mockLine=verification?await verification.verificationLine(folder):null;
 const autoStart=loginRoot?loginStartup(app,process.execPath):createAutoStart({serviceHostPath:installedRoot?independent?.host??path.resolve(process.execPath,'..','..','..','..','ServiceHost.exe'):null});
 let pagingClock=Date.parse('2026-11-29T00:00:00Z');
 const session=loginRoot?createLoginSession({root:loginRoot,folder,destination,storage:safeStorage,
  confirm:async message=>(await dialog.showMessageBox(win,{type:'warning',message,buttons:['取消','確認繼續'],defaultId:0,cancelId:0})).response===1}):null;
 const service=installedRoot?null:session?.service??createPhotoService({appData:folder,destination,allowInvalidDestination:true,allowNetwork:false,...(pagingMode?{now:()=>pagingClock+=1000}:{}),...(mockLine?{accessToken:'synthetic-buttons-token',fetcher:mockLine.fetcher,publicBaseUrl:'https://synthetic.invalid'}:{})});
 const recoveryTimer=service&&!session?setInterval(()=>{void service.core.drain().catch(()=>{/* Durable queue retries on next check. */});},DESTINATION_RECHECK_MS):null;recoveryTimer?.unref();
 const desktopStopChannel=installedRoot?createDesktopStopChannel(()=>app.quit()):null;
 // Only an explicitly configured login installation starts a local receiver.
 if(testMode&&!service.status().receiving.paused){if(pagingMode)await verification.seedPaging(service);else{const {seed}=await import('./seed.mjs');await seed(service);if(verification){await verification.seedButtonImage(service);await verification.seedLargePreviewFiles(service);}}}
 const pick=async(options)=>{const r=await dialog.showOpenDialog(win,options);return r.canceled?null:r.filePaths[0];};
 const credentialFile=path.join(folder,'credentials.bin');
 const credentials=session?.credentials??{
  async status(){try{await readFile(credentialFile);return {stored:true,connected:false};}catch{return {stored:false,connected:false};}},
  async save(p){if(!safeStorage.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')throw Error('Windows 安全儲存不可用');if(typeof p.secret!=='string'||!p.secret||p.secret.length>4096||typeof p.token!=='string'||!p.token||p.token.length>8192)throw Error('請填入兩組憑證');await writeFile(credentialFile,safeStorage.encryptString(JSON.stringify({secret:p.secret,token:p.token})));return {stored:true,connected:false};}
 };
 const openFile=async file=>{let info;try{info=await stat(file);}catch{throw Error('找不到要開啟的檔案，檔案可能已移除或收件磁碟未接上');}if(['.txt','.png','.jpg','.jpeg','.gif','.webp'].includes(path.extname(file).toLowerCase())&&info.size<=20*1024*1024){try{return await viewLocalFile(file);}catch{throw Error('無法開啟檔案預覽，檔案可能已移除或損毀');}}const error=await shell.openPath(file);if(error)throw Error('無法開啟本機檔案：'+error);return true;};
 const dialogs={folder:()=>pick({title:'選擇收件資料夾',properties:['openDirectory']}),json:()=>pick({title:'選擇樣板 JSON',filters:[{name:'樣板',extensions:['json']}],properties:['openFile']}),png:()=>pick({title:'選擇 PNG LOGO',filters:[{name:'PNG',extensions:['png']}],properties:['openFile']}),save:async name=>{const r=await dialog.showSaveDialog(win,{title:'另存 '+name,defaultPath:name});return r.canceled?null:r.filePath;}};
 const revealFile=async file=>{let info;try{info=await stat(file);}catch{throw Error('找不到要開啟的檔案，檔案可能已移除或收件磁碟未接上');}if(!info.isFile())throw Error('找不到要開啟的檔案，檔案可能已移除或收件磁碟未接上');shell.showItemInFolder(file);return true;};
 let importSource=null;
 const controller=service?createController({service,folder,credentials,...(session?{assertReceipt:session.assertReceipt,protectedRoots:session.protectedRoots}:{}),openFile,revealFile,dialogs,version:PRODUCT_VERSION}):{invoke:async(op,p={})=>{
  if(op.startsWith('transfer.'))throw Error('不允許的管理操作');
  if(op==='folder.choose')return dialogs.folder();
  if(op==='logo.choose'){const file=await dialogs.png();if(!file)return null;if((await stat(file)).size>8000000)throw Error('LOGO 不得超過 8 MB');const bytes=await readFile(file);if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('LOGO 必須是 PNG');return bytes.toString('base64');}
  if(op==='template.import'){const file=await dialogs.json();if(!file)return null;if((await stat(file)).size>15000000)throw Error('樣板檔案過大');return request(installedRoot,'transfer.template.import',{data:JSON.parse(await readFile(file,'utf8'))});}
  if(op==='template.export'||op==='errors.export'){const content=await request(installedRoot,op==='template.export'?'transfer.template.export':'transfer.errors',p),file=await dialogs.save(op==='template.export'?'樣板.json':'錯誤紀錄.json');if(file)await writeFile(file,typeof content==='string'?content:JSON.stringify(content,null,2),'utf8');return !!file;}
  if(op==='file.open')return openFile(await request(installedRoot,op,p));
  if(op==='file.location')return revealFile(await request(installedRoot,op,p));
  if(op==='autoStart.set')return autoStart.set(p.enabled);
  if(op==='state'){const state=await request(installedRoot,op,p);const guiVersion=path.basename(path.resolve(process.execPath,'..','..'));if(state.version!==guiVersion)throw Error('背景服務與後台版本不同，請重新開啟後台');let result=null;try{const record=JSON.parse(await readFile(path.join(installedRoot,'update-result.json'),'utf8'));if(['success','rolled_back'].includes(record.status))result={status:record.status,version:String(record.version),fromVersion:record.fromVersion==null?null:String(record.fromVersion),toVersion:record.toVersion==null?String(record.version):String(record.toVersion)};}catch{}return {...state,autoStart:await autoStart.status(),update:{installed:true,source:independent?'D 槽獨立模式只接受相符的專用安裝包':'管理者事先核定並限制權限的本機更新包',result}};}
  return request(installedRoot,op,p);
 }};
 const reporter=createIssueReporter({readReport:async()=>({version:installedRoot?(await controller.invoke('state')).version:PRODUCT_VERSION,windows:os.release(),rows:service?service.exportErrors():await request(installedRoot,'transfer.errors')}),openBrowser:openReportBrowser,writeClipboard:text=>clipboard.writeText(text)});
 let win,tray,quitting=false,updateRunning=false,restartRunning=false,updateStopping=false,updateDrained=false,managementInFlight=0;
 const releaseEnabled=Boolean(session&&RELEASE_PUBLIC_KEY&&!independent);
 const loginUpdate=releaseEnabled?createLoginReleaseInstall({
  root:loginRoot,currentVersion:PRODUCT_VERSION,publicKey:RELEASE_PUBLIC_KEY,
  async prepareStop(){
   if(quitting||managementInFlight)throw Error('settings');
   const pause=session.pauseForUpdate();
   updateStopping=true;
   const imports=controller.shutdown();
   const resume=()=>{
    updateStopping=false;updateDrained=false;pause.resume();
    void imports.then(()=>controller.resumeImports(),()=>{});
   };
   let timer;
   try{
    await Promise.race([Promise.all([pause.settled,imports]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('drain')),25000);})]);
    updateDrained=true;
    return {resume};
   }catch{resume();throw Error('drain');}
   finally{clearTimeout(timer);}
  },
  quit(){setImmediate(()=>app.quit());},
  onShutdownTimeout(message){
   quitting=false;
   show();
   releaseUpdates.handoffFailed(message);
  },
 }):null;
 const download=releaseEnabled?createReleaseDownload({
  root:loginRoot,currentVersion:PRODUCT_VERSION,publicKey:RELEASE_PUBLIC_KEY,kind:'login',request:globalThis.fetch,
  ...loginUpdate,
 }):null;
 // 舊版後台中途關閉留下的暫存，先清理再允許新的下載。
 const releaseCleanup=installedRoot&&!independent?cleanReleaseDownload(installedRoot).catch(()=>{}):
  releaseEnabled&&!confirmLoginUpdate?cleanInterruptedLogin(loginRoot).catch(()=>{}):Promise.resolve();
 const releaseUpdates=releaseEnabled?createReleaseUpdates({
  checker:createReleaseChecker({root:loginRoot,currentVersion:PRODUCT_VERSION,login:true}),
  download,
  publish:value=>{
   const renderer=win?.webContents;
   if(renderer&&!renderer.isDestroyed())try{renderer.send('photo-inbox:release',value);}catch{/* 後台正在關閉。 */}
  },
  onInstallError:()=>`無法交接更新，目前版本 ${PRODUCT_VERSION}。請在首頁確認收件狀態。`,
 }):null;
 const documentWindows=new Set();
 const escapeDocument=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 // 預覽視窗沿用後台目前的配色；只接受色碼，讀不到就用明亮版。
 async function previewColors(){
  const fallback={ink:'#173958',paper:'#f3f8fd',scheme:'light'};
  try{
   const now=await win.webContents.executeJavaScript('(()=>{const s=getComputedStyle(document.documentElement);return {ink:s.getPropertyValue("--ink").trim(),paper:s.getPropertyValue("--paper").trim(),scheme:s.colorScheme}})()');
   const valid=value=>/^#[0-9a-f]{6}$/i.test(value);
   return valid(now.ink)&&valid(now.paper)?{ink:now.ink,paper:now.paper,scheme:now.scheme==='dark'?'dark':'light'}:fallback;
  }catch{return fallback;}
 }
 async function viewLocalFile(file){
  const colors=await previewColors();
  const filename=path.basename(file),bytes=await readFile(file),ext=path.extname(file).toLowerCase(),token=randomUUID();
  const imageTypes={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp'};
  const origin='photo-inbox-preview://local',documentUrl=`${origin}/${token}/document`,contentUrl=`${origin}/${token}/content`;
  const content=imageTypes[ext]?'<img alt="本機收件圖片" src="'+contentUrl+'">':'<pre>'+escapeDocument(bytes.toString('utf8'))+'</pre>';
  const html='<!doctype html><html lang="zh-Hant"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\'; style-src \'unsafe-inline\'"><title>'+escapeDocument(filename)+'</title><style>html{color-scheme:'+colors.scheme+'}body{font:18px/1.8 "Microsoft JhengHei",sans-serif;color:'+colors.ink+';background:'+colors.paper+';margin:32px;overflow-wrap:anywhere}h1{font-size:24px}img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit}</style></head><body><h1>'+escapeDocument(filename)+'</h1>'+content+'</body></html>';
  const doc=new BrowserWindow({width:900,height:780,parent:win,icon:iconPath,title:filename,backgroundColor:colors.paper,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,partition:'photo-doc-'+token}}),previewSession=doc.webContents.session;
  if(process.platform==='win32')doc.setAppDetails({appId:'LINEPhotoInbox',appIconPath:iconPath,appIconIndex:0});
  // This isolated session serves only this authorized file and is discarded with the window.
  await previewSession.protocol.handle('photo-inbox-preview',request=>{
   if(request.url===documentUrl)return new Response(html,{headers:{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"}});
   if(imageTypes[ext]&&request.url===contentUrl)return new Response(bytes,{headers:{'content-type':imageTypes[ext],'cache-control':'no-store','x-content-type-options':'nosniff'}});
   return new Response('Not Found',{status:404,headers:{'content-type':'text/plain; charset=utf-8'}});
  });
  const cleanup=()=>{documentWindows.delete(doc);try{previewSession.protocol.unhandle('photo-inbox-preview');}catch{}};
  documentWindows.add(doc);doc.on('closed',cleanup);
  doc.webContents.setWindowOpenHandler(()=>({action:'deny'}));doc.webContents.on('will-navigate',event=>event.preventDefault());
  previewSession.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  try{await doc.loadURL(documentUrl);if(imageTypes[ext])await doc.webContents.executeJavaScript('document.querySelector("img").decode()');return {opened:true,file:filename};}
  catch(error){if(!doc.isDestroyed())doc.destroy();throw error;}
 }
 async function viewPdfEvidence(file){
  if(!buttonsMode)throw Error('只允許在按鈕驗證模式預覽 PDF');
  const filename=path.basename(file),doc=new BrowserWindow({width:1100,height:820,parent:win,icon:iconPath,title:filename,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'photo-pdf-evidence-'+Date.now()}});
  documentWindows.add(doc);doc.on('closed',()=>documentWindows.delete(doc));doc.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  await doc.loadURL(pathToFileURL(file).href);return {opened:true,file:filename,evidencePreview:true};
 }
 async function openDocument(kind){
  const names={notice:'使用前須知.txt',tutorial:'LINE拍照收件小幫手_教學.pdf'};
  if(!Object.hasOwn(names,kind))throw Error('不允許的文件');
  if(kind==='tutorial'){
   const pdf=installedRoot?path.resolve(here,'../../..',names.tutorial):path.resolve(here,'../../docs/photo-inbox/tutorial',names.tutorial);
   if(!(await stat(pdf)).isFile())throw Error('教學 PDF 不存在');
   const error=await shell.openPath(pdf);if(error)throw Error('無法以系統預設 PDF 程式開啟教學');
   return buttonsMode?viewPdfEvidence(pdf):true;
  }
  return viewLocalFile(path.resolve(here,'../installer',names.notice));
 }
 const appearance=await createAppearanceStore(app.getPath('userData'),{pick,save:dialogs.save});
 function show(){if(win&&!win.isDestroyed()){win.show();win.focus();return;}
  win=new BrowserWindow({width:1440,height:1000,minWidth:682,minHeight:466,show:false,icon:iconPath,backgroundColor:appearance.background,webPreferences:{preload:path.join(here,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
  if(process.platform==='win32')win.setAppDetails({appId:'LINEPhotoInbox',appIconPath:iconPath,appIconIndex:0});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(event,url)=>{if(url!==page)event.preventDefault();});
  win.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{
   const ok=allowsDesktopRequest(details.url);
   callback({cancel:!ok});
  });
  win.on('close',event=>{if(!quitting){event.preventDefault();win.hide();}});
  win.once('ready-to-show',()=>win.show());void win.loadURL(page);
 }
 ipcMain.handle('photo-inbox:manage',async(event,op,p)=>{
  if(event.sender!==win?.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==page)throw Error('拒絕非本機主畫面的管理請求');
  const managed=releaseEnabled&&op!=='state'&&!['update.check','release.ignore','release.cancel','release.install'].includes(op);
  if(managed&&updateStopping)throw Error('更新正在交接，請等待新版後台開啟');
  if(managed)managementInFlight++;
  try{
   if(op==='appearance'){
    if(p.op==='copy'){
     if(typeof p.text!=='string'||p.text.length>32000)throw Error('文字長度超過限制');
     clipboard.writeText(p.text);return true;
    }
    try{return await appearance.invoke(p.op,p.value);}
    catch(err){throw Error('樣板：'+(err.code?'檔案操作失敗':err.message));}
   }
   if(typeof op==='string'&&op.startsWith('report.'))return await reporter.invoke(op,p);
   if(op==='drawing.choose'||op==='drawing.toggle'){
    const {OneDrive,OneDriveConsumer,OneDriveCommercial}=process.env;
    const oneDriveEnv={OneDrive,OneDriveConsumer,OneDriveCommercial};
    if(op==='drawing.toggle'){
     const enabled=p?.enabled===true;
     return controller.invoke('drawing.configure',{enabled,documents:enabled?app.getPath('documents'):undefined,oneDriveEnv});
    }
    const selected=await pick({title:'選擇圖說資料夾',properties:['openDirectory','dontAddToRecent','noResolveAliases']});
    return selected?controller.invoke('drawing.configure',{folder:selected,oneDriveEnv}):null;
   }
   if(op==='drawing.configure')throw Error('請從圖面查詢卡設定資料夾');
   if(op==='import.choose'){
    const source=await pick({title:'選擇照片來源資料夾',properties:['openDirectory','dontAddToRecent','noResolveAliases']});
    if(source)importSource=source;
    return source;
   }
   if(op==='import.scan'){
    if(!importSource)throw Error('請先選擇來源資料夾');
    return controller.invoke(op,{source:importSource,group:p.group,album:p.album,recursive:p.recursive});
   }
   if(op==='state'){
    const state=await controller.invoke(op,p);
    if(session){
     if(!confirmLoginUpdate||loginReleaseReady)releaseUpdates?.autoCheck(state.global.autoCheckUpdates!==false);
     const loginState={...state,loginMode:true,status:{...state.status,running:session.running()},autoStart:autoStart.status(),reportIssueEnabled:false,
      ...(releaseEnabled?{release:releaseUpdates.view()}:{})};
     rendererReady?.(loginState.version);
     return loginState;
    }
    return {...state,reportIssueEnabled:reporter.enabled};
   }
   if(op==='document.notice'||op==='document.tutorial')return openDocument(op.slice('document.'.length));
   if(op==='destination.open'){
    const destination=await controller.invoke(op,p);let info;try{info=await stat(destination);}catch{throw Error('找不到收件資料夾，請確認隨身碟或網路磁碟有接上');}
    if(!info.isDirectory())throw Error('找不到收件資料夾，請確認隨身碟或網路磁碟有接上');const error=await shell.openPath(destination);if(error)throw Error('無法開啟收件資料夾：'+error);return true;
   }
   if(session&&op==='autoStart.set')return autoStart.set(p.enabled);
   if(session&&op==='login.restore')return session.restore();
   if(session&&op==='login.apply'){
    if(!session.credentials.status().restartRequired)throw Error('請先儲存憑證');
    app.relaunch({args:[]});setImmediate(()=>app.quit());return true;
   }
   if(op==='service.restart'){
    if(!installedRoot)throw Error('必須使用安裝版才能套用新憑證並重啟背景服務');
    if(updateRunning||restartRunning)throw Error('背景服務正在更新或重啟，請等待完成');
    restartRunning=true;try{const state=await request(installedRoot,'state');return await restartInstalledService(installedRoot,state.version,independent);}finally{restartRunning=false;}
   }
   if(op==='update.check'){
    if(session)return releaseUpdates?releaseUpdates.check():{available:false,message:'新版查詢未啟用'};
    if(independent)return {available:false,message:'D 槽獨立模式請使用相符的專用安裝包更新。'};
    if(!installedRoot)return {available:false,message:'開發預覽版未安裝；請使用安裝版管理更新'};
    const state=await request(installedRoot,'state');
    const update=await verifyPinnedUpdate(installedRoot,state.version);
    const {installer,...safe}=update;
    return safe;
   }
   if(op==='release.ignore'||op==='release.cancel'||op==='release.install'){
    if(!releaseUpdates)throw Error('更新下載尚未啟用');
    if(op==='release.cancel')return releaseUpdates.cancel();
    if(op==='release.ignore')return releaseUpdates.ignore(p?.version);
    if(updateRunning||restartRunning||updateStopping)throw Error('更新或重啟正在進行，請等待完成');
    updateRunning=true;
    try{
     await releaseCleanup;
     return await releaseUpdates.start(p?.version);
    }finally{updateRunning=false;}
   }
   if(op==='update.install'){
    if(independent)throw Error('D 槽獨立模式請使用相符的專用安裝包更新。');
    if(updateRunning||restartRunning)throw Error('更新或重啟正在進行，請等待完成');
    if(!installedRoot)throw Error('必須使用安裝版才能更新');
    updateRunning=true;
    try{
     const state=await request(installedRoot,'state');
     const result=await launchPinnedUpdate(installedRoot,state.version);
     setTimeout(()=>app.quit(),2500);
     return result;
    }catch(error){
     if(error instanceof UpdateVerificationError)throw error;
     let record;
     try{record=JSON.parse(await readFile(path.join(installedRoot,'update-result.json'),'utf8'));}catch{}
     if(record?.status==='rolled_back')throw Error('更新失敗，已還原 '+record.version+'，已存資料與設定保留');
     throw error;
    }finally{updateRunning=false;}
   }
   return await controller.invoke(op,p);
  }catch(error){
   // Do not send exception stacks, paths, media text or credential values to renderer.
   const known=/^(不允許|文字長度|樣板|欄位|浮水印|指定字型|LOGO|照片|收到|至少|請先|請填|使用者|群組|存檔位置|收件根目錄|目的地|檔案|此類型|Windows|必須|缺少|拍照|檔名|預設|沒有|找不到|無法|核定|更新|背景|圖文|圖面|圖說)/;
   throw Error(error instanceof UpdateVerificationError||known.test(error.message)?error.message:'管理操作失敗，請檢查輸入與本機資料夾權限');
  }finally{if(managed)managementInFlight--;}
 });
 if(session&&!confirmLoginUpdate){
  const marker=path.join(loginRoot,'Data','startup-request');
  if(existsSync(marker)){
   try{
    safeChild(loginRoot,marker);
    if(readFileSync(marker,'utf8')!=='1')throw Error('INVALID_REQUEST');
    renameSync(marker,marker+'.processed');
    autoStart.set(true);
   }catch{dialog.showErrorBox('登入後收件','無法確認登入自動啟動，請到「全體設定」核對。');}
  }
  void session.start();
 }
 if(!autoStartLaunch)show();
 if(backendEvidence){
  void(async()=>{
   const end=Date.now()+45000;let ready=false,nextRefresh=0;
   while(Date.now()<end){
    if(await win.webContents.executeJavaScript("document.querySelector('h1')?.textContent==='首頁'&&!!document.querySelector('.cards')").catch(()=>false)){ready=true;break;}
    if(Date.now()>=nextRefresh){await win.webContents.executeJavaScript("document.querySelector('#refresh')?.click()").catch(()=>false);nextRefresh=Date.now()+1000;}
    await new Promise(r=>setTimeout(r,200));
   }
   if(!ready)throw Error('CI 首頁尚未完成載入');
   await mkdir(path.dirname(backendEvidence),{recursive:true});await writeFile(backendEvidence,(await win.webContents.capturePage()).toPNG());
   await writeFile(backendEvidence+'.json',JSON.stringify({synthetic:true,method:'actual installed Electron first-page capture',title:win.getTitle(),installedRoot,ready:true},null,2));app.quit();
  })().catch(()=>{app.exit(1);});
 }
 const icon=nativeImage.createFromPath(brandImagePath);
 tray=new Tray(icon);tray.setToolTip('LINE 拍照收件小幫手');tray.setContextMenu(Menu.buildFromTemplate([{label:'開啟後台',click:show},{label:'恢復預設外觀',click:async()=>{
  try{
   await appearance.invoke('official','light');
   show();win.webContents.send('appearance:reset');
  }catch{dialog.showErrorBox('恢復預設外觀','請確認本機儲存空間與寫入權限。');}
 }},{label:session?'結束收件與後台':'結束本機後台',click:()=>app.quit()}]));tray.on('double-click',show);
 app.on('second-instance',(_event,argv)=>{if(shouldShowForLaunch(argv))show();});app.on('activate',show);
 app.on('before-quit',event=>{
  if(quitting)return;
  if(updateDrained){quitting=true;return;}
  event.preventDefault();quitting=true;clearInterval(recoveryTimer);desktopStopChannel?.close();
  const stopImport=service?controller.shutdown():Promise.resolve();
  void Promise.allSettled([stopImport,download?.shutdown()]).then(()=>session?session.stop():service?service.core.drain():undefined).catch(()=>{}).finally(()=>app.quit());
 });
 app.on('will-quit',()=>{service?.core.close();tray?.destroy();});
 if(confirmLoginUpdate){
  const visible=win.isVisible()?Promise.resolve():new Promise(resolve=>win.once('show',resolve));
  const [version]=await Promise.all([loginUiReady,visible]);
  await confirmLoginUpdate(version);
  loginReleaseReady=true;
  void session.start();
 }
 }).catch(()=>{dialog.showErrorBox('LINE 拍照收件小幫手',loginRoot?'登入版無法啟動。請使用原安裝帳號並核對資料位置，勿用管理員重試。':'後台無法啟動。請確認背景服務正常，並以本機管理者權限開啟；依隨包說明檢查權限與版本。');app.exit(1);});
}
