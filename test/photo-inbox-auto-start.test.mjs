import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoStart,autoStartAction,autoStartStatusHint,shouldShowForLaunch,AUTO_START_ARGUMENT,AUTO_START_TASK_NAME} from '../photo-inbox/desktop/auto-start.mjs';

function scheduler(initial=false,{failCreate=false,failDelete=false}={}){
 let enabled=initial;const calls=[];
 return {
  calls,
  runner:async args=>{
   calls.push(args);
   if(args[0]==='--auto-start-status')return {code:enabled?0:2};
   if(args[0]==='--auto-start-enable'){if(failCreate)return {code:1};enabled=true;return {code:0};}
   if(args[0]==='--auto-start-disable'){if(failDelete)return {code:1};enabled=false;return {code:0};}
   throw Error('unexpected mock call');
  }
 };
}

test('排程 mock：預設關閉、建立後讀回，動作固定為 ServiceHost 安全參數',async()=>{
 const mock=scheduler(),host='C:\\Program Files\\LINEPhotoInbox\\ServiceHost.exe';
 const auto=createAutoStart({serviceHostPath:host,runner:mock.runner,platform:'win32'});
 assert.deepEqual(await auto.status(),{supported:true,enabled:false});
 assert.deepEqual(await auto.set(true),{supported:true,enabled:true});
 assert.deepEqual(auto.action,{path:host,arguments:`--desktop ${AUTO_START_ARGUMENT}`});
 assert.deepEqual(mock.calls.find(args=>args[0]==='--auto-start-enable'),['--auto-start-enable']);
 assert.equal(mock.calls.at(-1)[0],'--auto-start-status');
});

test('排程 mock：刪除後讀回，停用既已停用時不多做刪除',async()=>{
 const first=scheduler(true),auto=createAutoStart({serviceHostPath:'D:\\LINEPhotoInbox\\ServiceHost.exe',runner:first.runner,platform:'win32'});
 assert.deepEqual(await auto.set(false),{supported:true,enabled:false});
 assert.equal(first.calls.filter(args=>args[0]==='--auto-start-disable').length,1);
 const second=scheduler(false),disabled=createAutoStart({serviceHostPath:'D:\\LINEPhotoInbox\\ServiceHost.exe',runner:second.runner,platform:'win32'});
 assert.deepEqual(await disabled.set(false),{supported:true,enabled:false});
 assert.equal(second.calls.some(args=>args[0]==='--auto-start-disable'),false);
});

test('排程 mock：建立或刪除失敗會回報，路徑與啟動顯示規則受保護',async()=>{
 const createFail=scheduler(false,{failCreate:true}),deleteFail=scheduler(true,{failDelete:true});
 await assert.rejects(createAutoStart({serviceHostPath:'C:\\App\\ServiceHost.exe',runner:createFail.runner,platform:'win32'}).set(true),/無法建立/);
 await assert.rejects(createAutoStart({serviceHostPath:'C:\\App\\ServiceHost.exe',runner:deleteFail.runner,platform:'win32'}).set(false),/無法刪除/);
 assert.throws(()=>autoStartAction('C:\\App\\bad.exe'),/路徑不正確/);
 assert.throws(()=>autoStartAction('C:\\App\\bad"\\ServiceHost.exe'),/路徑不正確/);
 assert.equal(shouldShowForLaunch(['ServiceHost.exe','--desktop']),true);
 assert.equal(shouldShowForLaunch(['ServiceHost.exe','--desktop',AUTO_START_ARGUMENT]),false);
});

test('非安裝版不呼叫排程器',async()=>{
 let called=false;const auto=createAutoStart({serviceHostPath:null,runner:async()=>{called=true;return {code:0};},platform:'win32'});
 assert.deepEqual(await auto.status(),{supported:false,enabled:false});
 await assert.rejects(auto.set(true),/Windows 安裝版/);
 assert.equal(called,false);
});

test('狀態 runner 失敗不阻擋首頁，設定頁顯示固定代碼並可重試',async()=>{
 let attempts=0;
 const runner=async args=>{attempts++;return args[0]==='--auto-start-status'?{code:1,stderr:'AUTO_START_STATUS_FAILED\r\n'}:{code:0};};
 const auto=createAutoStart({serviceHostPath:'C:\\App\\ServiceHost.exe',runner,platform:'win32'});
 const state=await auto.status();
 assert.deepEqual(state,{supported:true,enabled:false,error:'讀不到開機自動打開的設定',errorCode:'AUTO_START_STATUS_FAILED'});
 assert.equal(autoStartStatusHint(state),'讀不到開機自動打開的設定（AUTO_START_STATUS_FAILED）');
 assert.equal(attempts,1,'首頁讀取只回傳降級狀態，不拋出紅色錯誤');
 await assert.rejects(auto.set(true),/讀不到開機自動打開的設定/);
 assert.ok(attempts>=3,'切換開關會重新執行設定與狀態讀取');
});

test('狀態 runner 的任意輸出不會帶進設定提示',async()=>{
 const auto=createAutoStart({serviceHostPath:'C:\\App\\ServiceHost.exe',runner:async()=>({code:1,stderr:'secret=value\nchild output'}),platform:'win32'});
 const state=await auto.status();
 assert.equal(state.errorCode,undefined);
 assert.equal(autoStartStatusHint(state),'讀不到開機自動打開的設定');
});
