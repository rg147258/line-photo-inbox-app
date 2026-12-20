import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const nativeFile=path.resolve('photo-inbox/installer/native.cs');

function captureMethod(source){
 const match=source.match(/ internal static string Capture\(string exe,string arguments\)\{[\s\S]*?\n \}/);
 assert.ok(match,'找不到 Native.Capture 實作');
 return match[0];
}

function compileAndRun(source,destination){
 const folder=mkdtemp(path.join(os.tmpdir(),'photo-inbox-utf8-'));
 return folder.then(async workspace=>{
  const helper=path.join(workspace,'capture-check.cs'),exe=path.join(workspace,'capture-check.exe');
  const current=captureMethod(source).replace('internal static string Capture','static string Capture');
  const program=`using System;\nusing System.Diagnostics;\nusing System.Text;\nclass Check {\n${current}\n static string LegacyCapture(string exe,string arguments){\n  var p=Process.Start(new ProcessStartInfo(exe,arguments){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true});string s=p.StandardOutput.ReadToEnd();p.StandardError.ReadToEnd();p.WaitForExit();if(p.ExitCode!=0)throw new Exception("READBACK_FAILED");return s;\n }\n static string Quote(string value){return "\\\""+value.Replace("\\\\","\\\\\\\\").Replace("\\\"","\\\\\\\"")+"\\\"";}\n static int Main(string[] args){\n  Console.OutputEncoding=Encoding.GetEncoding(950);\n  string encoded=Convert.ToBase64String(Encoding.UTF8.GetBytes(args[1]));\n  string command="--input-type=module -e "+Quote("process.stdout.write(Buffer.from(process.argv[1],'base64'))")+" "+encoded;\n  string legacy=LegacyCapture(args[0],command),current=Capture(args[0],command);\n  Console.Write(Convert.ToBase64String(Encoding.UTF8.GetBytes(legacy))+"\\n"+Convert.ToBase64String(Encoding.UTF8.GetBytes(current)));\n  return 0;\n }\n}`;
  await writeFile(helper,program,'utf8');
  const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const built=spawnSync(csc,['/nologo','/target:exe',`/out:${exe}`,helper],{encoding:'utf8',windowsHide:true});
  assert.equal(built.status,0,built.stderr||built.stdout);
  const result=spawnSync(exe,[process.execPath,destination],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr||result.stdout);
  const [legacy,currentOutput]=result.stdout.trim().split(/\r?\n/).map(value=>Buffer.from(value,'base64').toString('utf8'));
  return {legacy,current:currentOutput};
 });
}

test('Windows 子程序以 UTF-8 讀回含中文與空白的收件路徑',async t=>{
 const source=await readFile(nativeFile,'utf8');
 if(process.platform!=='win32')return t.skip('實際 cp950 解碼重現只在 Windows 執行');
 const destination=path.join(os.tmpdir(),'文件 測試','LINE收件');
 const output=await compileAndRun(source,destination);
 assert.notEqual(output.legacy,destination,'舊版 Capture 應在 cp950 下重現 UTF-8 中文解碼損壞');
 assert.equal(output.current,destination,'新版 Capture 必須完整讀回 UTF-8 中文路徑');
 // This path is test data passed to stdout only. The temp directory itself may contain non-ASCII characters.
 const english=path.win32.join(path.win32.parse(process.execPath).root,'receipts folder');
 assert.match(english,/^[A-Za-z]:\\receipts folder$/);
 const englishOutput=await compileAndRun(source,english);
 assert.equal(englishOutput.legacy,english,'英文路徑在舊版必須維持既有行為');
 assert.equal(englishOutput.current,english,'英文路徑在新版不得回歸');
 assert.equal((source.match(/StandardOutputEncoding=Encoding\.UTF8/g)||[]).length,3,'所有三處 stdout 讀取都要固定使用 UTF-8');
 assert.equal((source.match(/StandardErrorEncoding=Encoding\.UTF8/g)||[]).length,3,'所有三處 stderr 讀取都要固定使用 UTF-8');
});

test('移除錯誤會使用明確代碼，並告知資料保留',async()=>{
 const source=await readFile(nativeFile,'utf8');
 assert.match(source,/DESTINATION_PATH_INVALID/);
 assert.match(source,/UNINSTALL_FAILED/);
 assert.match(source,/移除未完成/);
 assert.match(source,/原圖、浮水印、文字、索引、設定與憑證都還在/);
});

test('Issue 18：一般模式辨識既有安裝後只走兩步更新，不建立金鑰輸入欄',async()=>{
 const source=await readFile(nativeFile,'utf8'),update=source.match(/ sealed class UpdateWizard:Form\{[\s\S]*?\n \}/)?.[0];
 assert.ok(update,'找不到一般模式更新視窗');assert.match(source,/if\(installed&&HasActive\(\)\)\{Application\.Run\(new UpdateWizard/);assert.match(update,/確認更新/);assert.match(update,/更新完成/);assert.match(update,/更新前版本/);assert.match(update,/更新後版本/);assert.match(update,/InstallPayload\(null\)/);assert.match(update,/credentialInputCount",0/);assert.doesNotMatch(update,/Channel secret|Access token|new TextBox/);
 assert.match(source,/"fromVersion"/);assert.match(source,/"toVersion"/);assert.match(source,/PAYLOAD_HASH_MISMATCH/);assert.match(source,/RestoreSnapshot/);
});

test('Issue 20：移除後依設定與金鑰狀態進入重新安裝，不可無金鑰完成',async()=>{
 const source=await readFile(nativeFile,'utf8'),reinstall=source.match(/ sealed class ReinstallWizard:Form\{[\s\S]*?\n \}/)?.[0];
 assert.ok(reinstall,'找不到重新安裝視窗');assert.match(source,/installed&&HasActive\(\)/);assert.match(source,/new ReinstallWizard\(!CredentialsUsable\(\)/);assert.match(source,/保留的設定損壞或讀不到，已改用首次安裝精靈/);
 assert.match(reinstall,/這次是重新安裝/);assert.match(reinstall,/金鑰不見了，請重新貼上/);assert.match(reinstall,/credentialInputCount/);assert.match(source,/if\(!CredentialsUsable\(\)\)throw new Exception\("CREDENTIALS_UNAVAILABLE"\)/);
});

test('Issue 27：移除精靈預設保留資料，清除須再次確認且 install-location 最後不存在',async()=>{
 const source=await readFile(nativeFile,'utf8'),uninstall=source.match(/ sealed class UninstallWizard:Form\{[\s\S]*?\n \}/)?.[0],confirmation=source.match(/ sealed class CleanupConfirmDialog:Form\{[\s\S]*?\n \}/)?.[0];
 assert.ok(uninstall,'找不到移除精靈');assert.ok(confirmation,'找不到清除再次確認視窗');
 assert.match(uninstall,/同時清除設定與 LINE 金鑰/);assert.match(uninstall,/clean\.Checked=false/);assert.match(confirmation,/清除後重新安裝要重新貼金鑰、重新設定/);assert.match(confirmation,/收件照片與使用者的存檔資料夾不會刪除/);
 assert.match(source,/ProbeInstallLocationDeletion\(location\)/);assert.match(source,/File\.Move\(location,marker\)/);assert.match(source,/if\(File\.Exists\(location\)\)throw new Exception\("INSTALL_LOCATION_CLEANUP_FAILED"\)/);
 assert.match(source,/\.uninstall-cleaning-/);assert.match(source,/MoveFileEx\(uninstaller,pendingSelf,1\)/);assert.match(source,/File\.Exists\(uninstaller\)/);
 assert.match(source,/if\(Has\("\/S"\)\)\{Uninstall\(false\)/,'#20 的靜默移除必須繼續保留資料');assert.match(source,/new UninstallWizard/);assert.match(source,/AssertReceiptLocation\(Value\(config,"destination"\)\)/);
 assert.match(uninstall,/收件照片仍在原資料夾；重裝後的收件瀏覽不會列出舊照片/);assert.match(uninstall,/下列內部項目無法立即刪除，請手動處理/);
});

test('安裝程式樹允許 Users 讀取執行，但 ProgramData 仍保持封閉',async()=>{
 const source=await readFile(nativeFile,'utf8');
 const installMethod=source.match(/ internal static void RestrictInstallRoot\(\)\{[\s\S]*?\n \}/)?.[0];
 const dataMethod=source.match(/ internal static void Restrict\(string dir\)\{[\s\S]*?\n \}/)?.[0];
 assert.ok(installMethod,'找不到安裝目錄 ACL 實作');
 assert.ok(dataMethod,'找不到 ProgramData ACL 實作');
 assert.match(installMethod,/BuiltinUsersSid/);
 assert.match(installMethod,/FileSystemRights\.ReadAndExecute/);
 assert.match(installMethod,/InheritanceFlags\.ContainerInherit\|InheritanceFlags\.ObjectInherit/);
 assert.match(installMethod,/InheritInstallPermissions/,'既有 0.4.0 子項必須改回繼承安裝根目錄 ACL');
 assert.doesNotMatch(dataMethod,/BuiltinUsersSid/,'ProgramData 不可加入一般使用者');
 const uninstallerWriter=source.match(/ internal static void WriteUninstallerAndRegistration\(string payload\)\{.*\}/)?.[0];
 assert.ok(uninstallerWriter,'找不到共用的 Uninstall.exe 寫入與登記流程');
 assert.match(uninstallerWriter,/File\.Copy\(Application\.ExecutablePath,uninstaller,true\)/,'更新必須寫入新版 Uninstall.exe');
 assert.match(uninstallerWriter,/RestrictInstallRoot\(\)/,'更新寫入新版檔案後必須再次正規化 ACL');
});

test('Windows 既有封閉子項會改成繼承 Users 讀取執行且不可寫',async t=>{
 if(process.platform!=='win32')return t.skip('Windows ACL 實測只在 Windows 執行');
 const source=await readFile(nativeFile,'utf8'),method=source.match(/ internal static void InheritInstallPermissions\(string entry\)\{[\s\S]*?\n \}/)?.[0];
 assert.ok(method,'找不到既有安裝樹 ACL 修復實作');
 const workspace=await mkdtemp(path.join(os.tmpdir(),'photo-inbox-acl-')),root=path.join(workspace,'LINEPhotoInbox'),child=path.join(root,'versions','0.4.0'),file=path.join(child,'app.ico');
 await mkdir(child,{recursive:true});await writeFile(file,'synthetic icon');
 const helper=path.join(workspace,'acl-check.cs'),exe=path.join(workspace,'acl-check.exe');
 const program=`using System;\nusing System.IO;\nusing System.Security.AccessControl;\nusing System.Security.Principal;\nclass Check {\n static bool TrustedOwner(FileSystemSecurity security){var owner=(SecurityIdentifier)security.GetOwner(typeof(SecurityIdentifier));return owner.IsWellKnown(WellKnownSidType.LocalSystemSid)||owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);}\n static void RejectReparse(string entry){if((File.GetAttributes(entry)&FileAttributes.ReparsePoint)!=0)throw new Exception("REPARSE_POINT_REJECTED");}\n${method.replace(' internal static',' static')}\n static DirectorySecurity DirectoryAcl(bool users){var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);acl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));foreach(var type in new[]{WellKnownSidType.LocalSystemSid,WellKnownSidType.BuiltinAdministratorsSid})acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(type,null),FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));if(users)acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),FileSystemRights.ReadAndExecute,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));return acl;}\n static int Main(string[] args){var root=args[0],child=args[1],file=args[2];new DirectoryInfo(root).SetAccessControl(DirectoryAcl(true));new DirectoryInfo(child).SetAccessControl(DirectoryAcl(false));var fileAcl=new FileSecurity();fileAcl.SetAccessRuleProtection(true,false);fileAcl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));foreach(var type in new[]{WellKnownSidType.LocalSystemSid,WellKnownSidType.BuiltinAdministratorsSid})fileAcl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(type,null),FileSystemRights.FullControl,AccessControlType.Allow));new FileInfo(file).SetAccessControl(fileAcl);InheritInstallPermissions(child);var result=new FileInfo(file).GetAccessControl();if(result.AreAccessRulesProtected)return 2;bool users=false;var unsafeRights=FileSystemRights.Write|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.Delete|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership;foreach(FileSystemAccessRule rule in result.GetAccessRules(true,true,typeof(SecurityIdentifier))){var sid=(SecurityIdentifier)rule.IdentityReference;if(rule.AccessControlType==AccessControlType.Allow&&sid.IsWellKnown(WellKnownSidType.BuiltinUsersSid)){if(!rule.IsInherited||(rule.FileSystemRights&FileSystemRights.ReadAndExecute)!=FileSystemRights.ReadAndExecute||(rule.FileSystemRights&unsafeRights)!=0)return 3;users=true;}}return users?0:4;}\n}`;
 const compilable=program.replace('var root=args[0],child=args[1],file=args[2]','string root=args[0],child=args[1],file=args[2]').replace('return owner.IsWellKnown(WellKnownSidType.LocalSystemSid)||owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);','return true;').replaceAll('acl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));','').replace('fileAcl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));','');
 await writeFile(helper,compilable,'utf8');
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),built=spawnSync(csc,['/nologo','/target:exe',`/out:${exe}`,helper],{encoding:'utf8',windowsHide:true});
 assert.equal(built.status,0,built.stderr||built.stdout);
 const result=spawnSync(exe,[root,child,file],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr||result.stdout||`ACL helper exit ${result.status}`);
});
