import path from 'node:path';
import {execFile} from 'node:child_process';
import {autoStartStatusHint} from './auto-start-view.mjs';
export {autoStartStatusHint} from './auto-start-view.mjs';

export const AUTO_START_ARGUMENT='--auto-start';
export const AUTO_START_TASK_NAME='LINEPhotoInbox Desktop AutoStart';
export const shouldShowForLaunch=argv=>!argv.includes(AUTO_START_ARGUMENT);
const AUTO_START_STATUS_FAILED='AUTO_START_STATUS_FAILED';

const invalidArgument=/["\r\n\0]/;

export function autoStartAction(serviceHostPath){
 if(typeof serviceHostPath!=='string'||!path.win32.isAbsolute(serviceHostPath)||path.win32.basename(serviceHostPath).toLowerCase()!=='servicehost.exe'||invalidArgument.test(serviceHostPath))throw Error('開機排程的後台路徑不正確');
 return {path:serviceHostPath,arguments:`--desktop ${AUTO_START_ARGUMENT}`};
}

export function runServiceHostTask(serviceHostPath,args){
 return new Promise(resolve=>execFile(serviceHostPath,args,{windowsHide:true,encoding:'utf8',shell:false},(error,stdout='',stderr='')=>resolve({code:error?.code??0,stdout,stderr})));
}

const fixedStatusCode=stderr=>String(stderr??'').split(/\r?\n/).map(line=>line.trim()).find(line=>line===AUTO_START_STATUS_FAILED);

export function createAutoStart({serviceHostPath,runner,platform=process.platform}){
 const supported=platform==='win32'&&typeof serviceHostPath==='string';
 const action=supported?autoStartAction(serviceHostPath):null;
 const invoke=args=>(runner??(values=>runServiceHostTask(serviceHostPath,values)))(args);
 const status=async()=>{
  if(!supported)return {supported:false,enabled:false};
  const result=await invoke(['--auto-start-status']);
  if(result.code!==0&&result.code!==2){
   const errorCode=fixedStatusCode(result.stderr);
   return {supported:true,enabled:false,error:'讀不到開機自動打開的設定',...(errorCode?{errorCode}: {})};
  }
  return {supported:true,enabled:result.code===0};
 };
 return {
  action,
  status,
  async set(enabled){
   if(!supported)throw Error('必須使用 Windows 安裝版才能設定開機自動打開後台');
   const desired=enabled===true,current=await status();
   if(desired){
    const result=await invoke(['--auto-start-enable']);
    if(result.code!==0)throw Error('無法建立開機自動開啟後台的排程工作');
   }else if(current.enabled||current.error){
    const result=await invoke(['--auto-start-disable']);
    if(result.code!==0)throw Error('無法刪除開機自動開啟後台的排程工作');
   }
   const readback=await status();
   if(readback.error)throw Error(autoStartStatusHint(readback));
   if(readback.enabled!==desired)throw Error('開機自動開啟後台的排程工作未能讀回確認');
   return readback;
  }
 };
}
