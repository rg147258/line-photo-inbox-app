import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {createDesktopStopChannel,DESKTOP_STOP_PIPE} from '../photo-inbox/desktop/shutdown-channel.mjs';

const nativeFile=path.resolve('photo-inbox/installer/native.cs');

async function compileHarness(){
 const workspace=await mkdtemp(path.join(os.tmpdir(),'photo-inbox-issue32-'));
 const harness=path.join(workspace,'issue32-tests.cs'),exe=path.join(workspace,'issue32-tests.exe');
 const program=String.raw`
using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
class MockProcess:IManagedDesktopProcess {
 public string ExecutablePath{get;set;} public bool HasExited{get;set;} public bool KillFails{get;set;} public int Kills;
 public void Kill(){Kills++;if(KillFails)throw new Exception("DENIED");HasExited=true;}
}
class MockSource:IManagedDesktopProcessSource {
 public readonly List<MockProcess> Items=new List<MockProcess>();public bool ExitOnRequest;public int Requests;public int Delays;
 public IEnumerable<IManagedDesktopProcess> Processes(){return Items.Cast<IManagedDesktopProcess>();}
 public void RequestGracefulExit(){Requests++;if(ExitOnRequest)foreach(var item in Items)item.HasExited=true;}
 public void ClearGracefulExitRequest(){}
 public void Delay(int milliseconds){Delays++;}
}
class MockHealthProbe:IInstallHealthProbe {
 public bool Service=true,Payload=true,Host=true,Registry=true,Shortcuts=true;
 public bool ServiceExists(){return Service;} public bool PayloadValid(string payload){return Payload;}
 public bool FileExists(string path){return Host;} public bool RegistryValid(string version,string install){return Registry;}
 public bool ShortcutsValid(bool desktopShortcut){return Shortcuts;}
 public void Repair(){Service=Payload=Host=Registry=Shortcuts=true;}
}
class Issue32Harness {
 static string Install=@"C:\Program Files\LINEPhotoInbox";
 static int Main(string[] args){Console.OutputEncoding=new System.Text.UTF8Encoding(false);try{
  if(args[0]=="paths"){string[] values={@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\electron\electron.exe",@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\node.exe",@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\cloudflared.exe",@"C:\Other\versions\0.4.9\electron\electron.exe",@"C:\Program Files\LINEPhotoInbox\versions\not-a-version\electron.exe",@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\ServiceHost.exe"};Console.Write(String.Join(",",values.Select(v=>ManagedDesktopShutdown.IsOwnedExecutable(Install,v)?"1":"0")));}
  else if(args[0]=="graceful"){var source=new MockSource{ExitOnRequest=true};source.Items.Add(new MockProcess{ExecutablePath=@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\electron\electron.exe"});ManagedDesktopShutdown.EnsureStopped(Install,source,1,1);Console.Write(source.Requests+","+source.Items[0].Kills);}
  else if(args[0]=="force"){var source=new MockSource();source.Items.Add(new MockProcess{ExecutablePath=@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\electron\electron.exe"});source.Items.Add(new MockProcess{ExecutablePath=@"C:\Other\electron.exe"});ManagedDesktopShutdown.EnsureStopped(Install,source,1,1);Console.Write(source.Requests+","+source.Items[0].Kills+","+source.Items[1].Kills);}
  else if(args[0]=="stubborn"){var source=new MockSource();source.Items.Add(new MockProcess{ExecutablePath=@"C:\Program Files\LINEPhotoInbox\versions\0.4.9\electron\electron.exe",KillFails=true});try{ManagedDesktopShutdown.EnsureStopped(Install,source,1,1);}catch(Exception error){Console.Write(error.Message+","+source.Requests);}}
  else if(args[0]=="payload"){var result=new Native.UninstallResult();result.RetainedItems.AddRange(new[]{"Windows 服務","程式 payload"});Native.CompleteUninstallStep(result,"Windows 服務已移除","Windows 服務");try{Native.DeletePayloadForUninstall(@"C:\synthetic\payload",result,_=>{},_=>{throw new IOException("synthetic lock");});}catch(Native.UninstallFailure failure){Console.Write(failure.Message+"|"+String.Join("、",failure.Result.CompletedSteps)+"|"+String.Join("、",failure.Result.RetainedItems));}}
  else if(args[0]=="half"){Native.Root=@"C:\ProgramData\LINEPhotoInbox";var result=new Native.UninstallResult();int validations=0,reads=0;Native.VerifyUninstallReceiptContext(@"D:\receipts",@"C:\ProgramData\LINEPhotoInbox\data",@"C:\Program Files\LINEPhotoInbox\versions\0.4.9",@"C:\ProgramData\LINEPhotoInbox\data\photo-inbox.sqlite",result,p=>p.EndsWith("photo-inbox.sqlite"),()=>{reads++;return @"D:\receipts";},_=>validations++);Console.Write(validations+","+reads+","+result.Notes.Count);}
  else if(args[0]=="legacy"){string code;try{throw new IOException("The process cannot access electron.exe because it is being used by another process.");}catch(Exception error){code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"UNINSTALL_FAILED";}Console.Write(code+"|安全檢查未通過，因此沒有清除內部資料。收件照片、設定、索引與金鑰都還在。");}
  else if(args[0].StartsWith("health-")){var probe=new MockHealthProbe();if(args[0]=="health-service")probe.Service=false;if(args[0]=="health-payload")probe.Payload=false;if(args[0]=="health-shortcut")probe.Shortcuts=false;var before=InstallHealth.Assess("0.4.8",@"C:\Program Files\LINEPhotoInbox\versions\0.4.8",Install,true,probe);bool enabled=!before.Healthy;if(enabled)probe.Repair();var after=InstallHealth.Assess("0.4.8",@"C:\Program Files\LINEPhotoInbox\versions\0.4.8",Install,true,probe);Console.Write((before.Healthy?"installed":"repair")+","+(enabled?"enabled":"disabled")+","+(after.Healthy?"complete":"incomplete"));}
  return 0;
 }catch(Exception error){Console.Error.Write(error);return 2;}}
}`;
 await writeFile(harness,program,'utf8');
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];
 const built=spawnSync(csc,['/nologo','/platform:x64','/target:exe','/main:Issue32Harness',...refs.map(r=>`/reference:${r}`),`/out:${exe}`,nativeFile,harness],{encoding:'utf8',windowsHide:true});
 assert.equal(built.status,0,built.stderr||built.stdout);return exe;
}

let compiled;
function run(mode){compiled??=compileHarness();return compiled.then(exe=>{const result=spawnSync(exe,[mode],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr||result.stdout);return result.stdout;});}

const windowsHarness={skip:process.platform!=='win32'&&'Requires Windows .NET Framework csc.exe to compile and run the C# installer harness'};

test('Issue 32 舊版鎖檔會降級成 UNINSTALL_FAILED，且固定文字與半移除狀態不符',windowsHarness,async()=>{
 const output=await run('legacy');assert.match(output,/^UNINSTALL_FAILED\|/);assert.match(output,/都還在/);
});

test('Issue 32 程序白名單只接受本安裝目錄 versions 版本下三種執行檔',windowsHarness,async()=>{
 assert.equal(await run('paths'),'1,1,1,0,0,0');
});

test('Issue 32 先要求正常結束，逾時只強制結束本程式程序',windowsHarness,async()=>{
 assert.equal(await run('graceful'),'1,0');assert.equal(await run('force'),'1,1,0');
});

test('Issue 32 強制結束仍失敗時回報 DESKTOP_STILL_RUNNING',windowsHarness,async()=>{
 assert.equal(await run('stubborn'),'DESKTOP_STILL_RUNNING,1');
});

test('Issue 32 payload 鎖檔回報 PAYLOAD_IN_USE 並保留已完成與仍保留清單',windowsHarness,async()=>{
 assert.equal(await run('payload'),'PAYLOAD_IN_USE|Windows 服務已移除|程式 payload');
});

test('Issue 32 半移除仍維持收件位置保護，升級也套用桌面關閉守門',windowsHarness,async()=>{
 const source=await readFile(nativeFile,'utf8');
 assert.equal(await run('half'),'1,0,1');
 assert.match(source,/node\.exe 已不存在；改以受保護 config\.json/);
 assert.match(source,/VerifyUninstallReceiptContext/);
 assert.match(source,/Mark\("SERVICE_STOPPING"\);Stop\(\);stopped=true;ManagedDesktopShutdown\.EnsureStopped/);
});

test('Issue 32 失敗畫面逐項顯示已完成與仍保留，不再固定宣稱全部仍在',async()=>{
 const source=await readFile(nativeFile,'utf8'),wizard=source.match(/ sealed class UninstallWizard:Form\{[\s\S]*?\n \}/)?.[0];
 assert.ok(wizard);assert.match(wizard,/已完成：/);assert.match(wizard,/仍保留：/);assert.match(wizard,/DESKTOP_STILL_RUNNING/);assert.match(wizard,/PAYLOAD_IN_USE/);
 assert.doesNotMatch(wizard,/收件照片、設定、索引與金鑰都還在/);
});

test('Issue 32 一般使用者可透過受限具名管道要求正常結束，其他命令無效',async()=>{
 const pipe=`\\\\.\\pipe\\LINEPhotoInbox.Issue32.${randomUUID()}`;let quits=0;
 const server=createDesktopStopChannel(()=>{quits++;},{pipeName:pipe});
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 const send=command=>new Promise((resolve,reject)=>{const socket=net.createConnection(pipe,()=>socket.end(command));socket.once('close',resolve);socket.once('error',reject);});
 await send('STATUS\n');await send('QUIT\nMORE');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(quits,0);
 await send('QUIT\n');await new Promise(resolve=>setTimeout(resolve,30));assert.equal(quits,1);
 await new Promise(resolve=>server.close(resolve));
 const native=await readFile(nativeFile,'utf8'),main=await readFile(path.resolve('photo-inbox/desktop/main.mjs'),'utf8');assert.match(native,new RegExp(DESKTOP_STOP_PIPE.split('\\').pop().replaceAll('.','\\.')));assert.doesNotMatch(native,/desktop-stop\.request/);assert.match(main,/createDesktopStopChannel\(\(\)=>app\.quit\(\)\)/);assert.match(main,/service\?service\.core\.drain\(\)/);
});

test('Issue 32 同版本健康狀態不可按；缺服務、payload 或捷徑皆可進入修復並以 mock 完成',windowsHarness,async()=>{
 assert.equal(await run('health-ok'),'installed,disabled,complete');
 assert.equal(await run('health-service'),'repair,enabled,complete');
 assert.equal(await run('health-payload'),'repair,enabled,complete');
 assert.equal(await run('health-shortcut'),'repair,enabled,complete');
 const source=await readFile(nativeFile,'utf8');assert.match(source,/primary\.Text=beforeVersion==Version\?\(repair\?"修復":"此版本已安裝"\)/);assert.match(source,/VerifyPayload\(staging\)/);assert.match(source,/Directory\.Move\(payload,repairBackup\)/);assert.match(source,/EnsureServiceRegistered\(\)/);assert.match(source,/Shortcut\(payload/);assert.match(source,/CreateSubKey/);assert.match(source,/AssertReceiptLocation/);assert.match(source,/RejectReparse/);
});
