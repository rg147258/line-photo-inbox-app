import path from 'node:path';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {createLineAdapter} from '../transport.mjs';
import {guardReceiptDestination} from '../installer/client.mjs';
import {createPhotoService} from '../service.mjs';
import {managedLine,safeChild,snapshot,validId} from './channel-guard.mjs';

function contains(base,file){
 const relative=path.relative(base,file);
 return relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
}
export function receiptGuard(root){
 const photos=path.join(root,'Photos');
 return target=>{
  if(!path.isAbsolute(target)||/^(?:\\\\|\/\/)/.test(target)||target.split(/[\\/]/).some(p=>/[ .]$/.test(p)))throw Error('INVALID_PATH');
  const file=path.resolve(target),disk=path.parse(file).root;
  if(file===disk||contains(file,root))throw Error('OVERLAP');
  if(contains(root,file))return safeChild(photos,file);
  if(/(?:^|[\\/])(?:LINEPhotoInbox(?:-[^\\/]*)?|Windows|Program Files(?: \(x86\))?|ProgramData|AppData)(?:[\\/]|$)/i.test(file))throw Error('OVERLAP');
  safeChild(disk,file);
 };
}

export function loginStartup(app,exe){
 const key={name:'LINEPhotoInbox.Login',path:exe,args:['--auto-start']};
 function status(){
  const value=app.getLoginItemSettings(key);
  if(value.openAtLogin&&value.executableWillLaunchAtLogin===false)return {enabled:false,error:'Windows 已停用登入啟動'};
  return {enabled:value.openAtLogin===true};
 }
 return {status,set(enabled){
  if(typeof enabled!=='boolean')throw Error('INVALID_SETTING');
  app.setLoginItemSettings({...key,openAtLogin:enabled});
  const result=status();
  if(result.error||result.enabled!==enabled)throw Error('STARTUP_FAILED');
  return result;
 }};
}

export function createLoginSession({root,folder,destination,storage,confirm,
 adapter=token=>createLineAdapter({accessToken:token,allowNetwork:true}),makeService=createPhotoService,
 restoreEndpoint=async(token,endpoint)=>{
  const response=await fetch('https://api.line.me/v2/bot/channel/webhook/endpoint',{
   method:'PUT',redirect:'error',signal:AbortSignal.timeout(30000),
   headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({endpoint})});
  if(!response.ok)throw Error('RESTORE_FAILED');
 }}){
 const file=path.join(folder,'account.bin'),hold=path.join(folder,'paused');
 const assertReceipt=receiptGuard(root);
 for(const name of [file,hold,destination])safeChild(root,name);
 const decrypt=name=>storage.decryptString(fs.readFileSync(name));
 const saved=fs.existsSync(file)?JSON.parse(decrypt(file)):null;
 if(saved&&(!validId(saved.account)||!saved.token||!saved.secret||!saved.backup))throw Error('CREDENTIAL_INVALID');
 const line=saved?adapter(saved.token):null;
 const guard=saved?managedLine(line,root,saved.account,saved.backup):null;
 let running=false,busy=false,changed=false,stopped=fs.existsSync(hold),pending,retry,problem='',stopping;
 const runtime=path.join(root,'Runtime');
 const service=makeService({appData:folder,destination,assertReceipt,allowInvalidDestination:true,
  assertDrawingRoot:target=>guardReceiptDestination(target,runtime),
  accepting:()=>running&&!stopped,allowNetwork:false,...(saved?{
   channelSecret:saved.secret,accountId:saved.account,line:{...line,updateWebhook:guard.updateWebhook},
   tunnelFetcher:fetch,spawn:(_,args,options)=>{
    const exe=path.join(runtime,'cloudflared.exe');safeChild(root,exe);
    return spawn(exe,args,{...options,cwd:runtime,shell:false,windowsHide:true});
   }}:{})});
 function status(){return {stored:!!saved||changed,restartRequired:changed,connected:running&&!changed,
  canRestore:!!saved?.backup.endpoint&&!changed,paused:fs.existsSync(hold),problem};}
 async function exclusive(fn){
  if(busy)throw Error('BUSY');
  busy=true;try{return await fn();}finally{busy=false;}
 }
 const credentials={status,save:({secret,token})=>exclusive(async()=>{
  if(!storage.isEncryptionAvailable()||storage.getSelectedStorageBackend?.()==='basic_text')throw Error('UNSAFE_STORAGE');
  if(changed||stopped||typeof secret!=='string'||typeof token!=='string'||!secret.trim()||!token.trim()||secret.length>4096||token.length>8192)throw Error('INVALID_INPUT');
  const next=adapter(token),account=(await next.botInfo()).userId;
  if(!validId(account)||saved&&saved.account!==account)throw Error('ACCOUNT');
  const prior=await snapshot(next);
  if(saved)await managedLine(next,root,account,saved.backup).check();
  const backup=saved?.backup??{account,...prior};
  const text=saved?'只更新同一帳號的憑證，保留原備份。':prior.endpoint?
   '這個帳號已有收件網址。接手後舊程式將收不到新訊息。會先加密備份原網址，日後可還原網址。':
   '這個帳號目前沒有收件網址。套用後會設定新的網址，沒有舊網址可還原。';
  if(!await confirm(text+'\n套用後會連接 LINE 並設定圖文選單。請確認是自己的專用帳號。'))return {cancelled:true};
  if((await snapshot(next)).endpoint!==prior.endpoint)throw Error('WEBHOOK_OCCUPIED');
  const tmp=file+'.new',value=JSON.stringify({secret,token,account,backup});
  safeChild(root,tmp);safeChild(root,file);
  fs.writeFileSync(tmp,storage.encryptString(value),{flag:'wx',flush:true});
  if(decrypt(tmp)!==value)throw Error('BACKUP_FAILED');
  fs.renameSync(tmp,file);
  if(decrypt(file)!==value)throw Error('BACKUP_FAILED');
  changed=true;return status();
 })};
 function start(){
  if(!saved||stopped||running||pending)return pending;
  pending=(async()=>{
   try{
    await guard.check();
    if(stopped)return;
    running=true;
    await service.start({quickTunnel:true});
    problem='';
   }catch{
    running=false;
    await service.stop().catch(()=>{});
    problem='尚未連線，請確認網路、憑證與原收件網址。未接管其他網址。';
    if(!stopped)retry=setTimeout(start,30000);
   }
  })().finally(()=>{pending=null;});
  return pending;
 }
 function stop({drain=false}={}){
  if(stopping)return stopping;
  stopped=true;clearTimeout(retry);
  stopping=(async()=>{
   await pending;
   await service.stop({drain});await service.tunnel.settled();
  })().finally(()=>{running=false;stopping=null;});
  return stopping;
 }
 function pauseForUpdate(){
  if(busy||changed||stopping)throw Error('settings');
  const previous=stopped;
  const settled=stop({drain:true});
  return {settled,resume(){
   void settled.then(()=>{stopped=previous||fs.existsSync(hold);start();},()=>{
    problem='收件未確認恢復。請從通知區結束，再用開始功能表捷徑重新開啟。';
   });
  }};
 }
 async function restore(){
  return exclusive(async()=>{
   if(!status().canRestore)throw Error('NO_ORIGINAL');
   if(!await confirm('要停用此收件設定並還原原網址嗎？只還原網址，選單與 LINE 開關請自行核對。'))return {cancelled:true};
   safeChild(root,hold);
   if(!fs.existsSync(hold))fs.writeFileSync(hold,'paused',{flag:'wx',flush:true});
   await stop();
   return guard.restore(url=>restoreEndpoint(saved.token,url));
  });
 }
 const protectedRoots=['Data','Profile','Runtime'].map(name=>path.join(root,name));
 return {service,assertReceipt,protectedRoots,credentials,start,stop,restore,pauseForUpdate,running:()=>running&&!stopped};
}
