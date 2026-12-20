import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const nativeFile=new URL('../photo-inbox/installer/native.cs',import.meta.url);
const mainFile=new URL('../photo-inbox/desktop/main.mjs',import.meta.url);
const uiFile=new URL('../photo-inbox/desktop/ui.js',import.meta.url);
const preloadFile=new URL('../photo-inbox/desktop/preload.cjs',import.meta.url);
const runtimeFile=new URL('../photo-inbox/installer/runtime.mjs',import.meta.url);
const autoStartFile=new URL('../photo-inbox/desktop/auto-start.mjs',import.meta.url);
const section=(source,start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

test('Issue 33：三種成功頁都有兩個選項，預設值、更新保留與失敗頁隱藏正確',async()=>{
 const source=await readFile(nativeFile,'utf8');
 const first=section(source,'sealed class Wizard','void CheckDestination');
 const update=section(source,'sealed class UpdateWizard','sealed class ReinstallWizard');
 const reinstall=section(source,'sealed class ReinstallWizard','sealed class Wizard');
 for(const [name,part] of [['首次安裝',first],['更新',update],['重新安裝',reinstall]]){
  assert.match(part,/按「完成」後打開小幫手後台/,name+'缺少完成後開啟選項');
  assert.match(part,/開機登入時自動打開小幫手後台/,name+'缺少開機選項');
 }
 assert.match(first,/openBackend\.Checked=true;autoStart\.Text=.*?autoStart\.Checked=false/s);
 for(const part of [update,reinstall]){
  assert.match(part,/openBackend\.Visible=autoStart\.Visible=true;.*?if\(succeeded\)\{bool enabled;if\(!ReadAutoStartOrDefault\(AutoStartEnabled,out enabled\)\).*?autoStart\.Checked=enabled/s);
  const operation=part.slice(part.indexOf('void Run'),part.indexOf('void Finish'));
  const failure=operation.slice(operation.lastIndexOf('catch(Exception error)'));
  assert.doesNotMatch(failure,/Visible=true/,'失敗頁不得顯示完成選項');
 }
});

test('Issue 33：完成啟動、單例喚回、排程讀寫與移除清理使用同一受保護設計',async()=>{
 const [native,main,ui,preload,runtime,autoStart]=await Promise.all([nativeFile,mainFile,uiFile,preloadFile,runtimeFile,autoStartFile].map(file=>readFile(file,'utf8')));
 assert.match(native,/ProcessStartInfo\(Path\.Combine\(Install,"ServiceHost\.exe"\),"--desktop"\)/);
 assert.match(native,/link\.SetPath\(Path\.Combine\(Install,"ServiceHost\.exe"\)\);link\.SetArguments\("--desktop"\)/);
 assert.match(native,/Type\.GetTypeFromProgID\("Schedule\.Service"\)/);
 assert.match(native,/IsTaskNotFound\(Exception error\).*?error\.HResult\)==0x80070002U/s);
 assert.match(native,/while\(error is System\.Reflection\.TargetInvocationException&&error\.InnerException!=null\)error=error\.InnerException/);
 assert.match(native,/Principal\.LogonType=3;definition\.Principal\.RunLevel=1/);
 assert.match(native,/Triggers\.Create\(9\).*?trigger\.UserId=user/s);
 assert.match(native,/action\.Path=AutoStartHost\(\);action\.Arguments="--desktop --auto-start"/);
 assert.match(native,/void RemoveAutoStartTask\(\)/);
 assert.match(native,/RemoveAutoStartTask\(AutoStartEnabled,\(\)=>.*?DeleteTask/s);
 assert.ok(native.indexOf('RemoveAutoStartTask();',native.indexOf('UninstallUnlocked'))<native.indexOf('Stop();if(ServiceExists())',native.indexOf('UninstallUnlocked')));
 assert.match(main,/requestSingleInstanceLock/);
 assert.match(main,/app\.on\('second-instance'.*?shouldShowForLaunch\(argv\).*?show\(\)/s);
 assert.match(main,/autoStart:await autoStart\.status\(\)/);
 assert.match(ui,/登入排程工作，以最高權限啟動後直接縮到通知區/);
 assert.match(ui,/autoStartStatusHint\(data\.autoStart\).*?可切換開關重試/s);
 assert.doesNotMatch(section(ui,'function home','function selected'),/autoStartStatusHint|autoStart\.error/);
 assert.match(preload,/autoStart\.set/);
 assert.match(autoStart,/execFile\(serviceHostPath,args.*?shell:false/s);
 assert.doesNotMatch(runtime,/readableAll|writableAll/);
});

test('Issue 33：完成頁讀取失敗仍成功，Finish 設定失敗會提示',async()=>{
 const native=await readFile(nativeFile,'utf8');
 const update=section(native,'sealed class UpdateWizard','sealed class ReinstallWizard');
 const reinstall=section(native,'sealed class ReinstallWizard','sealed class Wizard');
 for(const part of [update,reinstall]){
  assert.match(part,/if\(succeeded\)\{bool enabled;if\(!ReadAutoStartOrDefault\(AutoStartEnabled,out enabled\)\).*?預設不勾.*?autoStart\.Checked=enabled/s);
  assert.match(part,/void Finish\(\)\{try\{SetAutoStart\(autoStart\.Checked\);\}catch\{MessageBox\.Show\(this,"開機自動打開沒設成功，可到後台設定頁再試。"/);
 }
});

test('Issue 33：三個背景 CLI 失敗全程靜默，只回固定代碼',async()=>{
 const native=await readFile(nativeFile,'utf8');
 const main=native.slice(native.indexOf('[STAThread] static int Main'),native.indexOf('internal static bool ServiceExists'));
 const silent=native.slice(native.indexOf('internal static int RunSilentAutoStartCommand'),native.indexOf('internal static void ReportAutoStartFailure'));
 assert.match(main,/AutoStartCommand\(a\);if\(autoStartCommand!=null\)return RunSilentAutoStartCommand/);
 assert.ok(main.indexOf('RunSilentAutoStartCommand')<main.indexOf('try{'),'背景 CLI 必須在一般 UI 總 catch 前返回');
 assert.doesNotMatch(silent,/MessageBox|FriendlyLocationError/);
 for(const code of ['AUTO_START_STATUS_FAILED','AUTO_START_ENABLE_FAILED','AUTO_START_DISABLE_FAILED'])assert.match(native,new RegExp('"'+code+'"'));
 assert.match(native,/ReportAutoStartFailure\(string code\).*?installer-status\.txt.*?Console\.Error\.WriteLine\(code\)/s);
});

test('Issue 33：一般權限後台的 ACL、pipe、token 啟動與 HKCU Run 放寬已全部撤銷',async()=>{
 const sources=await Promise.all([nativeFile,mainFile,runtimeFile,autoStartFile].map(file=>readFile(file,'utf8')));
 const joined=sources.join('\n');
 for(const forbidden of ['GrantInteractiveUserBackendAccess','CreateProcessWithTokenW','InteractiveUserToken','GetShellWindow','finish-auto-start','finish-show','setLoginItemSettings','getLoginItemSettings','Registry.Users.OpenSubKey','readableAll','writableAll'])assert.equal(joined.includes(forbidden),false,forbidden+' 不得殘留');
});
