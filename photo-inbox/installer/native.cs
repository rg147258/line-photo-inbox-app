using System;
using System.Threading.Tasks;
using System.IO;
using System.IO.Compression;
using System.IO.Pipes;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Windows.Forms;
using System.Drawing;
using System.Net;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

interface IManagedDesktopProcess {
 string ExecutablePath{get;}
 bool HasExited{get;}
 void Kill();
}
interface IManagedDesktopProcessSource {
 IEnumerable<IManagedDesktopProcess> Processes();
 void RequestGracefulExit();
 void ClearGracefulExitRequest();
 void Delay(int milliseconds);
}
sealed class WindowsManagedDesktopProcess:IManagedDesktopProcess {
 readonly Process process;
 internal WindowsManagedDesktopProcess(Process value){process=value;}
 public string ExecutablePath{get{try{
#if D_DRIVE
  return Native.Independent.ProcessLocation(process.MainModule.FileName);
#else
  return process.MainModule.FileName;
#endif
 }catch{return "";}}}
 public bool HasExited{get{try{return process.HasExited;}catch{return true;}}}
 public void Kill(){process.Kill();}
}
sealed class WindowsManagedDesktopProcessSource:IManagedDesktopProcessSource {
 internal const string StopPipe="LINEPhotoInbox.DesktopStop.v1";
 internal WindowsManagedDesktopProcessSource(string unused){}
 public IEnumerable<IManagedDesktopProcess> Processes(){
  foreach(string name in new[]{"electron","node","cloudflared"})foreach(Process process in Process.GetProcessesByName(name))yield return new WindowsManagedDesktopProcess(process);
 }
 public void RequestGracefulExit(){try{using(var pipe=new NamedPipeClientStream(".",StopPipe,PipeDirection.Out,PipeOptions.None)){pipe.Connect(500);using(var writer=new StreamWriter(pipe,new UTF8Encoding(false),128,true)){writer.NewLine="\n";writer.WriteLine("QUIT");writer.Flush();}}}catch(IOException){}catch(System.TimeoutException){}catch(UnauthorizedAccessException){}}
 public void ClearGracefulExitRequest(){}
 public void Delay(int milliseconds){Thread.Sleep(milliseconds);}
}
static class ManagedDesktopShutdown {
 internal static bool IsOwnedExecutable(string install,string executable){
  if(String.IsNullOrEmpty(executable))return false;
  string full,versions;try{full=Path.GetFullPath(executable);versions=Path.GetFullPath(Path.Combine(install,"versions")).TrimEnd(Path.DirectorySeparatorChar);}catch{return false;}
  if(!full.StartsWith(versions+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))return false;
  string relative=full.Substring(versions.Length+1);string[] parts=relative.Split(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar);
  if(parts.Length<2||!System.Text.RegularExpressions.Regex.IsMatch(parts[0],@"^\d+\.\d+\.\d+(?:\.pending)?$"))return false;
  string name=Path.GetFileName(full);return name.Equals("electron.exe",StringComparison.OrdinalIgnoreCase)||name.Equals("node.exe",StringComparison.OrdinalIgnoreCase)||name.Equals("cloudflared.exe",StringComparison.OrdinalIgnoreCase);
 }
 static List<IManagedDesktopProcess> Running(string install,IManagedDesktopProcessSource source){return source.Processes().Where(p=>!p.HasExited&&IsOwnedExecutable(install,p.ExecutablePath)).ToList();}
 internal static void EnsureStopped(string install,IManagedDesktopProcessSource source,int gracefulChecks=50,int forcedChecks=50){
  var running=Running(install,source);if(running.Count==0){source.ClearGracefulExitRequest();return;}
  source.RequestGracefulExit();try{
   for(int i=0;i<gracefulChecks&&Running(install,source).Count>0;i++)source.Delay(100);
   running=Running(install,source);foreach(var process in running)try{process.Kill();}catch{}
   for(int i=0;i<forcedChecks&&Running(install,source).Count>0;i++)source.Delay(100);
   if(Running(install,source).Count>0)throw new Exception("DESKTOP_STILL_RUNNING");
  }finally{source.ClearGracefulExitRequest();}
 }
}

interface IInstallHealthProbe {
 bool ServiceExists();
 bool PayloadValid(string payload);
 bool FileExists(string path);
 bool RegistryValid(string version,string install);
 bool ShortcutsValid(bool desktopShortcut);
}
sealed class InstallHealthReport {
 internal readonly List<string> Missing=new List<string>();
 internal bool Healthy{get{return Missing.Count==0;}}
}
static class InstallHealth {
 internal static InstallHealthReport Assess(string version,string payload,string install,bool desktopShortcut,IInstallHealthProbe probe){
  var report=new InstallHealthReport();
  if(!probe.ServiceExists())report.Missing.Add("service");
  if(!probe.PayloadValid(payload))report.Missing.Add("payload");
  if(!probe.FileExists(Path.Combine(install,"ServiceHost.exe")))report.Missing.Add("service-host");
  if(!probe.ShortcutsValid(desktopShortcut))report.Missing.Add("shortcut");
  if(!probe.RegistryValid(version,install))report.Missing.Add("registry");
  return report;
 }
}
sealed class WindowsInstallHealthProbe:IInstallHealthProbe {
 public bool ServiceExists(){return Native.ServiceExists();}
 public bool PayloadValid(string payload){try{Native.RejectReparse(payload);Native.VerifyPayload(payload);return true;}catch{return false;}}
 public bool FileExists(string path){return File.Exists(path);}
 public bool RegistryValid(string version,string install){try{using(var key=Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Native.Name)){return key!=null&&String.Equals(Convert.ToString(key.GetValue("DisplayVersion","")),version,StringComparison.Ordinal)&&String.Equals(Convert.ToString(key.GetValue("InstallLocation","")),install,StringComparison.OrdinalIgnoreCase);}}catch{return false;}}
 public bool ShortcutsValid(bool desktopShortcut){string menu=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),Native.Name,"LINE 拍照收件小幫手.lnk"),desktop=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk");return File.Exists(menu)&&(!desktopShortcut||File.Exists(desktop));}
}

// Built with the Windows .NET Framework compiler. No script host or execution policy is used.
static partial class Native {
 internal const string IndependentKey=@"SOFTWARE\LINEPhotoInbox.Independent";
 internal static string LaunchPath(string file){
#if D_DRIVE
  return Independent.Bound(file);
#else
  return file;
#endif
 }
 static void LayoutGate(){
#if D_DRIVE
  Independent.Enter(Args!=null&&Args.Length==0&&!Path.GetFileName(Application.ExecutablePath).Equals("Uninstall.exe",StringComparison.OrdinalIgnoreCase));
#else
  using(var other=Registry.LocalMachine.OpenSubKey(IndependentKey))
   if(other!=null)throw new Exception("INSTALL_D_OTHER_PACKAGE");
#endif
 }
 internal const string Name="LINEPhotoInbox";
 internal const string AutoStartTaskName="LINEPhotoInbox Desktop AutoStart";
#if D_DRIVE
 internal static string Install=Independent.App,Root=Independent.Data;
#else
 internal static string Install=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Name);
 internal static string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),Name);
#endif
 internal static string RequestedInstall=Install;
 internal static JavaScriptSerializer Json=new JavaScriptSerializer();
 internal static string[] Args;
 internal static string Version="@VERSION@";
 internal static bool RootTrusted=false;
 // Only an installation record successfully saved in this process can pin a
 // retry before the first config exists (for example, a refused sleep change).
 internal static string RecordedThisRun=null;
 internal static string Stage="ENTRY";
 internal static bool CanLog(){
#if D_DRIVE
  return Independent.CanLog();
#else
  return RootTrusted;
#endif
 }
 internal static void Mark(string stage){Stage=stage;try{if(stageChanged!=null)stageChanged(stage);}catch(InvalidOperationException){}try{if(CanLog())File.AppendAllText(Path.Combine(Root,"installer-status.txt"),DateTime.UtcNow.ToString("o")+" STAGE_"+stage+Environment.NewLine);}catch{}}
 internal static void Diagnose(Exception error){if(!CanLog())return;for(int i=0;error!=null&&i<6;i++,error=error.InnerException){try{var win=error as System.ComponentModel.Win32Exception;File.AppendAllText(Path.Combine(Root,"installer-status.txt"),"DIAGNOSTIC stage="+Stage+" type="+error.GetType().FullName+" hresult=0x"+error.HResult.ToString("X8")+(win==null?"":" win32="+win.NativeErrorCode)+Environment.NewLine);}catch{}try{var frames=new StackTrace(error,false).GetFrames();if(frames!=null){var names=new List<string>();foreach(var frame in frames){var method=frame.GetMethod();if(method!=null)names.Add((method.DeclaringType==null?"GeneratedMethod":method.DeclaringType.FullName)+"."+method.Name);}File.AppendAllText(Path.Combine(Root,"installer-status.txt"),"METHODS "+String.Join(",",names)+Environment.NewLine);}}catch{}}}
 internal static Dictionary<string,object> Read(string f){return Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(f));}
 internal static string Value(Dictionary<string,object> d,string k,string fallback=""){return d.ContainsKey(k)?Convert.ToString(d[k]):fallback;}
 internal static bool Flag(Dictionary<string,object>d,string k,bool fallback){return d.ContainsKey(k)?Convert.ToBoolean(d[k]):fallback;}
 internal static string Arg(string key){string result=Args.FirstOrDefault(a=>a.StartsWith(key+"=",StringComparison.OrdinalIgnoreCase));return result==null?null:result.Substring(key.Length+1);}
 internal static bool Has(string key){return Args.Any(a=>a.Equals(key,StringComparison.OrdinalIgnoreCase));}
 internal static string AutoStartCommand(string[] args){foreach(string command in new[]{"--auto-start-status","--auto-start-enable","--auto-start-disable"})if(args.Any(a=>a.Equals(command,StringComparison.OrdinalIgnoreCase)))return command;return null;}
 internal static string AutoStartFailureCode(string command){if(command=="--auto-start-status")return "AUTO_START_STATUS_FAILED";if(command=="--auto-start-enable")return "AUTO_START_ENABLE_FAILED";return "AUTO_START_DISABLE_FAILED";}
 internal static int RunSilentAutoStartCommand(string command,Func<int> work,Action<string> report){try{return work();}catch{report(AutoStartFailureCode(command));return 1;}}
 internal static void ReportAutoStartFailure(string code){try{if(CanLog())File.AppendAllText(Path.Combine(Root,"installer-status.txt"),DateTime.UtcNow.ToString("o")+" "+code+Environment.NewLine);}catch{}Console.Error.WriteLine(code);}
 internal static void Save(string f,object d){
#if D_DRIVE
  Independent.StampTransaction(f,d);
#endif
  string temp=f+"."+Guid.NewGuid().ToString("N")+".pending";File.WriteAllText(temp,Json.Serialize(d),new UTF8Encoding(false));if(File.Exists(f))File.Replace(temp,f,Path.GetFileName(f)=="active.json"?f+".previous":null);else File.Move(temp,f);}
 internal static Dictionary<string,object> ReadActive(){AssertInstallAncestors(Install);string f=Path.Combine(Install,"active.json");Dictionary<string,object> active;try{active=Read(f);}catch{active=Read(f+".previous");}string version=Value(active,"version"),payload=Value(active,"payload");if(!System.Text.RegularExpressions.Regex.IsMatch(version,@"^\d+\.\d+\.\d+$")||Path.GetFullPath(payload)!=Path.Combine(Install,"versions",version))throw new Exception("ACTIVE_CONTEXT_INVALID");RejectReparse(Install);RejectReparse(Path.Combine(Install,"versions"));if(Directory.Exists(payload))RejectReparse(payload);else if(File.Exists(payload))throw new Exception("ACTIVE_CONTEXT_INVALID");return active;}
 internal static bool HasActive(){return File.Exists(Path.Combine(Install,"active.json"))||File.Exists(Path.Combine(Install,"active.json.previous"));}
 internal static void RejectDowngrade(string installed,string candidate){
  if(!System.Text.RegularExpressions.Regex.IsMatch(installed,@"^[0-9]+\.[0-9]+\.[0-9]+\z")||!System.Text.RegularExpressions.Regex.IsMatch(candidate,@"^[0-9]+\.[0-9]+\.[0-9]+\z"))throw new Exception("ACTIVE_CONTEXT_INVALID");
  string[] current=installed.Split('.'),incoming=candidate.Split('.');
  for(int i=0;i<3;i++){
   string left=incoming[i].TrimStart('0'),right=current[i].TrimStart('0');
   int comparison=left.Length==right.Length?String.CompareOrdinal(left,right):left.Length.CompareTo(right.Length);
   if(comparison<0)throw new Exception("INSTALL_DOWNGRADE_BLOCKED");
   if(comparison>0)return;
  }
 }
 internal static void CheckSetupVersion(){if(HasActive())RejectDowngrade(Value(ReadActive(),"version"),Version);}
 static bool IsReleaseSetupName(string filename){return System.Text.RegularExpressions.Regex.IsMatch(filename,@"^LINEPhotoInbox-[0-9]+\.[0-9]+\.[0-9]+-Setup\.exe\z");}
 internal static int RunReleaseSetup(string root,string filename,string expectedHash){
  if(!IsReleaseSetupName(filename)||
     !System.Text.RegularExpressions.Regex.IsMatch(expectedHash,@"^[0-9a-f]{64}\z"))throw new Exception("RELEASE_SETUP_ARGUMENT_INVALID");
  string directory=Path.Combine(root,"release-download"),setup=Path.Combine(directory,filename),lease=Path.Combine(directory,"installing.lock");
  RejectReparse(directory);
  var guard=new FileStream(lease,FileMode.CreateNew,FileAccess.Write,FileShare.None);
  try{
   RejectReparse(setup);
   var start=new ProcessStartInfo(setup,"/S"){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=directory};
   Process child;
   // 鎖住已核對的檔案，直到 Windows 啟動該份安裝包。
   using(var file=new FileStream(setup,FileMode.Open,FileAccess.Read,FileShare.Read)){
    if(HashStream(file)!=expectedHash)throw new Exception("RELEASE_SETUP_HASH_MISMATCH");
    child=Process.Start(start);
   }
   using(child){if(child==null)throw new Exception("RELEASE_SETUP_START_FAILED");child.WaitForExit();return child.ExitCode;}
  }finally{
   try{File.Delete(setup);}finally{
    guard.Dispose();
    File.Delete(lease);
    Directory.Delete(directory);
   }
  }
 }
 internal static void CleanReleaseSetupAfterUninstall(UninstallResult result){
  string directory=Path.Combine(Root,"release-download");
  if(!Directory.Exists(directory))return;
  try{
   RejectReparse(directory);
   string lease=Path.Combine(directory,"installing.lock");
   if(File.Exists(lease)){RejectReparse(lease);File.Delete(lease);}
   foreach(string file in Directory.GetFiles(directory)){
    string name=Path.GetFileName(file);
    if(name=="setup.part"||IsReleaseSetupName(name)){RejectReparse(file);File.Delete(file);}
   }
   if(!Directory.EnumerateFileSystemEntries(directory).Any())Directory.Delete(directory);
  }catch{result.Notes.Add("下載更新暫存檔仍被占用或無法安全清除");}
 }
 internal static string CredentialError(string secret,string token){if(String.IsNullOrWhiteSpace(secret)||String.IsNullOrWhiteSpace(token))return "請填妥 Channel secret 與 Channel access token。";if(!System.Text.RegularExpressions.Regex.IsMatch(secret,@"\A[0-9a-fA-F]{32}\z"))return "Channel secret 應為 32 碼十六進位字元（0–9、a–f）。";if(!System.Text.RegularExpressions.Regex.IsMatch(token,@"\A[A-Za-z0-9._~+/\-]+=*\z"))return "Channel access token 格式不正確，請貼上完整 token，勿含空白或換行。";return "";}
 internal static Dictionary<string,object> ReadCredentials(){var bytes=ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(Root,"credentials.bin")),null,DataProtectionScope.LocalMachine);var credentials=Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(bytes));if(CredentialError(Value(credentials,"secret"),Value(credentials,"token"))!="")throw new Exception("CREDENTIALS_UNAVAILABLE");return credentials;}
 internal static bool CredentialsUsable(){try{ReadCredentials();return true;}catch{return false;}}
 internal static void ProtectCredentials(string secret,string token){if(CredentialError(secret,token)!="")throw new Exception("CREDENTIALS_REQUIRED");var credentials=new Dictionary<string,object>{{"secret",secret},{"token",token}};var protectedBytes=ProtectedData.Protect(Encoding.UTF8.GetBytes(Json.Serialize(credentials)),null,DataProtectionScope.LocalMachine);File.WriteAllBytes(Path.Combine(Root,"credentials.bin"),protectedBytes);}
 internal static Dictionary<string,object> ReadRetainedConfig(){var c=Read(Path.Combine(Root,"config.json"));if(Value(c,"appData")!=Path.Combine(Root,"data"))throw new Exception("RETAINED_CONFIG_INVALID");string destination=Value(c,"destination");if(!Path.IsPathRooted(destination)||destination.Length>128)throw new Exception("RETAINED_CONFIG_INVALID");AssertReceiptLocation(destination);return c;}
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,SetLastError=true)]
 static extern bool MoveFileEx(string existing,string replacement,int flags);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,SetLastError=true)]
 static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string file,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,SetLastError=true)]
 static extern uint GetFinalPathNameByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,StringBuilder path,uint size,uint flags);
 internal static bool Within(string child,string parent){string full=Path.GetFullPath(child).TrimEnd(Path.DirectorySeparatorChar),scope=Path.GetFullPath(parent).TrimEnd(Path.DirectorySeparatorChar);return full.Equals(scope,StringComparison.OrdinalIgnoreCase)||full.StartsWith(scope+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase);}
 internal static string NormalizePendingPath(string path){if(path==null)return "";string value=path;if(value.StartsWith(@"\??\UNC\",StringComparison.OrdinalIgnoreCase))value=@"\\"+value.Substring(8);else if(value.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase))value=@"\\"+value.Substring(8);else if(value.StartsWith(@"\??\",StringComparison.OrdinalIgnoreCase)||value.StartsWith(@"\\?\",StringComparison.OrdinalIgnoreCase))value=value.Substring(4);try{value=Path.GetFullPath(value);}catch{return path;}return value.TrimEnd('\\','/');}
 internal static string[] FilterPendingDeletes(string[] entries,string installRoot){if(entries==null||entries.Length==0)return new string[0];string root=NormalizePendingPath(installRoot);if(String.IsNullOrEmpty(root))return entries.ToArray();var kept=new List<string>();for(int i=0;i<entries.Length;i+=2){string source=entries[i];if(i+1>=entries.Length){kept.Add(source);break;}string target=entries[i+1],normalized=NormalizePendingPath(source);bool ownDelete=target!=null&&target.Length==0&&(normalized.Equals(root,StringComparison.OrdinalIgnoreCase)||normalized.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase));if(!ownDelete){kept.Add(source);kept.Add(target);}}return kept.ToArray();}
 internal static void ClearPendingInstallDeletes(){
#if D_DRIVE
  // D uses a unique retired file. Never cancel machine-wide pending entries.
  Independent.Verify();
#else
  const string sessionManager=@"SYSTEM\CurrentControlSet\Control\Session Manager",valueName="PendingFileRenameOperations";using(var key=Registry.LocalMachine.OpenSubKey(sessionManager,true)){if(key==null)return;var entries=key.GetValue(valueName,null,RegistryValueOptions.DoNotExpandEnvironmentNames) as string[];if(entries==null)return;var filtered=FilterPendingDeletes(entries,Install);if(entries.SequenceEqual(filtered))return;if(filtered.Length==0)key.DeleteValue(valueName,false);else key.SetValue(valueName,filtered,RegistryValueKind.MultiString);}
#endif
 }
 internal static string ResolvedLocation(string destination){string existing=Path.GetFullPath(destination);var suffix=new Stack<string>();while(!Directory.Exists(existing)){if(File.Exists(existing))throw new Exception("DESTINATION_NOT_DIRECTORY");string parent=Path.GetDirectoryName(existing);if(String.IsNullOrEmpty(parent)||parent==existing)throw new Exception("DESTINATION_RESOLUTION_FAILED");suffix.Push(Path.GetFileName(existing));existing=parent;}using(var handle=CreateFile(existing,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)){if(handle.IsInvalid)throw new Exception("DESTINATION_RESOLUTION_FAILED");var value=new StringBuilder(32768);uint length=GetFinalPathNameByHandle(handle,value,32768,0);if(length==0||length>=32768)throw new Exception("DESTINATION_RESOLUTION_FAILED");existing=value.ToString();if(existing.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase))existing=@"\\"+existing.Substring(8);else if(existing.StartsWith(@"\\?\"))existing=existing.Substring(4);}foreach(string part in suffix)existing=Path.Combine(existing,part);return existing;}
 internal static void AssertReceiptLocation(string destination){try{if(!Path.IsPathRooted(destination))throw new Exception("DESTINATION_INVALID");string physical=ResolvedLocation(destination);
#if D_DRIVE
  Independent.CheckReceipt(destination,physical);
#endif
  if(Within(destination,Install)||Within(physical,Install)||Within(Install,physical))throw new Exception("DESTINATION_INSIDE_INSTALL");if(Within(destination,Root)||Within(physical,Root)||Within(Root,physical))throw new Exception("DESTINATION_INSIDE_INTERNAL_DATA");}catch(Exception e){if(e is ArgumentException||e is NotSupportedException||e is PathTooLongException)throw new Exception("DESTINATION_PATH_INVALID",e);throw;}}
 static string HashStream(Stream stream){using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
 internal static string HashFile(string file){using(var stream=File.OpenRead(file))return HashStream(stream);}
 internal static bool Overlap(string a,string b){return Within(a,b)||Within(b,a);}
 internal static void AssertInstallLocation(string location,string destination){
  if(!Path.IsPathRooted(location)||location.Split('\\','/').Contains(".."))throw new Exception("INSTALL_LOCATION_INVALID");
  string program=ResolvedLocation(location),data=ResolvedLocation(Root);
#if D_DRIVE
  if(!String.Equals(program,Independent.App,StringComparison.OrdinalIgnoreCase)||!String.Equals(data,Independent.Data,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_D_PATH");
  if(!String.IsNullOrEmpty(destination))AssertReceiptLocation(destination);
#endif
  if(Overlap(program,data))throw new Exception("INSTALL_OVERLAPS_DATA");
  if(!String.IsNullOrEmpty(destination)&&Overlap(program,ResolvedLocation(destination)))throw new Exception("INSTALL_OVERLAPS_RECEIPTS");
 }
 internal static string RiskReason(string location){
  string full=Path.GetFullPath(location),physical=ResolvedLocation(full);var reasons=new List<string>();
  if(full.StartsWith(@"\\")||physical.StartsWith(@"\\"))reasons.Add("網路／UNC／NAS 位置在開機時可能無法連線");
  try{var type=new DriveInfo(Path.GetPathRoot(physical)).DriveType;if(type==DriveType.Removable)reasons.Add("隨身碟或記憶卡可能未接上");else if(type==DriveType.Network)reasons.Add("網路磁碟在開機時可能無法存取");else if(type!=DriveType.Fixed)reasons.Add("此磁碟類型的開機可用性無法確認");}catch{reasons.Add("無法確認磁碟在開機時是否可用");}
  foreach(string env in new[]{"OneDrive","OneDriveConsumer","OneDriveCommercial"}){string sync=Environment.GetEnvironmentVariable(env);if(!String.IsNullOrEmpty(sync)&&(Overlap(full,sync)||Overlap(physical,sync))){reasons.Add("OneDrive 同步位置可能尚未登入或同步");break;}}
  string[] parts=(full+"\\"+physical).Split('\\','/');if(parts.Any(p=>p.IndexOf("OneDrive",StringComparison.OrdinalIgnoreCase)>=0||p.Equals("Dropbox",StringComparison.OrdinalIgnoreCase)||p.Equals("Google Drive",StringComparison.OrdinalIgnoreCase)||p.Equals("iCloudDrive",StringComparison.OrdinalIgnoreCase)))reasons.Add("同步資料夾可能尚未就緒或變更檔案");
  return String.Join("；",reasons.Distinct().ToArray());
 }
 internal static string FriendlyLocationError(Exception e){
  if((e.Message=="INSTALL_D_SYSTEM"||e.Message=="INSTALL_DATA_UNSAFE")&&e.InnerException!=null&&
     e.InnerException.Message=="INSTALL_ANCESTOR_UNSAFE"&&Object.Equals(e.InnerException.Data["root"],true)&&
     Object.Equals(e.InnerException.Data["childControl"],true))
   return (e.Message=="INSTALL_D_SYSTEM"?"Windows 系統磁碟":"固定設定位置所在磁碟")+"的根目錄允許其他帳號刪除子項目或變更安全設定。以管理員執行或換程式磁碟仍無法保護安裝。已停止，請勿放寬權限。";
  if(e.Message=="INSTALL_D_OTHER_PACKAGE")return "本機已有 D 槽獨立模式登記。請使用相符的 D 槽專用安裝包。";
  if(e.Message=="INSTALL_D_MOUNT"||e.Message=="INSTALL_D_ENTRY"||e.Message=="INSTALL_D_DETACHED")return "無法確認原 D 槽的受保護入口，已停止。請保留現況，勿自行設定連結。";
  if(e.Message=="INSTALL_D_SYSTEM")return "無法確認 Windows 系統位置的安全性。請聯絡管理員或使用受管理的測試電腦，請勿放寬磁碟權限。";
  if(e.Message=="INSTALL_D_OCCUPIED"||e.Message=="INSTALL_D_CONFLICT")return "偵測到既有安裝、保留資料或同名目錄。未接管或搬移，請先確認原有資料。";
  if(e.Message=="INSTALL_D_TASK"||e.Message=="INSTALL_D_SERVICE"||e.Message=="INSTALL_D_HOST")return "原 D 槽的服務或登入排程無法核對，已停止。請保留原登記，勿手動替換程式。";
  if(e.Message=="INSTALL_D_SHORTCUT"||e.Message=="INSTALL_D_UNINSTALL")return "原 D 槽的捷徑或移除登記不符，已停止。請勿改用其他捷徑。";
  if(e.Message=="INSTALL_D_DATABASE"||e.Message=="INSTALL_D_RECOVERY")return "無法核對收件位置，或有更新尚待還原。請保留安裝與收件資料。";
  if(e.Message=="INSTALL_D_UNOWNED"||e.Message=="INSTALL_D_CLEANUP")return "專用目錄中有無法確認或無法清理的資料。請保留現況，勿刪除資料夾。";
  if(e.Message.StartsWith("INSTALL_D_"))return "D 槽獨立模式無法確認原磁碟、目錄或登記，已停止。請確認原磁碟連線，勿用其他磁碟替代。";
#if D_DRIVE
  if(e.Message=="INSTALL_ANCESTOR_UNSAFE"||e.Message=="INSTALL_DATA_UNSAFE")return "D 槽或專用目錄未通過安全檢查，無法繼續。請聯絡管理員，請勿放寬權限。";
#endif
  if(e.Message=="INSTALL_DATA_UNSAFE")return "無法確認固定設定資料夾的安全性。換程式磁碟無法解決，請使用受管理的電腦或聯絡管理員。未完成安裝。";
  if(e.Message=="INSTALL_PERMISSIONS_UNSAFE")return "已有資料夾的保護條件不符，精靈不會變更其權限。請改選安全位置。";
  if(e.Message=="INSTALL_FOLDER_OCCUPIED")return "這個位置已有同名資料夾，為保護原有檔案，請改選其他位置。";
  if(e.Message=="INSTALL_PARENT_MISSING")return "請選擇現有的上層資料夾。精靈會建立小幫手專用資料夾。";
  if(e.Message=="INSTALL_DOWNGRADE_BLOCKED")return "這個安裝包比目前安裝的版本舊，已停止安裝。請使用同版修復包或較新的安裝包。";
  if(e.Message=="INSTALL_OVERLAPS_DATA"||e.Message=="INSTALL_OVERLAPS_RECEIPTS"||e.Message=="DESTINATION_INSIDE_INSTALL"||e.Message=="DESTINATION_INSIDE_INTERNAL_DATA")return "此位置與程式／收件／設定資料重疊，移除程式可能誤刪資料，請改選分開的資料夾。";
  if(e.Message.Contains("RESOLUTION")||e.Message=="INSTALL_LOCATION_CHANGED")return "無法確認資料是否重疊，或原安裝連結已變更。請檢查位置後重試；目前尚未完成。";
  if(e.Message=="INSTALL_ANCESTOR_UNSAFE")return (e.Data["root"] is bool&&(bool)e.Data["root"]?"磁碟根目錄權限不安全。請改選其他安全磁碟，或請管理員檢查根目錄權限。":"上層資料夾權限不安全。請改選其他安全位置，或請管理員檢查父資料夾權限。");
  if(e.Message=="INSTALL_RESERVED_NAME_OCCUPIED"||e.Message=="INSTALL_VERSION_NAME_OCCUPIED")return "所選資料夾已有同名程式檔或版本資料夾，為避免覆寫您的資料，本次尚未完成。請改選另一個專用資料夾。";
  return "位置或權限檢查未完成，請確認資料夾可存取且可設定必要權限後重試。";
 }
 internal static bool SystemSid(SecurityIdentifier sid){return sid.IsWellKnown(WellKnownSidType.LocalSystemSid)||sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid)||sid.Value=="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";}
 internal static void AssertInstallAncestors(string location){
  CheckPhysicalParents(ResolvedLocation(location),Directory.Exists,path=>new DirectoryInfo(path).GetAccessControl(),VerifiedNtfsRoot);
 }
 internal static Exception UnsafeParent(string path){
  var error=new Exception("INSTALL_ANCESTOR_UNSAFE");
  error.Data["root"]=String.Equals(path,Path.GetPathRoot(path),StringComparison.OrdinalIgnoreCase);
  return error;
 }
 internal static void RequireDacl(FileSystemSecurity security){
  if(new RawSecurityDescriptor(security.GetSecurityDescriptorBinaryForm(),0).DiscretionaryAcl==null)
   throw new Exception("INSTALL_PERMISSIONS_UNSAFE");
 }
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,ExactSpelling=true)]
 static extern bool GetVolumeNameForVolumeMountPointW(string path,StringBuilder volume,int length);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,ExactSpelling=true)]
 static extern bool GetVolumeInformationByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle handle,IntPtr label,uint size,out uint serial,out uint maxName,out uint flags,StringBuilder fs,uint capacity);
 [System.Runtime.InteropServices.DllImport("advapi32.dll",SetLastError=true)]
 static extern bool GetKernelObjectSecurity(Microsoft.Win32.SafeHandles.SafeFileHandle handle,uint sections,byte[] descriptor,uint length,out uint needed);
 // DELETE on a volume root is not FILE_DELETE_CHILD. Prove the root and bind
 // its owner and DACL to that same open directory before making this distinction.
 internal static bool VerifiedNtfsRoot(string path,DirectorySecurity expected){
  if(path==null||!System.Text.RegularExpressions.Regex.IsMatch(path,@"\A[A-Za-z]:\\\z"))return false;
  try{
   var disk=new DriveInfo(path);
   if(!disk.IsReady||disk.DriveType!=DriveType.Fixed||!String.Equals(disk.DriveFormat,"NTFS",StringComparison.OrdinalIgnoreCase))return false;
   using(var handle=CreateFile(path,0x20080,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)){
    FileIdentityInfo info;
    if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||(info.attributes&0x410)!=0x10||
       (info.indexHigh==0&&info.indexLow==0))return false;
    var fs=new StringBuilder(32);
    uint serial,maxName,flags;
    if(!GetVolumeInformationByHandleW(handle,IntPtr.Zero,0,out serial,out maxName,out flags,fs,(uint)fs.Capacity)||
       serial!=info.volume||!String.Equals(fs.ToString(),"NTFS",StringComparison.OrdinalIgnoreCase))return false;
    var volume=new StringBuilder(128);
    var actual=new StringBuilder(128);
    uint length=GetFinalPathNameByHandle(handle,actual,(uint)actual.Capacity,1);
    if(length==0||length>=actual.Capacity||!GetVolumeNameForVolumeMountPointW(path,volume,volume.Capacity)||
       !String.Equals(volume.ToString(),actual.ToString(),StringComparison.OrdinalIgnoreCase)||
       !System.Text.RegularExpressions.Regex.IsMatch(actual.ToString(),@"\A\\\\\?\\Volume\{[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\}\\\z"))return false;
    uint needed;
    const uint ownerAndDacl=5;
    GetKernelObjectSecurity(handle,ownerAndDacl,null,0,out needed);
    if(needed==0||needed>131072)return false;
    var buffer=new byte[needed];
    if(!GetKernelObjectSecurity(handle,ownerAndDacl,buffer,(uint)buffer.Length,out needed))return false;
    var raw=new RawSecurityDescriptor(buffer,0);
    if(raw.DiscretionaryAcl==null)return false;
    foreach(GenericAce ace in raw.DiscretionaryAcl)
     if(ace.AceType!=AceType.AccessAllowed&&ace.AceType!=AceType.AccessDenied)return false;
    // DirectoryInfo normalizes ACE ordering. Use the same representation on both sides.
    var live=new DirectorySecurity();
    const AccessControlSections parts=AccessControlSections.Owner|AccessControlSections.Access;
    live.SetSecurityDescriptorBinaryForm(buffer,parts);
    return live.GetSecurityDescriptorSddlForm(parts)==expected.GetSecurityDescriptorSddlForm(parts);
   }
  }catch{return false;}
 }
 internal static void CheckPhysicalParents(string physical,Func<string,bool> exists,Func<string,DirectorySecurity> readAcl,Func<string,DirectorySecurity,bool> proveRoot=null){
  string current=Path.GetDirectoryName(physical);
  // A user may choose several not-yet-created directory components. Inspect the
  // nearest existing ancestor first; inspect the newly created chain again once
  // creation is complete, rather than treating a missing suffix as an ACL result.
  while(!String.IsNullOrEmpty(current)&&!exists(current)){if(File.Exists(current))throw new Exception("INSTALL_LOCATION_INVALID");string parent=Path.GetDirectoryName(current.TrimEnd(Path.DirectorySeparatorChar));if(parent==current)throw new Exception("DESTINATION_RESOLUTION_FAILED");current=parent;}
  while(!String.IsNullOrEmpty(current)){
   var acl=readAcl(current);RequireDacl(acl);if(!SystemSid((SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier))))throw UnsafeParent(current);
   bool deleteSelf=false;
   foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
    if(rule.AccessControlType!=AccessControlType.Allow||(rule.PropagationFlags&PropagationFlags.InheritOnly)!=0||SystemSid((SecurityIdentifier)rule.IdentityReference))continue;
    const FileSystemRights control=FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership;
    if((rule.FileSystemRights&control)!=0||((int)rule.FileSystemRights&0x10000000)!=0){
     var error=UnsafeParent(current);error.Data["childControl"]=true;throw error;
    }
    if((rule.FileSystemRights&FileSystemRights.Delete)!=0)deleteSelf=true;
   }
   if(deleteSelf&&(current!=Path.GetPathRoot(current)||proveRoot==null||!proveRoot(current,acl)))throw UnsafeParent(current);
   string parent=Path.GetDirectoryName(current.TrimEnd(Path.DirectorySeparatorChar));if(parent==current)break;current=parent;
  }
 }
 // A scheduled service runs as SYSTEM. A writable parent can invalidate the
 // protection of a child, even if that child has a protected DACL.
 internal static readonly string DefaultProgram=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Name);
 internal static bool ExistingDirectory(string path){
  FileAttributes attributes;
  try{attributes=File.GetAttributes(path);}
  catch(DirectoryNotFoundException){return false;}
  catch(FileNotFoundException){return false;}
  if((attributes&FileAttributes.ReparsePoint)!=0)throw new Exception("INSTALL_LOCATION_CHANGED");
  if((attributes&FileAttributes.Directory)==0)throw new Exception("INSTALL_LOCATION_INVALID");
  return true;
 }
 [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
 struct FileIdentityInfo{
  internal uint attributes,creationLow,creationHigh,accessLow,accessHigh,writeLow,writeHigh;
  internal uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;
 }
 [System.Runtime.InteropServices.DllImport("kernel32.dll",SetLastError=true)]
 static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,out FileIdentityInfo info);
 // Keep identity checks local to this process. A freshly created directory
 // acquires an identity on its first readback. Never persist machine IDs.
 static readonly Dictionary<string,string> observed=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
 internal static void CheckIdentity(Dictionary<string,string> prior,string path,string id){
  string expected;
  if(prior.TryGetValue(path,out expected)&&expected!=id)throw new Exception("INSTALL_LOCATION_CHANGED");
  if(id!=null)prior[path]=id;
 }
 static void ObserveDirectory(string path,bool exists){
  string id=null;
  if(exists){
   using(var handle=CreateFile(path,0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)){
    FileIdentityInfo info;
    if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||(info.attributes&0x410)!=0x10||(info.indexHigh==0&&info.indexLow==0))
     throw new Exception("INSTALL_LOCATION_CHANGED");
    id=info.volume+":"+info.indexHigh+":"+info.indexLow+":"+info.creationHigh+":"+info.creationLow;
   }
  }
  lock(observed)CheckIdentity(observed,path,id);
 }
 internal static string DirectPath(string path){
  if(String.IsNullOrWhiteSpace(path)||!Path.IsPathRooted(path)||
     (!path.StartsWith(@"\\")&&(path.Length<3||path[1]!=':'||(path[2]!='\\'&&path[2]!='/'))))throw new Exception("INSTALL_LOCATION_INVALID");
  string full=Path.GetFullPath(path);
  if(full.Length<=Path.GetPathRoot(full).Length||path.StartsWith(@"\\?\")||path.StartsWith(@"\\.\")||
     path.Substring(Math.Min(2,path.Length)).Contains(":")||path.Split('\\','/').Any(p=>p.EndsWith(".")||p.EndsWith(" ")))
   throw new Exception("INSTALL_LOCATION_INVALID");
  full=full.TrimEnd('\\');
  var chain=new Stack<string>();
  for(string dir=full;!String.IsNullOrEmpty(dir);dir=Path.GetDirectoryName(dir))chain.Push(dir);
  while(chain.Count>0){
   var part=chain.Pop();
   bool exists=ExistingDirectory(part);
   ObserveDirectory(part,exists);
   if(!exists)break;
  }
  if(!String.Equals(full,ResolvedLocation(full),StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_CHANGED");
  AssertInstallAncestors(full);
  return full;
 }
 internal static void CheckProgram(string location,string destination,bool registered){
  string full=DirectPath(location);
  AssertInstallLocation(full,destination);
#if D_DRIVE
  Independent.ProgramChoice(full,registered);
#else
  if(!ExistingDirectory(full)){
   if(!ExistingDirectory(Path.GetDirectoryName(full)))throw new Exception("INSTALL_PARENT_MISSING");
   return;
  }
  if(!registered&&!PendingCleanupOnly(full))throw new Exception("INSTALL_FOLDER_OCCUPIED");
  AssertRestricted(full);
#endif
 }
 // A fully cleared installation can leave ONLY its running, renamed
 // uninstaller until reboot. Never adopt an empty or merely writable folder.
 internal static bool PendingCleanupOnly(string dir){
  AssertRestricted(dir);
  string[] entries=Directory.GetFileSystemEntries(dir);
  if(entries.Length==0)return false;
  foreach(string path in entries){
   if(!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(path),@"\A\.uninstall-cleaning-[0-9a-f]{32}\.exe\z"))return false;
   RejectReparse(path);
   if(!File.Exists(path)||!TrustedOwner(new FileInfo(path).GetAccessControl()))return false;
  }
  ValidateOwnedTree(dir);return true;
 }
 internal static void CheckPrivateAcl(DirectorySecurity acl){
  if(!TrustedOwner(acl)||!acl.AreAccessRulesProtected)throw new Exception("INSTALL_DATA_UNSAFE");
  var needed=new HashSet<string>{"S-1-5-18","S-1-5-32-544"};
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
   string id=rule.IdentityReference.Value;
   if(rule.AccessControlType!=AccessControlType.Allow||(id!="S-1-5-18"&&id!="S-1-5-32-544"))throw new Exception("INSTALL_DATA_UNSAFE");
   if((rule.FileSystemRights&FileSystemRights.FullControl)==FileSystemRights.FullControl&&
      rule.InheritanceFlags==(InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit)&&rule.PropagationFlags==PropagationFlags.None)needed.Remove(id);
  }
  if(needed.Count!=0)throw new Exception("INSTALL_DATA_UNSAFE");
 }
 internal static bool CheckData(){
  try{
#if !D_DRIVE
   // An inaccessible pre-existing data folder must not mask an unsafe parent.
   CheckPhysicalParents(Path.GetFullPath(Root),Directory.Exists,path=>new DirectoryInfo(path).GetAccessControl(),VerifiedNtfsRoot);
#endif
   DirectPath(Root);
   if(!ExistingDirectory(Root))return false;
   CheckPrivateAcl(new DirectoryInfo(Root).GetAccessControl());
   CheckPrivateEntries(Root,false);
   if(!File.Exists(Path.Combine(Root,"install-location.json"))&&!File.Exists(Path.Combine(Root,"config.json"))&&
      !File.Exists(Path.Combine(Root,".inbox-directory")))throw new Exception("INSTALL_DATA_UNSAFE");
   return true;
  }catch(Exception error){RootTrusted=false;throw new Exception("INSTALL_DATA_UNSAFE",error);}
 }
 internal static void CheckPrivateEntries(string dir,bool recursive){
   foreach(string entry in Directory.GetFileSystemEntries(dir)){
    RejectReparse(entry);
    if(!Directory.Exists(entry))AssertSingleFile(entry);
    FileSystemSecurity acl=Directory.Exists(entry)?(FileSystemSecurity)new DirectoryInfo(entry).GetAccessControl():new FileInfo(entry).GetAccessControl();
    RequireDacl(acl);if(!TrustedOwner(acl))throw new Exception("INSTALL_DATA_UNSAFE");
    foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
     if(rule.AccessControlType==AccessControlType.Allow&&rule.IdentityReference.Value!="S-1-5-18"&&rule.IdentityReference.Value!="S-1-5-32-544")
      throw new Exception("INSTALL_DATA_UNSAFE");
    }
    if(recursive&&Directory.Exists(entry))CheckPrivateEntries(entry,true);
   }
 }
 internal static void CheckBeforeCommit(){
#if D_DRIVE
  Independent.Verify();
#endif
  if(!CheckData())throw new Exception("INSTALL_DATA_UNSAFE");
  if(!String.Equals(DirectPath(RequestedInstall),Install,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_CHANGED");
  AssertInstallPermissions();
 }
 internal static DirectorySecurity PrivateAcl(){
  var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);
  acl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));
  foreach(var sid in new[]{WellKnownSidType.LocalSystemSid,WellKnownSidType.BuiltinAdministratorsSid})
   acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid,null),FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  return acl;
 }
 [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
 struct SecurityAttributes {internal int length;internal IntPtr descriptor;internal int inherit;}
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
 static extern bool CreateDirectoryW(string path,ref SecurityAttributes attributes);
 // Create with the final descriptor in a single call. A concurrent creator
 // must cause a failure, never an ACL rewrite of the other party's directory.
 static void CreateProtected(string path,DirectorySecurity acl){
  DirectPath(path);
  string parent=Path.GetDirectoryName(path);
  if(!ExistingDirectory(parent))throw new Exception("INSTALL_PARENT_MISSING");
  var descriptor=acl.GetSecurityDescriptorBinaryForm();
  var pin=System.Runtime.InteropServices.GCHandle.Alloc(descriptor,System.Runtime.InteropServices.GCHandleType.Pinned);
  try{
   var attributes=new SecurityAttributes{length=System.Runtime.InteropServices.Marshal.SizeOf(typeof(SecurityAttributes)),descriptor=pin.AddrOfPinnedObject()};
   if(!CreateDirectoryW(path,ref attributes)){
    int code=System.Runtime.InteropServices.Marshal.GetLastWin32Error();
    throw new Exception(code==183||code==80?"INSTALL_FOLDER_OCCUPIED":"INSTALL_CREATION_FAILED");
   }
  }finally{pin.Free();}
  DirectPath(path);AssertRestricted(path);
 }
 internal static string FirstSafeCandidate(IEnumerable<string> candidates,string current,Func<string,bool> approve){
  foreach(string path in candidates){
   if(String.Equals(current,path,StringComparison.OrdinalIgnoreCase))continue;
   try{if(approve(path))return path;}catch(Exception){ /* Unverifiable candidates are never recommended. */ }
  }
  return null;
 }
 static IEnumerable<string> ProgramCandidates(){
  yield return DefaultProgram;
  yield return DefaultProgram+"-App";
  foreach(var drive in DriveInfo.GetDrives()){
   bool usable=false;
   try{usable=drive.DriveType==DriveType.Fixed&&drive.IsReady&&drive.DriveFormat=="NTFS";}catch(IOException){}catch(UnauthorizedAccessException){}
   if(usable)yield return Path.Combine(drive.Name,Name);
  }
 }
 internal static string SuggestProgram(string current,string receipts){
  CheckData();
  return FirstSafeCandidate(ProgramCandidates(),current,path=>{
   var drive=new DriveInfo(Path.GetPathRoot(path));
   if(drive.DriveType!=DriveType.Fixed||drive.DriveFormat!="NTFS"||RiskReason(path)!="")return false;
   CheckProgram(path,receipts,false);
   return true;
  });
 }
 internal static void AssertRestricted(string dir){
  var acl=new DirectoryInfo(dir).GetAccessControl();RequireDacl(acl);if(!TrustedOwner(acl)||!acl.AreAccessRulesProtected)throw new Exception("INSTALL_PERMISSIONS_UNSAFE");
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){if(rule.AccessControlType!=AccessControlType.Allow)continue;var sid=(SecurityIdentifier)rule.IdentityReference;var writable=FileSystemRights.Write|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles;if((rule.FileSystemRights&writable)!=0&&!sid.IsWellKnown(WellKnownSidType.LocalSystemSid)&&!sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid))throw new Exception("INSTALL_PERMISSIONS_UNSAFE");}
 }
 internal static void InheritInstallPermissions(string entry){
  RejectReparse(entry);FileSystemSecurity security;bool directory=Directory.Exists(entry);if(directory)security=new DirectoryInfo(entry).GetAccessControl();else security=new FileInfo(entry).GetAccessControl();if(!TrustedOwner(security))throw new Exception("INSTALL_OWNER_UNTRUSTED");
  security.SetAccessRuleProtection(false,false);if(directory)new DirectoryInfo(entry).SetAccessControl((DirectorySecurity)security);else new FileInfo(entry).SetAccessControl((FileSecurity)security);
  if(directory)security=new DirectoryInfo(entry).GetAccessControl();else security=new FileInfo(entry).GetAccessControl();foreach(FileSystemAccessRule rule in security.GetAccessRules(true,false,typeof(SecurityIdentifier)))security.RemoveAccessRuleSpecific(rule);
  if(directory){new DirectoryInfo(entry).SetAccessControl((DirectorySecurity)security);foreach(string child in Directory.GetFileSystemEntries(entry))InheritInstallPermissions(child);}else new FileInfo(entry).SetAccessControl((FileSecurity)security);
 }
 internal static void AssertInstallPermissions(){
  AssertRestricted(Install);var acl=new DirectoryInfo(Install).GetAccessControl();bool usersReadExecute=false;
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,false,typeof(SecurityIdentifier))){var sid=(SecurityIdentifier)rule.IdentityReference;if(rule.AccessControlType==AccessControlType.Allow&&sid.IsWellKnown(WellKnownSidType.BuiltinUsersSid)&&(rule.FileSystemRights&FileSystemRights.ReadAndExecute)==FileSystemRights.ReadAndExecute&&(rule.InheritanceFlags&(InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit))==(InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit))usersReadExecute=true;}
  if(!usersReadExecute)throw new Exception("INSTALL_PERMISSIONS_UNSAFE");
 }
 static void AssertSingleFile(string path){
  using(var handle=CreateFile(path,0,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
   FileIdentityInfo info;
   if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||info.links!=1||(info.attributes&0x410)!=0)
    throw new Exception("INSTALL_LOCATION_CHANGED");
  }
 }
 internal static void ValidateOwnedTree(string dir){
  foreach(string item in Directory.GetFileSystemEntries(dir)){
   RejectReparse(item);
   if(String.Equals(dir,Install,StringComparison.OrdinalIgnoreCase)&&
      !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(item),@"\A(?:versions|active\.json(?:\.previous)?|Uninstall\.exe|ServiceHost\.exe|\.uninstall-cleaning-[0-9a-f]{32}\.exe)\z",System.Text.RegularExpressions.RegexOptions.IgnoreCase))
    throw new Exception("INSTALL_FOLDER_OCCUPIED");
   bool folder=Directory.Exists(item);
   if(!folder)AssertSingleFile(item);
   FileSystemSecurity acl=folder?(FileSystemSecurity)new DirectoryInfo(item).GetAccessControl():new FileInfo(item).GetAccessControl();
   RequireDacl(acl);if(!TrustedOwner(acl))throw new Exception("INSTALL_OWNER_UNTRUSTED");
   foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
    if(rule.AccessControlType!=AccessControlType.Allow||SystemSid((SecurityIdentifier)rule.IdentityReference))continue;
    if((rule.FileSystemRights&(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership))!=0)
     throw new Exception("INSTALL_PERMISSIONS_UNSAFE");
   }
   if(folder){
    if(String.Equals(dir,Install,StringComparison.OrdinalIgnoreCase)&&!String.Equals(Path.GetFileName(item),"versions",StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_FOLDER_OCCUPIED");
    if(String.Equals(dir,Path.Combine(Install,"versions"),StringComparison.OrdinalIgnoreCase)){
     string version=System.Text.RegularExpressions.Regex.Replace(Path.GetFileName(item),@"\.(pending|repair-backup)$","");
     if(!ManagedVersion(version))throw new Exception("INSTALL_VERSION_NAME_OCCUPIED");
    }
    ValidateOwnedTree(item);
   }
  }
 }
 internal static void RestrictInstallRoot(){
  DirectPath(Install);AssertRestricted(Install);
  ValidateOwnedTree(Install);
  var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);acl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));
  foreach(var sid in new[]{WellKnownSidType.LocalSystemSid,WellKnownSidType.BuiltinAdministratorsSid})acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid,null),FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),FileSystemRights.ReadAndExecute,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  new DirectoryInfo(Install).SetAccessControl(acl);foreach(string entry in Directory.GetFileSystemEntries(Install))InheritInstallPermissions(entry);AssertInstallPermissions();AssertInstallAncestors(Install);
 }
 internal static void RememberPayload(string version){
  string file=Path.Combine(Root,"install-location.json");var record=Read(file);var versions=new List<string>();if(record.ContainsKey("managedVersions"))foreach(object value in (System.Collections.IEnumerable)record["managedVersions"])versions.Add(Convert.ToString(value));if(!versions.Contains(version))versions.Add(version);record["managedVersions"]=versions;Save(file,record);
 }
 internal static bool ManagedVersion(string version){string file=Path.Combine(Root,"install-location.json");if(!File.Exists(file))return false;var record=Read(file);if(!record.ContainsKey("managedVersions"))return false;foreach(object value in (System.Collections.IEnumerable)record["managedVersions"])if(Convert.ToString(value)==version)return true;return false;}
 internal static bool LoadInstallLocation(){
  LayoutGate();
  if(!CheckData())return false;
  string file=Path.Combine(Root,"install-location.json");if(!File.Exists(file)){
#if D_DRIVE
   // Only a verified, empty layout may re-enter first setup. Never auto-migrate.
   Independent.ExpectUnconfigured();
   return false;
#else
   // Upgrade the earlier fixed-Program-Files installation only from protected,
   // owned metadata. Never interpret arbitrary selected folders as old installs.
   if(!File.Exists(Path.Combine(Install,"active.json"))||!File.Exists(Path.Combine(Root,"config.json")))return false;
   DirectPath(Install);AssertRestricted(Root);var security=new DirectoryInfo(Install).GetAccessControl();if(!TrustedOwner(security))throw new Exception("INSTALL_OWNER_UNTRUSTED");
   foreach(FileSystemAccessRule rule in security.GetAccessRules(true,true,typeof(SecurityIdentifier))){var sid=(SecurityIdentifier)rule.IdentityReference;if(rule.AccessControlType==AccessControlType.Allow&&(rule.FileSystemRights&(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership))!=0&&!sid.IsWellKnown(WellKnownSidType.LocalSystemSid)&&!sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid)&&!sid.Value.Equals("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"))throw new Exception("INSTALL_PERMISSIONS_UNSAFE");}
   var current=ReadActive();var managed=new List<string>{Value(current,"version")};string previousFile=Path.Combine(Install,"active.json.previous");if(File.Exists(previousFile)){var previous=Read(previousFile);string v=Value(previous,"version");if(System.Text.RegularExpressions.Regex.IsMatch(v,@"^\d+\.\d+\.\d+$")&&Value(previous,"payload")==Path.Combine(Install,"versions",v)&&!managed.Contains(v))managed.Add(v);}
   RequestedInstall=Install;Save(file,new Dictionary<string,object>{{"selected",RequestedInstall},{"physical",ResolvedLocation(Install)},{"managedVersions",managed},{"migratedFixedLocation",true}});
#endif
  }
  AssertRestricted(Root);RejectReparse(file);var record=Read(file);
#if D_DRIVE
  Independent.CheckTransaction(record);
#endif
  string selected=Value(record,"selected"),physical=Value(record,"physical");
#if D_DRIVE
  Independent.CheckProgramRecord(selected,physical);
#endif
  if(!Path.IsPathRooted(selected)||!Path.IsPathRooted(physical)||!String.Equals(ResolvedLocation(selected),physical,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_CHANGED");
  CheckProgram(selected,"",true);
  RequestedInstall=selected;Install=physical;return true;
 }
 internal static void SelectInstallLocation(Dictionary<string,object> c,bool registered){
  string selected=Value(c,"installLocation",RequestedInstall);
  if(registered&&!String.Equals(Path.GetFullPath(selected),RequestedInstall,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_ALREADY_REGISTERED");
  CheckProgram(selected,Value(c,"destination"),registered);
  AssertInstallLocation(selected,Value(c,"destination"));string risk=RiskReason(selected);
  if(risk!=""&&!Flag(c,"riskAcknowledged",false))throw new Exception("INSTALL_RISK_CONFIRMATION_REQUIRED");
  RequestedInstall=Path.GetFullPath(selected);Install=ResolvedLocation(selected);AssertInstallAncestors(Install);
  if(!registered){foreach(string reserved in new[]{"active.json","active.json.previous","ServiceHost.exe","Uninstall.exe","versions"})if(File.Exists(Path.Combine(Install,reserved))||Directory.Exists(Path.Combine(Install,reserved)))throw new Exception("INSTALL_RESERVED_NAME_OCCUPIED");}
  if(!ExistingDirectory(Install)){
   var fresh=PrivateAcl();
   fresh.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),FileSystemRights.ReadAndExecute,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
   CreateProtected(Install,fresh);
  }
#if D_DRIVE
  else Independent.ProgramChoice(Install,registered);
#else
  else if(!registered&&!PendingCleanupOnly(Install))throw new Exception("INSTALL_FOLDER_OCCUPIED");
#endif
  RestrictInstallRoot();
  CheckBeforeCommit();
  c["installLocation"]=RequestedInstall;c["physicalInstallLocation"]=Install;
  string recordFile=Path.Combine(Root,"install-location.json");var record=File.Exists(recordFile)?Read(recordFile):new Dictionary<string,object>();record["selected"]=RequestedInstall;record["physical"]=Install;Save(recordFile,record);RecordedThisRun=RequestedInstall;
 }
 internal static void PathEvidence(string input,string output){
  if(!Ci()||input==null)throw new Exception("CI_EVIDENCE_REQUIRES_CI");var c=Read(input);var results=new List<Dictionary<string,object>>();
  foreach(object value in (System.Collections.IEnumerable)c["cases"]){var item=(Dictionary<string,object>)value;string location=Value(item,"installLocation"),destination=Value(item,"destination");var row=new Dictionary<string,object>{{"id",Value(item,"id")},{"installLocation",location},{"destination",destination}};
   try{AssertInstallLocation(location,destination);row["physicalInstallLocation"]=ResolvedLocation(location);row["risk"]=RiskReason(location);row["overlapAllowed"]=true;if(Flag(item,"checkAncestors",false)){AssertInstallAncestors(location);row["ancestorPermissionsReadback"]=true;}if(Flag(item,"restrict",false)){AssertInstallAncestors(location);string physical=ResolvedLocation(location);CreateProtected(physical,PrivateAcl());AssertRestricted(physical);AssertInstallAncestors(location);row["permissionsReadback"]=true;}}
   catch(Exception error){row["overlapAllowed"]=false;row["error"]=error.Message;row["message"]=FriendlyLocationError(error);}results.Add(row);
  }
  Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output)));Save(output,results);
 }
 internal static void CopyTree(string source,string target,ref long bytes){RejectReparse(source);Directory.CreateDirectory(target);foreach(string entry in Directory.GetFileSystemEntries(source)){RejectReparse(entry);string to=Path.Combine(target,Path.GetFileName(entry));if(Directory.Exists(entry))CopyTree(entry,to,ref bytes);else{bytes+=new FileInfo(entry).Length;if(bytes>1073741824L)throw new Exception("SNAPSHOT_LIMIT_EXCEEDED");File.Copy(entry,to,true);if(HashFile(entry)!=HashFile(to))throw new Exception("SNAPSHOT_HASH_MISMATCH");}}}
 internal static string Snapshot(){string backup=Path.Combine(Root,"rollback-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(backup);long bytes=0;string data=Path.Combine(Root,"data");if(Directory.Exists(data))CopyTree(data,Path.Combine(backup,"data"),ref bytes);foreach(string name in new[]{"config.json","credentials.bin","initialized","management.token"}){string from=Path.Combine(Root,name);if(File.Exists(from)){File.Copy(from,Path.Combine(backup,name));if(HashFile(from)!=HashFile(Path.Combine(backup,name)))throw new Exception("SNAPSHOT_HASH_MISMATCH");}}
#if D_DRIVE
   Independent.SealBackup(backup);
#else
   Save(Path.Combine(backup,"complete.json"),new Dictionary<string,object>{{"ready",true}});
#endif
   return backup;}
 internal static void RestoreSnapshot(string backup){if(!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(backup),"^rollback-[a-f0-9]{32}$")||Path.GetDirectoryName(Path.GetFullPath(backup))!=Root)throw new Exception("SNAPSHOT_PATH_INVALID");RejectReparse(backup);if(!Flag(Read(Path.Combine(backup,"complete.json")),"ready",false))throw new Exception("SNAPSHOT_NOT_COMPLETE");
#if D_DRIVE
  Independent.ValidateBackup(backup);
  RestoreOwnedData(Root,backup,Independent.Verify);
#else
  RestoreOwnedData(Root,backup,()=>{});
#endif
 }
 internal static void RestoreOwnedData(string root,string backup,Action validate){
  string live=Path.Combine(root,"data"),preserved=Path.Combine(root,"failed-"+Guid.NewGuid().ToString("N"));validate();Directory.CreateDirectory(preserved);if(Directory.Exists(live)){RejectReparse(live);Directory.Move(live,Path.Combine(preserved,"data"));}validate();long bytes=0;if(Directory.Exists(Path.Combine(backup,"data")))CopyTree(Path.Combine(backup,"data"),live,ref bytes);foreach(string name in new[]{"config.json","credentials.bin","initialized","management.token"}){validate();string from=Path.Combine(backup,name),to=Path.Combine(root,name);if(File.Exists(to))File.Copy(to,Path.Combine(preserved,name));if(File.Exists(from))File.Copy(from,to,true);else if(File.Exists(to))File.Delete(to);}}
 internal static void RemoveVersionDirectory(string directory){
#if D_DRIVE
  Independent.Verify();
  string version=System.Text.RegularExpressions.Regex.Replace(Path.GetFileName(directory),@"\.(pending|repair-backup)$","");
  if(Path.GetDirectoryName(directory)!=Path.Combine(Install,"versions")||!ManagedVersion(version))
   throw new Exception("INSTALL_D_UNOWNED");
  ValidateOwnedTree(directory);Independent.CheckPayload(directory);
  Independent.Verify();
#endif
  Directory.Delete(directory,true);
 }
 internal static void CleanInitialFailure(string payload){if(ServiceExists())Run("sc.exe","delete "+Name);foreach(string name in new[]{"active.json","active.json.previous","Uninstall.exe"}){string f=Path.Combine(Install,name);if(File.Exists(f))File.Delete(f);}Registry.LocalMachine.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Name,false);if(Directory.Exists(payload)){RejectReparse(payload);RemoveVersionDirectory(payload);}}
 internal static bool RecoverTransaction(){
#if D_DRIVE
  Independent.Verify();
#endif
  string journal=Path.Combine(Root,"transaction.json");if(!File.Exists(journal))return false;Mark("TRANSACTION_RECOVERING");
  var tx=Read(journal);string next=Value(tx,"newVersion"),payload=Value(tx,"newPayload"),backup=Value(tx,"backup"),phase=Value(tx,"phase"),repairBackup=Value(tx,"repairBackup");bool repair=Flag(tx,"repair",false);
  if(phase!="prepared"&&phase!="snapshot-ready")throw new Exception("TRANSACTION_PHASE_INVALID");
  if(!System.Text.RegularExpressions.Regex.IsMatch(next,@"^\d+\.\d+\.\d+$")||payload!=Path.Combine(Install,"versions",next))throw new Exception("TRANSACTION_PATH_INVALID");
  if(Directory.Exists(payload))RejectReparse(payload);if(repair&&repairBackup!=payload+".repair-backup")throw new Exception("REPAIR_BACKUP_PATH_INVALID");if(repair&&Directory.Exists(repairBackup))RejectReparse(repairBackup);
  Dictionary<string,object> old=null;if(tx.ContainsKey("oldActive")&&tx["oldActive"]!=null)old=(Dictionary<string,object>)tx["oldActive"];
  string v=old==null?"":Value(old,"version"),oldPayload=old==null?"":Value(old,"payload");
  if(old!=null){if(!System.Text.RegularExpressions.Regex.IsMatch(v,@"^\d+\.\d+\.\d+$")||oldPayload!=Path.Combine(Install,"versions",v)||(!repair&&oldPayload==payload)||(repair&&oldPayload!=payload))throw new Exception("TRANSACTION_OLD_PATH_INVALID");if(Directory.Exists(oldPayload))RejectReparse(oldPayload);if(phase=="snapshot-ready"&&backup=="")throw new Exception("SNAPSHOT_REQUIRED");}
#if D_DRIVE
  Independent.CheckTransaction(tx);
  if((old==null||phase=="prepared")&&backup!="")throw new Exception("INSTALL_D_RECOVERY");
  if(old!=null&&phase=="snapshot-ready"){
   Independent.ValidateBackup(backup);
   VerifyPayload(repair&&Directory.Exists(repairBackup)?repairBackup:oldPayload);
  }
#endif
  Stop();if(phase=="snapshot-ready"&&backup!="")RestoreSnapshot(backup);
  if(old!=null){
   if(repair&&Directory.Exists(repairBackup)){if(Directory.Exists(payload)){RejectReparse(payload);RemoveVersionDirectory(payload);}Directory.Move(repairBackup,payload);}
   Save(Path.Combine(Install,"active.json"),old);Save(Path.Combine(Install,"active.json.previous"),old);File.Copy(Path.Combine(oldPayload,"ServiceHost.exe"),Path.Combine(Install,"ServiceHost.exe"),true);
   var c=Read(Path.Combine(Root,"config.json"));
#if D_DRIVE
   Independent.Verify();AssertReceiptLocation(Value(c,"destination"));
   if(phase=="snapshot-ready")Independent.RestoreCommands(backup,oldPayload,v,Flag(c,"desktopShortcut",true));
#endif
   EnsureServiceRegistered();Start();if(!Healthy(v,Convert.ToInt32(c.ContainsKey("port")?c["port"]:18947)))throw new Exception("ROLLBACK_HEALTH_FAILED");
   if(!repair&&phase=="snapshot-ready"&&Directory.Exists(payload))RemoveVersionDirectory(payload);
   using(var key=Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Name,true)){if(key!=null)key.SetValue("DisplayVersion",v);}
   Save(Path.Combine(Root,"update-result.json"),new Dictionary<string,object>{{"fromVersion",v},{"toVersion",next},{"version",v},{"status","rolled_back"}});
  }else{if(phase=="snapshot-ready")CleanInitialFailure(payload);Save(Path.Combine(Root,"pending-initial.json"),new Dictionary<string,object>{{"version",next}});}
  File.Delete(journal);Mark("TRANSACTION_RECOVERED");return true;
 }
 internal static void RejectReparse(string entry){if((File.GetAttributes(entry)&FileAttributes.ReparsePoint)!=0)throw new Exception("REPARSE_POINT_REJECTED");}
 internal static bool TrustedOwner(FileSystemSecurity security){var owner=(SecurityIdentifier)security.GetOwner(typeof(SecurityIdentifier));return owner.IsWellKnown(WellKnownSidType.LocalSystemSid)||owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);}
 internal static void Restrict(string dir){
  if(!String.Equals(dir,Root,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_DATA_UNSAFE");
  if(!CheckData()){
   CreateProtected(Root,PrivateAcl());
   CheckPrivateAcl(new DirectoryInfo(Root).GetAccessControl());
   using(File.Open(Path.Combine(Root,".inbox-directory"),FileMode.CreateNew,FileAccess.Write,FileShare.None)){}
  }
  if(!CheckData())throw new Exception("INSTALL_DATA_UNSAFE");
  CheckPrivateEntries(Root,true);RootTrusted=true;
 }
 internal static int Run(string exe,string arguments,bool must=true){
#if D_DRIVE
  Independent.Verify();exe=Independent.SystemTool(exe);
#endif
  var p=Process.Start(new ProcessStartInfo(exe,arguments){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8});
  p.StandardOutput.ReadToEnd();p.StandardError.ReadToEnd();if(!p.WaitForExit(60000))throw new Exception("PROCESS_TIMEOUT");if(must&&p.ExitCode!=0)throw new Exception("PROCESS_FAILED");return p.ExitCode;
 }
 internal static string Capture(string exe,string arguments){
#if D_DRIVE
  Independent.Verify();exe=Path.IsPathRooted(exe)?LaunchPath(exe):Independent.SystemTool(exe);
#endif
  var p=Process.Start(new ProcessStartInfo(exe,arguments){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8});string s=p.StandardOutput.ReadToEnd();p.StandardError.ReadToEnd();p.WaitForExit();if(p.ExitCode!=0)throw new Exception("READBACK_FAILED");return s;
 }
 internal static string Quote(string s){return "\""+System.Text.RegularExpressions.Regex.Replace(s,@"(\\*)""","$1$1\\\"")+new string('\\',s.Reverse().TakeWhile(c=>c=='\\').Count())+"\"";}
 internal static bool Ci(){return Environment.GetEnvironmentVariable("GITHUB_ACTIONS")=="true"&&Environment.GetEnvironmentVariable("PHOTO_INBOX_CI")=="1";}
 internal static string AutoStartHost(){string host=LaunchPath(Path.Combine(Install,"ServiceHost.exe"));if(!Path.IsPathRooted(host)||host.IndexOfAny(new[]{'\"','\r','\n','\0'})>=0)throw new Exception("AUTO_START_PATH_INVALID");return host;}
 internal static dynamic TaskSchedulerService(){Type type=Type.GetTypeFromProgID("Schedule.Service");if(type==null)throw new Exception("TASK_SCHEDULER_UNAVAILABLE");dynamic service=Activator.CreateInstance(type);service.Connect();return service;}
 internal static bool IsTaskNotFound(Exception error){while(error is System.Reflection.TargetInvocationException&&error.InnerException!=null)error=error.InnerException;return unchecked((uint)error.HResult)==0x80070002U;}
 internal static bool TaskExists(Func<object> getTask){try{return getTask()!=null;}catch(Exception error){if(IsTaskNotFound(error))return false;throw;}}
 internal static bool AutoStartEnabled(){dynamic root=TaskSchedulerService().GetFolder("\\");bool found=TaskExists(()=>root.GetTask(AutoStartTaskName));
#if D_DRIVE
  if(found&&Independent.Registered)Independent.CheckTask(root.GetTask(AutoStartTaskName));
#endif
  return found;}
 internal static bool ReadAutoStartOrDefault(Func<bool> read,out bool enabled){try{enabled=read();return true;}catch{enabled=false;return false;}}
 internal static void SetAutoStart(bool enabled){
#if D_DRIVE
  Independent.Verify();AutoStartEnabled();
#endif
  if(enabled){string user=WindowsIdentity.GetCurrent().Name;if(String.IsNullOrWhiteSpace(user)||user.IndexOfAny(new[]{'\"','\r','\n','\0'})>=0)throw new Exception("AUTO_START_USER_INVALID");dynamic service=TaskSchedulerService(),root=service.GetFolder("\\"),definition=service.NewTask(0);definition.RegistrationInfo.Description="LINE 拍照收件小幫手登入時自動開啟後台";definition.Settings.Enabled=true;definition.Settings.StartWhenAvailable=true;definition.Settings.DisallowStartIfOnBatteries=false;definition.Settings.StopIfGoingOnBatteries=false;definition.Settings.MultipleInstances=2;definition.Principal.UserId=user;definition.Principal.LogonType=3;definition.Principal.RunLevel=1;dynamic trigger=definition.Triggers.Create(9);trigger.UserId=user;trigger.Enabled=true;dynamic action=definition.Actions.Create(0);action.Path=AutoStartHost();action.Arguments="--desktop --auto-start";action.WorkingDirectory=LaunchPath(Install);root.RegisterTaskDefinition(AutoStartTaskName,definition,6,user,null,3,null);}
  else RemoveAutoStartTask();
  if(AutoStartEnabled()!=enabled)throw new Exception("AUTO_START_READBACK_FAILED");
 }
 internal static void RemoveAutoStartTask(){RemoveAutoStartTask(AutoStartEnabled,()=>{dynamic root=TaskSchedulerService().GetFolder("\\");root.DeleteTask(AutoStartTaskName,0);});}
 internal static void RemoveAutoStartTask(Func<bool> enabled,Action remove){if(enabled())remove();if(enabled())throw new Exception("AUTO_START_DELETE_FAILED");}
 internal static void LaunchBackend(){
#if D_DRIVE
  Independent.Verify();
  var child=Process.Start(new ProcessStartInfo(AutoStartHost(),"--desktop"){UseShellExecute=false,WorkingDirectory=LaunchPath(Install)});
  if(child==null)throw new Exception("BACKEND_LAUNCH_FAILED");}
#else
  var child=Process.Start(new ProcessStartInfo(Path.Combine(Install,"ServiceHost.exe"),"--desktop"){UseShellExecute=false,WorkingDirectory=Install});if(child==null)throw new Exception("BACKEND_LAUNCH_FAILED");}
#endif
 internal static void TransactionLock(Action work){var security=new MutexSecurity();security.SetAccessRuleProtection(true,false);foreach(var sid in new[]{WellKnownSidType.LocalSystemSid,WellKnownSidType.BuiltinAdministratorsSid})security.AddAccessRule(new MutexAccessRule(new SecurityIdentifier(sid,null),MutexRights.FullControl,AccessControlType.Allow));bool created;using(var mutex=new Mutex(false,@"Global\LINEPhotoInbox.InstallTransaction",out created,security)){var owner=(SecurityIdentifier)mutex.GetAccessControl().GetOwner(typeof(SecurityIdentifier));if(!owner.IsWellKnown(WellKnownSidType.LocalSystemSid)&&!owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid))throw new Exception("INSTALL_LOCK_OWNER_UNTRUSTED");bool acquired=false;try{try{acquired=mutex.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}if(!acquired)throw new Exception("INSTALL_BUSY");work();}finally{if(acquired)mutex.ReleaseMutex();}}}
 internal static void InstallPayload(string input){TransactionLock(()=>InstallPayloadUnlocked(input));}
 internal static void ReinstallPayload(string secret=null,string token=null){TransactionLock(()=>{if(!LoadInstallLocation())throw new Exception("INSTALL_LOCATION_CHANGED");if(ExistingDirectory(Install))ValidateOwnedTree(Install);CheckPrivateEntries(Root,true);byte[] before=null;bool existed=File.Exists(Path.Combine(Root,"credentials.bin"));if(existed)before=File.ReadAllBytes(Path.Combine(Root,"credentials.bin"));
#if D_DRIVE
   Independent.Prepare(true);Independent.CheckExistingCommands();
   AssertReceiptLocation(Value(ReadRetainedConfig(),"destination"));
#endif
   try{if(secret!=null||token!=null)ProtectCredentials(secret,token);InstallPayloadUnlocked(null);}catch{
#if D_DRIVE
    Independent.Verify();
#endif
    if(existed)File.WriteAllBytes(Path.Combine(Root,"credentials.bin"),before);else if(File.Exists(Path.Combine(Root,"credentials.bin")))File.Delete(Path.Combine(Root,"credentials.bin"));throw;}});}
 internal static void InstallWizard(Dictionary<string,object> configuration,bool replaceRetained,bool disableSleepNow){
  TransactionLock(()=>{
   bool registered=LoadInstallLocation();
   string selected=Value(configuration,"installLocation");
   if(RecordedThisRun!=null&&!registered)throw new Exception("INSTALL_LOCATION_CHANGED");
   if(registered&&!String.Equals(RequestedInstall,selected,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_CHANGED");
   CheckProgram(selected,Value(configuration,"destination"),registered);
   if(replaceRetained&&!registered)throw new Exception("INSTALL_LOCATION_CHANGED");
   if(registered){CheckPrivateEntries(Root,true);if(ExistingDirectory(Install))ValidateOwnedTree(Install);}
   string configFile=Path.Combine(Root,"config.json"),credentialsFile=Path.Combine(Root,"credentials.bin");
   byte[] oldConfig=replaceRetained&&File.Exists(configFile)?File.ReadAllBytes(configFile):null;
   byte[] oldCredentials=replaceRetained&&File.Exists(credentialsFile)?File.ReadAllBytes(credentialsFile):null;
   try{
 #if D_DRIVE
    if(replaceRetained)Independent.Verify();
#endif
    if(replaceRetained){if(oldConfig!=null)File.Delete(configFile);if(oldCredentials!=null)File.Delete(credentialsFile);}
    InstallPayloadUnlocked(null,disableSleepNow,configuration);
   }catch{
#if D_DRIVE
    if(replaceRetained)Independent.Verify();
#endif
    if(replaceRetained&&CheckData()){if(oldConfig!=null)File.WriteAllBytes(configFile,oldConfig);if(oldCredentials!=null)File.WriteAllBytes(credentialsFile,oldCredentials);}
    throw;
   }
  });
 }
 internal static void WriteUninstallerAndRegistration(string payload){string uninstaller=Path.Combine(Install,"Uninstall.exe");File.Copy(Application.ExecutablePath,uninstaller,true);if(HashFile(Application.ExecutablePath)!=HashFile(uninstaller))throw new Exception("UNINSTALLER_HASH_MISMATCH");ClearPendingInstallDeletes();RestrictInstallRoot();RegisterInstalledLayout(payload,uninstaller,Version);}
 internal static void RegisterInstalledLayout(string payload,string uninstaller,string version){
  using(var k=Registry.LocalMachine.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Name)){k.SetValue("DisplayName","LINE 拍照收件小幫手");k.SetValue("DisplayVersion",version);k.SetValue("InstallLocation",Install);k.SetValue("DisplayIcon",LaunchPath(Path.Combine(payload,"app","photo-inbox","assets","app.ico")));k.SetValue("UninstallString",Quote(LaunchPath(uninstaller)));k.SetValue("QuietUninstallString",Quote(LaunchPath(uninstaller))+" /S");k.SetValue("NoModify",1);k.SetValue("NoRepair",1);
#if D_DRIVE
  Independent.CheckUninstallKey(k);
#endif
 }}
 internal static void RepairInstalledVersion(Dictionary<string,object> active,Dictionary<string,object> config){string payload=Value(active,"payload");VerifyPayload(payload);WriteUninstallerAndRegistration(payload);AssertInstallPermissions();Shortcut(payload,Flag(config,"desktopShortcut",true));Save(Path.Combine(Root,"update-result.json"),new Dictionary<string,object>{{"fromVersion",Version},{"toVersion",Version},{"version",Version},{"status","repaired"}});Mark("REPAIR_OK");}
 internal sealed class UninstallResult{internal bool InternalDataRequested;internal readonly List<string> Failures=new List<string>();internal readonly List<string> CompletedSteps=new List<string>();internal readonly List<string> RetainedItems=new List<string>();internal readonly List<string> Notes=new List<string>();}
 internal sealed class UninstallFailure:Exception{internal readonly UninstallResult Result;internal UninstallFailure(string code,UninstallResult result,Exception inner=null):base(code,inner){Result=result;}}
 internal static void CompleteUninstallStep(UninstallResult result,string step,string retainedItem=null){result.CompletedSteps.Add(step);if(retainedItem!=null)result.RetainedItems.Remove(retainedItem);}
 internal static void DeletePayloadForUninstall(string owned,UninstallResult result,Action<string> reject,Action<string> delete){reject(owned);try{delete(owned);}catch(Exception error){if(error is IOException||error is UnauthorizedAccessException)throw new UninstallFailure("PAYLOAD_IN_USE",result,error);throw;}}
 internal static void VerifyUninstallReceiptContext(string destination,string appData,string currentPayload,string database,UninstallResult result,Func<string,bool> exists,Func<string> readDatabaseDestination,Action<string> validate){
  if(appData!=Path.Combine(Root,"data"))throw new Exception("APP_DATA_CONTEXT_INVALID");validate(destination);if(!exists(database))return;string node=Path.Combine(currentPayload,"node.exe");
  if(exists(node)){validate(readDatabaseDestination());CompleteUninstallStep(result,"已用資料庫再次核對收件位置");}else result.Notes.Add("node.exe 已不存在；改以受保護 config.json 的 appData 與 destination 完成收件位置安全核對，未略過路徑檢查");
 }
 internal static UninstallResult Uninstall(bool cleanInternalData){UninstallResult result=null;TransactionLock(()=>result=UninstallUnlocked(cleanInternalData));return result;}
 internal static void RestartManagedService(){TransactionLock(()=>{
  if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))throw new UnauthorizedAccessException();
  AssertRestricted(Root);RootTrusted=true;if(File.Exists(Path.Combine(Root,"transaction.json")))throw new Exception("RESTART_UPDATE_PENDING");
  if(!LoadInstallLocation())throw new Exception("RESTART_INSTALL_CONTEXT_MISSING");AssertRestricted(Install);
  var active=ReadActive();var config=Read(Path.Combine(Root,"config.json"));string version=Value(active,"version");
  if(Value(config,"appData")!=Path.Combine(Root,"data"))throw new Exception("RESTART_DATA_CONTEXT_INVALID");AssertInstallLocation(RequestedInstall,Value(config,"destination"));AssertReceiptLocation(Value(config,"destination"));
  int port=Convert.ToInt32(config.ContainsKey("port")?config["port"]:18947);if(port<1||port>65535)throw new Exception("RESTART_PORT_INVALID");
  if(!ServiceExists())throw new Exception("RESTART_SERVICE_MISSING");string imagePath="";using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+Name)){if(key!=null)imagePath=Convert.ToString(key.GetValue("ImagePath",""));}
  if(!String.Equals(Environment.ExpandEnvironmentVariables(imagePath).Trim(),Quote(AutoStartHost())+" --service",StringComparison.OrdinalIgnoreCase))throw new Exception("RESTART_SERVICE_CONTEXT_INVALID");
  int previousPid=0;try{var before=Read(Path.Combine(Root,"health.json"));previousPid=Convert.ToInt32(before.ContainsKey("pid")?before["pid"]:0);}catch{}
  Mark("SERVICE_RESTART_REQUESTED");try{
   Stop();using(var stopped=new ServiceController(Name)){stopped.Refresh();if(stopped.Status!=ServiceControllerStatus.Stopped)throw new Exception("RESTART_STOP_NOT_CONFIRMED");}
   if(File.Exists(Path.Combine(Root,"transaction.json")))throw new Exception("RESTART_UPDATE_PENDING");
   Start();if(!Healthy(version,port))throw new Exception("RESTART_HEALTH_FAILED");var health=Read(Path.Combine(Root,"health.json"));int pid=Convert.ToInt32(health.ContainsKey("pid")?health["pid"]:0);
   if(pid<=0||pid==previousPid||Value(health,"version")!=version||!Flag(health,"ready",false)||Value(health,"host")!="127.0.0.1")throw new Exception("RESTART_PID_OR_VERSION_INVALID");
   Save(Path.Combine(Root,"restart-result.json"),new Dictionary<string,object>{{"status","success"},{"version",version},{"previousPid",previousPid},{"pid",pid},{"time",DateTime.UtcNow.ToString("o")}});Mark("SERVICE_RESTART_OK");
  }catch(Exception error){string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"RESTART_FAILED";Save(Path.Combine(Root,"restart-result.json"),new Dictionary<string,object>{{"status","failed"},{"version",version},{"code",code},{"time",DateTime.UtcNow.ToString("o")}});throw new Exception(code);}
 });}
 [System.Runtime.InteropServices.DllImport("user32.dll")]static extern bool SetProcessDPIAware();
  [STAThread] static int Main(string[] a){Args=a;string autoStartCommand=AutoStartCommand(a);if(autoStartCommand!=null)return RunSilentAutoStartCommand(autoStartCommand,()=>{
#if D_DRIVE
   Independent.CheckMode(a);
#endif
   bool installed=LoadInstallLocation();
#if D_DRIVE
   Independent.CheckCurrentHost();
   if(!installed||!HasActive())throw new Exception("INSTALL_D_MISSING");
#endif
   if(autoStartCommand=="--auto-start-status")return AutoStartEnabled()?0:2;if(autoStartCommand=="--auto-start-enable"){if(!installed||!HasActive())throw new Exception("AUTO_START_INSTALL_CONTEXT_MISSING");SetAutoStart(true);return 0;}RemoveAutoStartTask();return 0;},ReportAutoStartFailure);try{
#if D_DRIVE
  Independent.CheckMode(a);
  if(Has("--decrypt")||Has("--encrypt")||Has("--import-publish")){
   Independent.Enter(false);Independent.CheckCurrentHost();
   if(!CheckData())throw new Exception("INSTALL_DATA_UNSAFE");
   if(!HasActive())throw new Exception("INSTALL_D_MISSING");
   if(Has("--import-publish")){
    if(a.Length!=3||a[0]!="--import-publish")return 74;
    AssertReceiptLocation(Path.GetDirectoryName(a[1]));AssertReceiptLocation(Path.GetDirectoryName(a[2]));
   }else if(a.Length!=2||!String.Equals(a[1],Path.Combine(Root,"credentials.bin"),StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_D_PATH");
  }
#else
  if(Has("--zip")){ZipFile.CreateFromDirectory(a[1],a[2],CompressionLevel.Optimal,false);return 0;}
  if(Has("--unzip")){ZipFile.ExtractToDirectory(a[1],a[2]);return 0;}
#endif
  if(Has("--decrypt")){var b=ProtectedData.Unprotect(File.ReadAllBytes(a[1]),null,DataProtectionScope.LocalMachine);Console.Write(Encoding.UTF8.GetString(b));return 0;}
  if(a.Length==3&&a[0]=="--import-publish"){
   if(!Path.IsPathRooted(a[1])||!Path.IsPathRooted(a[2]))return 74;
   string source=Path.GetFullPath(a[1]),target=Path.GetFullPath(a[2]),directory=Path.GetDirectoryName(source);
   if(!String.Equals(directory,Path.GetDirectoryName(target),StringComparison.OrdinalIgnoreCase)||
    !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(source),@"^\.[0-9a-f-]{36}-[0-9]+\.part$"))return 74;
   try{RejectReparse(source);RejectReparse(directory);File.Move(source,target);return 0;}
   catch(IOException){return File.Exists(target)||Directory.Exists(target)?73:74;}
   catch{return 74;}
  }
  if(Has("--encrypt")){var b=Encoding.UTF8.GetBytes(Console.In.ReadToEnd());File.WriteAllBytes(a[1],ProtectedData.Protect(b,null,DataProtectionScope.LocalMachine));return 0;}
  if(Has("/CI-PATH-CHECKS")){throw new Exception("CI_PATH_OUTPUT_REQUIRED");}
  if(Arg("/CI-PATH-CHECKS")!=null){if(!Ci())throw new Exception("CI_EVIDENCE_REQUIRES_CI");PathEvidence(Arg("/CONFIG"),Arg("/CI-PATH-CHECKS"));return 0;}
   bool installed=LoadInstallLocation();
#if D_DRIVE
  if(!installed&&a.Length!=0)throw new Exception("INSTALL_D_MISSING");
  if(Has("--desktop")||Has("--service")||Has("--restart")||Has("--independent-profile"))Independent.CheckCurrentHost();
  if(Has("--independent-profile")){
   if(!installed||!HasActive()||a.Length!=1)throw new Exception("INSTALL_D_PROFILE");
   Console.Write(Independent.DesktopProfile());return 0;
  }
  if(Has("--release-setup"))throw new Exception("INSTALL_D_OTHER_PACKAGE");
#endif
  if(a.Length>0&&a[0]=="--release-setup"){
   if(a.Length!=3||!installed||!HasActive()||!String.Equals(Path.GetDirectoryName(Application.ExecutablePath),Value(ReadActive(),"payload"),StringComparison.OrdinalIgnoreCase))throw new Exception("RELEASE_SETUP_CONTEXT_INVALID");
   try{return RunReleaseSetup(Root,a[1],a[2]);}catch(Exception error){Diagnose(error);return 1;}
  }
  if(Has("--restart")){RestartManagedService();return 0;}
  if(Arg("/CI-SHORTCUT-CHECKS")!=null){if(!Ci())throw new Exception("CI_EVIDENCE_REQUIRES_CI");ShortcutEvidence(Arg("/CI-SHORTCUT-CHECKS"));return 0;}
#if D_DRIVE
  if(Has("--desktop")||Has("--service")){
   Independent.CheckServiceImage();Independent.CheckActivePackage();
  }
#endif
  if(Has("--service")){ServiceBase.Run(new Host());return 0;}
  if(Has("--desktop")){var active=ReadActive();string p=Value(active,"payload"),extra="",ciEvidence=Arg("--ci-shortcut-evidence");if(ciEvidence!=null){if(!Ci()||!Flag(Read(Path.Combine(Root,"config.json")),"synthetic",false)||!Path.IsPathRooted(ciEvidence))throw new Exception("CI_EVIDENCE_REQUIRES_CI");extra=" --ci-open-backend-evidence="+Quote(ciEvidence);}
#if D_DRIVE
   if(Has("--auto-start"))extra=" --auto-start";
   var desktopLaunch=new ProcessStartInfo(LaunchPath(Path.Combine(p,"electron","electron.exe")),Quote(LaunchPath(Path.Combine(p,"app","photo-inbox","desktop","main.mjs")))+" --installed-root="+Quote(Root)+extra){UseShellExecute=false,WorkingDirectory=LaunchPath(p)};
   Independent.ScrubLauncher(desktopLaunch);
   if(Process.Start(desktopLaunch)==null)throw new Exception("BACKEND_LAUNCH_FAILED");
#else
   Process.Start(new ProcessStartInfo(Path.Combine(p,"electron","electron.exe"),Quote(Path.Combine(p,"app","photo-inbox","desktop","main.mjs"))+" --installed-root="+Quote(Root)+extra){UseShellExecute=true});
#endif
   return 0;}
   if(Path.GetFileName(Application.ExecutablePath).Equals("Uninstall.exe",StringComparison.OrdinalIgnoreCase)){
    if(Has("/S")){Uninstall(false);return 0;}
    SetProcessDPIAware();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);Application.Run(new UninstallWizard(Arg("/CI-UNINSTALL-EVIDENCE")));return Environment.ExitCode;
   }
  if(Has("/S")){InstallPayload(Arg("/CONFIG"));return 0;}
  SetProcessDPIAware();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
   if(installed&&HasActive()){Application.Run(new UpdateWizard(Arg("/CI-UPDATE-EVIDENCE")));return Environment.ExitCode;}
   if(installed){string reason="";try{ReadRetainedConfig();}catch{reason="保留的設定損壞或讀不到，已改用首次安裝精靈，請重新確認設定。";}if(reason=="")Application.Run(new ReinstallWizard(!CredentialsUsable(),Arg("/CI-REINSTALL-EVIDENCE")));else Application.Run(new Wizard(Arg("/CONFIG"),Arg("/CI-WIZARD-INSTALL")??Arg("/CI-WIZARD-EVIDENCE"),Arg("/CI-WIZARD-INSTALL")!=null,true,reason));return Environment.ExitCode;}
   Application.Run(new Wizard(Arg("/CONFIG"),Arg("/CI-WIZARD-INSTALL")??Arg("/CI-WIZARD-EVIDENCE"),Arg("/CI-WIZARD-INSTALL")!=null));return 0;
 }catch(Exception e){
  Diagnose(e);
  // Fixed error codes only. Never echo a config file, credential or child-process output.
  bool uninstalling=Path.GetFileName(Application.ExecutablePath).Equals("Uninstall.exe",StringComparison.OrdinalIgnoreCase);
  string code=e is UnauthorizedAccessException?(uninstalling?"UNINSTALL_PERMISSION_DENIED":"INSTALL_PERMISSION_DENIED"):e.Message;
  if(!System.Text.RegularExpressions.Regex.IsMatch(code,"^[A-Z_]+$"))code=uninstalling?"UNINSTALL_FAILED":"INSTALL_FAILED";
  string failureEvidence=Arg("/CI-FAILURE-EVIDENCE");if(failureEvidence!=null&&Ci()&&Path.IsPathRooted(failureEvidence)){try{Directory.CreateDirectory(Path.GetDirectoryName(failureEvidence));Save(failureEvidence,new Dictionary<string,object>{{"stage",Stage},{"errorCode",code},{"exitCode",1}});}catch{}}
  try{if(CanLog())File.AppendAllText(Path.Combine(Root,"installer-status.txt"),DateTime.UtcNow.ToString("o")+" "+code+Environment.NewLine);}catch{}
  if(!Has("/S")&&!Has("--restart")&&!Has("--release-setup")&&!Has("--service")&&!Has("--encrypt")&&!Has("--decrypt")&&!Has("--import-publish")&&!Has("--independent-profile"))MessageBox.Show(uninstalling?"移除未完成："+code+"。原圖、浮水印、文字、索引、設定與憑證都還在；請依隨包文件檢查權限、公司原則與儲存位置後重試。":code.StartsWith("INSTALL_")||code.StartsWith("DESTINATION_")?FriendlyLocationError(e):"未完成："+code+"。請依隨包文件檢查安裝權限、公司原則與儲存位置。",Name);
  return 1;
 }}
 internal static bool ServiceExists(){return ServiceController.GetServices().Any(s=>s.ServiceName==Name);}
 internal static void EnsureServiceRegistered(){if(!ServiceExists())Run("sc.exe","create "+Name+" binPath= "+Quote(Quote(AutoStartHost())+" --service")+" start= auto obj= LocalSystem DisplayName= "+Quote("LINE 拍照收件小幫手"));
#if D_DRIVE
  Independent.CheckServiceImage();
#endif
 }
 internal static void Stop(){if(!ServiceExists())return;
#if D_DRIVE
  Independent.CheckServiceImage();
#endif
  using(var s=new ServiceController(Name)){s.Refresh();if(s.Status!=ServiceControllerStatus.Stopped){s.Stop();s.WaitForStatus(ServiceControllerStatus.Stopped,TimeSpan.FromSeconds(45));}}}
 internal static void Start(){
#if D_DRIVE
  Independent.CheckServiceImage();
#endif
  using(var s=new ServiceController(Name)){s.Start();s.WaitForStatus(ServiceControllerStatus.Running,TimeSpan.FromSeconds(30));}}
 internal static bool Healthy(string version,int port){for(int i=0;i<60;i++){try{var result=Read(Path.Combine(Root,"health.json"));if(Value(result,"version")==version&&Flag(result,"ready",false)&&Value(result,"host")=="127.0.0.1"){var req=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:"+port+"/webhook");req.Timeout=1000;try{using(var r=req.GetResponse())return true;}catch(WebException e){var r=e.Response as HttpWebResponse;if(r!=null&&(int)r.StatusCode==404)return true;}}}catch{}Thread.Sleep(500);}return false;}
 internal static void ApplySleepChoice(bool consent,Action<string> change,Func<string> query){
  if(!consent)return;
  bool failed=false;
  try{change("/change standby-timeout-ac 0");change("/change standby-timeout-dc 0");}
  catch(Exception){failed=true;}
  string state="無法讀回插電及電池設定，兩項可能已變更。";
  try{
   var values=System.Text.RegularExpressions.Regex.Matches(query(),@"0x[0-9a-fA-F]{8}");
   if(values.Count>=2){
    uint ac=Convert.ToUInt32(values[values.Count-2].Value,16),dc=Convert.ToUInt32(values[values.Count-1].Value,16);
    if(!failed&&ac==0&&dc==0)return;
    state="插電："+(ac==0?"已關閉":ac+" 秒")+"，電池："+(dc==0?"已關閉":dc+" 秒")+"。";
   }
  }catch(Exception){ /* Keep the unknown state. Never display command output. */ }
  var error=new Exception("SLEEP_POLICY_NOT_APPLIED");
  error.Data["sleepState"]=state;
  throw error;
 }
 internal static void InstallPayloadUnlocked(string input,bool disableSleepNow=false,Dictionary<string,object> wizard=null){
  if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))throw new UnauthorizedAccessException();
  bool registered=LoadInstallLocation();
  if(registered&&!File.Exists(Path.Combine(Root,"transaction.json")))CheckSetupVersion();
  string existingConfig=Path.Combine(Root,"config.json");
  var incoming=wizard??(input==null?null:Read(input));
  var locationConfig=File.Exists(existingConfig)?Read(existingConfig):incoming??new Dictionary<string,object>();
  if(incoming!=null)foreach(string key in new[]{"installLocation","riskAcknowledged","desktopShortcut"})if(incoming.ContainsKey(key))locationConfig[key]=incoming[key];
  CheckProgram(Value(locationConfig,"installLocation",RequestedInstall),Value(locationConfig,"destination"),registered);
#if D_DRIVE
  Independent.Prepare(wizard!=null);Independent.CheckExistingCommands();
#endif
  Restrict(Root);Mark("ROOT_RESTRICTED");
  SelectInstallLocation(locationConfig,registered);Mark("INSTALL_LOCATION_RESTRICTED");
  RecoverTransaction();if(Ci()&&Has("/CI-RECOVER-ONLY"))return;
  CheckSetupVersion();
  string configFile=Path.Combine(Root,"config.json"),activeFile=Path.Combine(Install,"active.json"),pending=Path.Combine(Root,"pending-initial.json"),journal=Path.Combine(Root,"transaction.json");
  bool hasActive=File.Exists(activeFile)||File.Exists(activeFile+".previous");
  bool pendingTrusted=File.Exists(pending)&&Value(Read(pending),"version")==Version;
  if(File.Exists(configFile)&&!hasActive&&!pendingTrusted&&!registered)throw new Exception("PREEXISTING_CONFIG_WITHOUT_INSTALLATION");
  bool initial=!File.Exists(configFile);Dictionary<string,object> c;
  if(initial){Mark("CONFIG_VALIDATING");if(incoming==null)throw new Exception("CONFIG_REQUIRED");c=new Dictionary<string,object>(incoming);c["installLocation"]=RequestedInstall;c["physicalInstallLocation"]=Install;c["riskAcknowledged"]=Flag(locationConfig,"riskAcknowledged",false);Validate(c);
   c["appData"]=Path.Combine(Root,"data");c["version"]=Version;c["allowNetwork"]=!Flag(c,"synthetic",false);c["quickTunnel"]=!Flag(c,"synthetic",false);
   if(Flag(c,"synthetic",false)&&!Ci())throw new Exception("SYNTHETIC_REQUIRES_CI");
   if(Ci()&&!Flag(c,"synthetic",false))throw new Exception("CI_SYNTHETIC_REQUIRED");
   CheckBeforeCommit();Save(pending,new Dictionary<string,object>{{"version",Version}});
    Mark("CREDENTIALS_PROTECTING");ProtectCredentials(Value(c,"secret"),Value(c,"token"));c.Remove("secret");c.Remove("token");
   // Consent is a single wizard action. Never infer it from a file or a previous install.
   c.Remove("disableSleep");
   if(disableSleepNow)Mark("SLEEP_CONFIGURING");
   ApplySleepChoice(disableSleepNow,args=>Run("powercfg.exe",args),()=>Capture("powercfg.exe","/query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE"));
   Save(configFile,c);Mark("CONFIG_SAVED");
   }else{c=Read(configFile);c["installLocation"]=RequestedInstall;c["physicalInstallLocation"]=Install;c["riskAcknowledged"]=Flag(locationConfig,"riskAcknowledged",false);c["desktopShortcut"]=Flag(locationConfig,"desktopShortcut",true);AssertReceiptLocation(Value(c,"destination"));if(!CredentialsUsable())throw new Exception("CREDENTIALS_UNAVAILABLE");Save(configFile,c);}
  if(Value(c,"appData")!=Path.Combine(Root,"data"))throw new Exception("APP_DATA_CONTEXT_INVALID");
  var old=hasActive?ReadActive():null;
  if(old!=null&&Value(old,"version")==Version&&!File.Exists(Path.Combine(Install,"Uninstall.exe"))){RepairInstalledVersion(old,c);return;}
  bool repair=old!=null&&Value(old,"version")==Version;
  if(repair&&InstallHealth.Assess(Version,Value(old,"payload"),Install,Flag(c,"desktopShortcut",true),new WindowsInstallHealthProbe()).Healthy)throw new Exception("VERSION_ALREADY_INSTALLED");
  string payload=Path.Combine(Install,"versions",Version),staging=payload+".pending";
  bool ownedVersion=ManagedVersion(Version);if(!ownedVersion&&(Directory.Exists(staging)||Directory.Exists(payload)||File.Exists(staging)||File.Exists(payload)))throw new Exception("INSTALL_VERSION_NAME_OCCUPIED");
  RememberPayload(Version);
  if(Directory.Exists(staging)){RejectReparse(staging);RemoveVersionDirectory(staging);}Directory.CreateDirectory(staging);
  Mark("PAYLOAD_EXTRACTING");using(var stream=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")){
   if(stream==null)throw new Exception("PAYLOAD_MISSING");using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)){
    foreach(var entry in zip.Entries){var target=Path.GetFullPath(Path.Combine(staging,entry.FullName));if(!target.StartsWith(staging+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("PAYLOAD_PATH_INVALID");if(entry.FullName.EndsWith("/")||entry.FullName.EndsWith("\\")){Directory.CreateDirectory(target);continue;}Directory.CreateDirectory(Path.GetDirectoryName(target));entry.ExtractToFile(target);}
   }
  }
   Mark("PAYLOAD_VERIFYING");VerifyPayload(staging);InheritInstallPermissions(staging);AssertInstallPermissions();Mark("PAYLOAD_VERIFIED");
  if(Ci()&&Has("/CI-INTERRUPT-AFTER-EXTRACT"))Environment.Exit(23);
  string repairBackup=repair?payload+".repair-backup":"";if(repair&&Directory.Exists(repairBackup))throw new Exception("REPAIR_BACKUP_OCCUPIED");bool stopped=false;
  try{
   Save(journal,new Dictionary<string,object>{{"phase","prepared"},{"oldActive",old},{"newVersion",Version},{"newPayload",payload},{"backup",""},{"repair",repair},{"repairBackup",repairBackup}});Mark("TRANSACTION_PREPARED");
    Mark("SERVICE_STOPPING");Stop();stopped=true;ManagedDesktopShutdown.EnsureStopped(Install,new WindowsManagedDesktopProcessSource(Root));string backup="";
   if(Ci()&&Has("/CI-INTERRUPT-AFTER-STOP"))Environment.Exit(25);
   if(old!=null){Mark("SNAPSHOT_CREATING");backup=Snapshot();Mark("SNAPSHOT_READY");}
   Save(journal,new Dictionary<string,object>{{"phase","snapshot-ready"},{"oldActive",old},{"newVersion",Version},{"newPayload",payload},{"backup",backup},{"repair",repair},{"repairBackup",repairBackup}});Mark("TRANSACTION_READY");
   CheckBeforeCommit();Mark("PAYLOAD_ACTIVATING");if(repair&&Directory.Exists(payload)){RejectReparse(payload);Directory.Move(payload,repairBackup);}else if(!repair&&Directory.Exists(payload))throw new Exception("VERSION_ALREADY_INSTALLED");Directory.Move(staging,payload);
   File.Copy(Path.Combine(payload,"ServiceHost.exe"),Path.Combine(Install,"ServiceHost.exe"),true);Save(activeFile,new Dictionary<string,object>{{"version",Version},{"payload",payload}});
   if(Ci()&&Has("/CI-INTERRUPT-AFTER-SWITCH"))Environment.Exit(24);
   CheckBeforeCommit();Mark("SCM_CREATING");EnsureServiceRegistered();
   Mark("SCM_RECOVERY_CONFIGURING");Run("sc.exe","failure "+Name+" reset= 86400 actions= restart/5000/restart/15000/restart/60000");
   if(Ci()&&Has("/CI-FAIL-AFTER-SWITCH"))throw new Exception("CI_UPDATE_FAILURE");
   Mark("SERVICE_STARTING");Start();Mark("SERVICE_STARTED");int port=Convert.ToInt32(c.ContainsKey("port")?c["port"]:18947);if(!Healthy(Version,port))throw new Exception("SERVICE_HEALTH_FAILED");Mark("SERVICE_HEALTHY");
   if(Ci()&&Has("/CI-PAUSE-AFTER-SERVICE-START")){Mark("CI_OBSERVATION_WINDOW");Thread.Sleep(5000);}
   if(Ci()&&Has("/CI-FAIL-AFTER-SERVICE-START")){Stop();File.WriteAllText(Path.Combine(Root,"data","photo-inbox.sqlite"),"CI_SYNTHETIC_INVALID_DATABASE");throw new Exception("CI_DATABASE_UPDATE_FAILURE");}
     WriteUninstallerAndRegistration(payload);
    AssertInstallPermissions();Mark("SHORTCUT_CREATING");Shortcut(payload,Flag(c,"desktopShortcut",true));Save(Path.Combine(Root,"update-result.json"),new Dictionary<string,object>{{"fromVersion",old==null?null:(object)Value(old,"version")},{"toVersion",Version},{"version",Version},{"status","success"}});
   if(File.Exists(pending))File.Delete(pending);File.Delete(journal);if(repair&&Directory.Exists(repairBackup)){try{RejectReparse(repairBackup);RemoveVersionDirectory(repairBackup);}catch{Mark("REPAIR_BACKUP_RETAINED");}}Mark(repair?"REPAIR_OK":"INSTALL_OK");
  }catch(Exception failure){
   Diagnose(failure);Mark("ROLLBACK_STARTING");if(File.Exists(journal))RecoverTransaction();else if(stopped&&old!=null){Start();if(!Healthy(Value(old,"version"),Convert.ToInt32(c.ContainsKey("port")?c["port"]:18947)))throw new Exception("ROLLBACK_HEALTH_FAILED");}else if(old==null)CleanInitialFailure(payload);throw;
  }
 }
 internal static void VerifyPayload(string folder){
  var manifest=Json.Deserialize<Dictionary<string,string>>(File.ReadAllText(Path.Combine(folder,"payload-sha256.json")));
  foreach(var item in manifest){string f=Path.GetFullPath(Path.Combine(folder,item.Key));if(!f.StartsWith(folder+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("MANIFEST_PATH_INVALID");using(var sha=SHA256.Create())using(var stream=File.OpenRead(f)){string hash=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();if(hash!=item.Value)throw new Exception("PAYLOAD_HASH_MISMATCH");}}
 }
 internal static void Validate(Dictionary<string,object> c){
  string d=Value(c,"destination");if(!Path.IsPathRooted(d)||d.Length>128||d.Split('\\','/').Contains(".."))throw new Exception("DESTINATION_INVALID");
  AssertReceiptLocation(d);
  Directory.CreateDirectory(d);string probe=Path.Combine(d,".install-probe-"+Guid.NewGuid().ToString("N"));File.WriteAllText(probe,"probe");File.Delete(probe);
  if(String.IsNullOrWhiteSpace(Value(c,"secret"))||String.IsNullOrWhiteSpace(Value(c,"token")))throw new Exception("CREDENTIALS_REQUIRED");
 }
 [System.Runtime.InteropServices.ComImport,System.Runtime.InteropServices.Guid("00021401-0000-0000-C000-000000000046")]
 sealed class ShellLink {}
 [System.Runtime.InteropServices.ComImport,System.Runtime.InteropServices.Guid("000214F9-0000-0000-C000-000000000046"),System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
 interface IShellLinkW {
  void GetPath([System.Runtime.InteropServices.Out,System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]StringBuilder path,int length,IntPtr findData,uint flags);
  void GetIDList(out IntPtr idList);void SetIDList(IntPtr idList);
  void GetDescription([System.Runtime.InteropServices.Out,System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]StringBuilder text,int length);
  void SetDescription([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string text);
  void GetWorkingDirectory([System.Runtime.InteropServices.Out,System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]StringBuilder text,int length);
  void SetWorkingDirectory([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string text);
  void GetArguments([System.Runtime.InteropServices.Out,System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]StringBuilder text,int length);
  void SetArguments([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string text);
  void GetHotkey(out short hotkey);void SetHotkey(short hotkey);void GetShowCmd(out int command);void SetShowCmd(int command);
  void GetIconLocation([System.Runtime.InteropServices.Out,System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]StringBuilder text,int length,out int index);
  void SetIconLocation([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string text,int index);
  void SetRelativePath([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string path,uint reserved);
  void Resolve(IntPtr window,uint flags);
  void SetPath([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)]string path);
 }
 internal static void Shortcut(string payload,bool desktop){
  // Use the Windows Shell's strongly typed COM interface, with no dynamic binder or script host.
  string folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),Name);Directory.CreateDirectory(folder);
  CreateShortcut(Path.Combine(folder,"LINE 拍照收件小幫手.lnk"),payload);
  string desktopPath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk");
  if(desktop)CreateShortcut(desktopPath,payload);else if(File.Exists(desktopPath))File.Delete(desktopPath);
 }
 internal static void CreateShortcut(string target,string payload){var link=(IShellLinkW)(object)new ShellLink();
  try{
#if D_DRIVE
   Independent.Verify();
   link.SetPath(AutoStartHost());link.SetArguments("--desktop");link.SetWorkingDirectory(LaunchPath(Install));
#else
   link.SetPath(Path.Combine(Install,"ServiceHost.exe"));link.SetArguments("--desktop");link.SetWorkingDirectory(Install);
#endif
   link.SetDescription("LINE 拍照收件小幫手");link.SetIconLocation(LaunchPath(Path.Combine(payload,"app","photo-inbox","assets","app.ico")),0);((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Save(target,true);if(!File.Exists(target))throw new Exception("SHORTCUT_NOT_CREATED");
#if D_DRIVE
   Independent.CheckShortcut(target);
#endif
  }finally{System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link);}
 }
 internal static void ShortcutEvidence(string output){
  if(!Ci())throw new Exception("CI_EVIDENCE_REQUIRES_CI");var rows=new List<Dictionary<string,object>>();
  string[] files={Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk"),Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),Name,"LINE 拍照收件小幫手.lnk")};
  foreach(string file in files){var row=new Dictionary<string,object>{{"path",file},{"exists",File.Exists(file)},{"reader","native IShellLinkW / IPersistFile"}};if(File.Exists(file)){
    var link=(IShellLinkW)(object)new ShellLink();try{((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Load(file,0);var target=new StringBuilder(32768);var arguments=new StringBuilder(32768);var icon=new StringBuilder(32768);int index;link.GetPath(target,32768,IntPtr.Zero,0);link.GetArguments(arguments,32768);link.GetIconLocation(icon,32768,out index);row["target"]=target.ToString();row["arguments"]=arguments.ToString();row["icon"]=icon.ToString();row["iconIndex"]=index;row["sha256"]=HashFile(file);}finally{System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link);}
   }rows.Add(row);}
  Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(output)));Save(output,rows);
 }
 internal static void ProbeInstallLocationDeletion(string file){
  string probe=file+".delete-probe-"+Guid.NewGuid().ToString("N");
  try{File.Move(file,probe);File.Move(probe,file);}catch{try{if(File.Exists(probe)&&!File.Exists(file))File.Move(probe,file);}catch{}throw new Exception("INSTALL_LOCATION_CLEANUP_UNAVAILABLE");}
 }
 internal static void DeleteInternalEntry(string entry,List<string> failures){
  try{
#if D_DRIVE
   Independent.Verify();
#endif
   RejectReparse(entry);
   if(Directory.Exists(entry)){foreach(string child in Directory.GetFileSystemEntries(entry))DeleteInternalEntry(child,failures);try{Directory.Delete(entry);}catch{failures.Add(entry+"（資料夾被占用或權限不足）");}}
   else if(File.Exists(entry)){try{File.Delete(entry);}catch{failures.Add(entry+"（檔案被占用或權限不足）");}}
  }catch{failures.Add(entry+"（無法安全刪除）");}
 }
 internal static void CleanInternalData(UninstallResult result){
#if D_DRIVE
  Independent.ClearOwnedSettings(result);
#else
  string location=Path.Combine(Root,"install-location.json"),marker=Path.Combine(Root,"install-location.cleaning-"+Guid.NewGuid().ToString("N"));
  // Removing the recognized filename first guarantees that a later fresh setup
  // cannot mistake a partial best-effort cleanup for a retained installation.
  File.Move(location,marker);
  foreach(string entry in Directory.GetFileSystemEntries(Root))if(!String.Equals(entry,marker,StringComparison.OrdinalIgnoreCase))DeleteInternalEntry(entry,result.Failures);
  try{File.Delete(marker);}catch{if(!MoveFileEx(marker,null,4))result.Failures.Add(marker+"（檔案被占用，請手動刪除）");else result.Failures.Add(marker+"（已排定重新開機後刪除）");}
  try{Directory.Delete(Root);}catch{if(Directory.Exists(Root))result.Failures.Add(Root+"（資料夾仍有無法刪除的內容）");}
  if(File.Exists(location))throw new Exception("INSTALL_LOCATION_CLEANUP_FAILED");
#endif
 }
 internal static UninstallResult UninstallUnlocked(bool cleanInternalData){
  var result=new UninstallResult{InternalDataRequested=cleanInternalData};
  result.RetainedItems.AddRange(new[]{"Windows 服務","應用程式登錄","開始功能表與桌面捷徑","程式 payload","移除程式本體與安裝中繼檔","內部設定、索引與 LINE 金鑰","收件照片"});
  try{
   if(!LoadInstallLocation())throw new Exception("INSTALL_LOCATION_CHANGED");CheckBeforeCommit();CheckPrivateEntries(Root,true);ValidateOwnedTree(Install);var config=Read(Path.Combine(Root,"config.json"));AssertInstallLocation(RequestedInstall,Value(config,"destination"));
   var active=ReadActive();string currentPayload=Value(active,"payload"),database=Path.Combine(Root,"data","photo-inbox.sqlite");
#if D_DRIVE
   Independent.CheckManagedFolders();
   if(File.Exists(database)&&!File.Exists(Path.Combine(currentPayload,"node.exe")))throw new Exception("INSTALL_D_DATABASE");
   if(File.Exists(Path.Combine(Root,"transaction.json")))throw new Exception("INSTALL_D_RECOVERY");
#endif
   VerifyUninstallReceiptContext(Value(config,"destination"),Value(config,"appData"),currentPayload,database,result,File.Exists,()=>{string script="import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1],{readOnly:true});const row=db.prepare('SELECT value FROM photo_settings WHERE key=?').get('global');if(row)process.stdout.write(JSON.parse(row.value).destination);db.close();";return Capture(Path.Combine(currentPayload,"node.exe"),"--input-type=module -e "+Quote(script)+" "+Quote(database));},AssertReceiptLocation);
#if D_DRIVE
   Independent.CheckExistingCommands();
   if(cleanInternalData)Independent.CheckCleanup();
#endif
   string location=Path.Combine(Root,"install-location.json");var record=Read(location);if(cleanInternalData)ProbeInstallLocationDeletion(location);
    RemoveAutoStartTask();
    Stop();if(ServiceExists()){Run("sc.exe","delete "+Name);for(int i=0;i<50&&ServiceExists();i++)Thread.Sleep(100);if(ServiceExists())throw new Exception("SERVICE_DELETE_PENDING");}CompleteUninstallStep(result,"Windows 服務已正常停止並移除","Windows 服務");
    ManagedDesktopShutdown.EnsureStopped(Install,new WindowsManagedDesktopProcessSource(Root));CompleteUninstallStep(result,"桌面後台程序已結束");
   Registry.LocalMachine.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\"+Name,false);CompleteUninstallStep(result,"應用程式登錄已移除","應用程式登錄");
   string shortcut=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),Name);string ownShortcut=Path.Combine(shortcut,"LINE 拍照收件小幫手.lnk");if(File.Exists(ownShortcut))File.Delete(ownShortcut);if(Directory.Exists(shortcut)&&!Directory.EnumerateFileSystemEntries(shortcut).Any())Directory.Delete(shortcut);
   string desktop=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk");if(File.Exists(desktop))File.Delete(desktop);CompleteUninstallStep(result,"開始功能表與桌面捷徑已移除","開始功能表與桌面捷徑");
   // Explicit deletion allowlist: application payloads only. ProgramData and destination are preserved.
   string versions=Path.Combine(Install,"versions");var managed=new List<string>();if(record.ContainsKey("managedVersions"))foreach(object v in (System.Collections.IEnumerable)record["managedVersions"])managed.Add(Convert.ToString(v));if(!managed.Contains(Value(active,"version")))managed.Add(Value(active,"version"));foreach(string v in managed){if(!System.Text.RegularExpressions.Regex.IsMatch(v,@"^\d+\.\d+\.\d+$"))throw new Exception("MANAGED_VERSION_INVALID");foreach(string suffix in new[]{"",".pending"}){string owned=Path.Combine(versions,v+suffix);if(Directory.Exists(owned))DeletePayloadForUninstall(owned,result,RejectReparse,p=>RemoveVersionDirectory(p));}}if(Directory.Exists(versions)&&!Directory.EnumerateFileSystemEntries(versions).Any())Directory.Delete(versions);CompleteUninstallStep(result,"程式 payload 已移除","程式 payload");
   foreach(string f in new[]{"active.json","active.json.previous","ServiceHost.exe"}){string target=Path.Combine(Install,f);if(File.Exists(target))File.Delete(target);}
   // Windows cannot remove the running uninstaller. A full internal-data cleanup
   // renames it away from the reserved install filename before scheduling deletion,
   // so an immediate fresh install does not mistake the live process for user data.
   string uninstaller=Path.Combine(Install,"Uninstall.exe");
#if D_DRIVE
   Independent.RetireUninstaller(uninstaller);
#else
   if(cleanInternalData){string pendingSelf=Path.Combine(Install,".uninstall-cleaning-"+Guid.NewGuid().ToString("N")+".exe");if(!MoveFileEx(uninstaller,pendingSelf,1)||File.Exists(uninstaller)||!File.Exists(pendingSelf))throw new Exception("UNINSTALL_SELF_RENAME_FAILED");if(!MoveFileEx(pendingSelf,null,4))throw new Exception("UNINSTALL_SELF_CLEANUP_FAILED");}
   else{if(!MoveFileEx(uninstaller,null,4))throw new Exception("UNINSTALL_SELF_CLEANUP_FAILED");if(!Directory.EnumerateFileSystemEntries(Install).Any(f=>!Path.GetFileName(f).Equals("Uninstall.exe",StringComparison.OrdinalIgnoreCase)))MoveFileEx(Install,null,4);}
#endif
   CompleteUninstallStep(result,"移除程式本體與安裝中繼檔已排程清理","移除程式本體與安裝中繼檔");
#if !D_DRIVE
   CleanReleaseSetupAfterUninstall(result);
#endif
   if(cleanInternalData){CleanInternalData(result);if(result.Failures.Count==0)CompleteUninstallStep(result,"內部設定、索引與 LINE 金鑰已清除","內部設定、索引與 LINE 金鑰");else result.Notes.Add("部分內部資料保留，詳見無法清除項目");}else{
    File.AppendAllText(Path.Combine(Root,"installer-status.txt"),DateTime.UtcNow.ToString("o")+" UNINSTALL_OK_DATA_RETAINED"+Environment.NewLine);
    File.AppendAllText(Path.Combine(Root,"installer-status.txt"),"UNINSTALL_EXECUTABLE_PENDING_REBOOT_CLEANUP"+Environment.NewLine);
   }
#if D_DRIVE
   Independent.Detach();
   result.CompletedSteps.Add("已解除本程式的原碟入口，保留空定位目錄供重裝");
#endif
   result.CompletedSteps.Add("收件照片未動");return result;
  }catch(UninstallFailure){throw;}catch(Exception error){string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"UNINSTALL_FAILED";throw new UninstallFailure(code,result,error);}
 }
 // One layout for the ten steps, maintenance screens and modal prompts.
 // Measurements are in logical pixels. Only the content scrolls.
 sealed class Paper {
  readonly Form form;
  readonly float scale;
  readonly bool contrast=SystemInformation.HighContrast;
  readonly Font bold,headline,small;
  readonly Color ink,muted,blue,white,pale,line,red;
  readonly Label title=new Label(),lead=new Label(),section=new Label();
  readonly List<Label> steps=new List<Label>();
  readonly List<Control> temporary=new List<Control>();
  readonly Panel footer=new Panel();
  internal readonly Panel Body=new Panel{AutoScroll=true,TabIndex=0};
  internal bool Busy;
  int y,left,width;
  internal int Px(int n){return (int)Math.Round(scale*n);}
  Color Shade(int rgb,Color system){return contrast?system:Color.FromArgb(255,(rgb>>16)&255,(rgb>>8)&255,rgb&255);}
  Font Face(int size,bool heavy=false){return new Font("Microsoft JhengHei",Px(size),heavy?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);}
  internal Paper(Form owner,string caption,string category,string[] names=null,bool dialog=false){
   form=owner;
   using(var g=Graphics.FromHwnd(IntPtr.Zero))scale=g.DpiX/96f;
   var area=Screen.FromPoint(Cursor.Position).WorkingArea;
   form.AutoScaleMode=AutoScaleMode.None;
   form.FormBorderStyle=FormBorderStyle.FixedDialog;
   form.StartPosition=dialog?FormStartPosition.CenterParent:FormStartPosition.CenterScreen;
   form.Text=caption;form.MaximizeBox=false;form.MinimizeBox=!dialog;
   form.Size=new Size(Math.Min(Px(880),area.Width),Math.Min(Px(dialog?470:690),area.Height));
   form.Font=Face(15);bold=Face(16,true);headline=Face(26,true);small=Face(14);
   ink=Shade(0x173958,SystemColors.WindowText);muted=Shade(0x3E5871,SystemColors.WindowText);
   blue=Shade(0x165F9D,SystemColors.Highlight);white=Shade(0xFFFFFF,SystemColors.Window);
   pale=Shade(0xE4F2FF,SystemColors.Window);line=Shade(0x557694,SystemColors.WindowText);
   red=Shade(0x89262E,SystemColors.WindowText);
   form.BackColor=Shade(0xF3F8FD,SystemColors.Window);form.ForeColor=ink;
   using(var resource=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("app.ico")){
    if(resource!=null)form.Icon=new Icon(resource);
   }
   int w=form.ClientSize.Width,h=form.ClientSize.Height;
   bool compact=w<Px(815)||h<Px(410);
   int rail=compact&&(names==null||w<Px(658)||h<Px(295))?0:Px(212),margin=Px(compact?12:20),top=Px(compact?88:114),bar=Px(74);
   if(rail>0){
    var side=new Panel{BackColor=pale,Bounds=new Rectangle(0,0,rail,h),TabStop=false};
    form.Controls.Add(side);
    if(!compact){
    int x=Px(16);
    if(!contrast && form.Icon!=null){
     side.Paint+=(s,e)=>e.Graphics.DrawIcon(form.Icon,new Rectangle(Px(16),Px(24),Px(36),Px(36)));x=Px(60);
    }
    side.Controls.Add(new Label{Text="拍照收件小幫手",Font=bold,Bounds=new Rectangle(x,Px(18),rail-x,Px(26))});
    side.Controls.Add(new Label{Text="LINE PHOTO INBOX",Font=small,ForeColor=muted,Bounds=new Rectangle(x,Px(45),rail-x,Px(26))});
    }
    int bottom=Px(compact?10:80);
    if(names!=null){
     int stride=Math.Min(Px(41),(h-bottom-Px(8))/names.Length);
     foreach(string name in names){
      var item=new Label{Tag=name,UseMnemonic=false,TextAlign=ContentAlignment.MiddleLeft,AccessibleRole=AccessibleRole.StaticText};
      item.SetBounds(Px(9),bottom,rail-Px(18),stride-Px(3));side.Controls.Add(item);steps.Add(item);bottom+=stride;
     }
    }
    if(h-bottom>=Px(158)){
     if(!contrast)Artwork(side,"avatar.png",Px(51),h-Px(155),Px(110),Px(110),true);
     side.Controls.Add(new Label{Text=category,Font=bold,ForeColor=ink,TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,h-Px(42),rail,Px(32))});
    }
   }
   int start=rail+margin,span=w-start-margin;
   section.Text=category;section.Font=small;section.ForeColor=muted;
   section.SetBounds(start,Px(compact?1:12),span,Px(24));
   title.Font=compact?bold:headline;lead.ForeColor=muted;
   title.SetBounds(start,Px(compact?26:37),span,Px(compact?28:40));
   lead.SetBounds(start,Px(compact?55:78),span,Px(28));
   form.Controls.AddRange(new Control[]{section,title,lead});
   if(!compact&&!contrast&&(dialog||h>=Px(520))){
    int art=Px(152);section.Width-=art;title.Width-=art;lead.Width-=art;
    Artwork(form,"flower.png",w-margin-art,Px(3),art,Px(101),false);
   }
   footer.SetBounds(rail,h-bar,w-rail,bar);footer.TabIndex=1;
   footer.Paint+=(s,e)=>{using(var pen=new Pen(line))e.Graphics.DrawLine(pen,0,0,footer.Width,0);};
   Body.SetBounds(start,top,span,footer.Top-top-Px(12));Body.BackColor=white;
   Body.AccessibleName="頁面內容";Body.TabStop=false;
   form.Paint+=(s,e)=>{
    var b=Body.Bounds;b.Inflate(Px(4),Px(4));
    using(var pen=new Pen(line))using(var path=Outline(b,Px(8))){
     e.Graphics.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
     using(var brush=new SolidBrush(white))e.Graphics.FillPath(brush,path);
     e.Graphics.DrawPath(pen,path);
    }
   };
   form.Controls.AddRange(new Control[]{Body,footer});
   left=Px(20);width=Body.Width-2*left-SystemInformation.VerticalScrollBarWidth;
   form.FormClosing+=(s,e)=>{if(Busy)e.Cancel=true;};
   form.Disposed+=(s,e)=>{bold.Dispose();headline.Dispose();small.Dispose();};
  }
  static System.Drawing.Drawing2D.GraphicsPath Outline(Rectangle r,int radius){
   var path=new System.Drawing.Drawing2D.GraphicsPath();int d=radius*2;
   path.AddArc(r.Left,r.Top,d,d,180,90);path.AddArc(r.Right-d,r.Top,d,d,270,90);
   path.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);path.AddArc(r.Left,r.Bottom-d,d,d,90,90);
   path.CloseFigure();return path;
  }
  void Artwork(Control parent,string key,int x,int top,int w,int h,bool circle){
   using(var stream=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream(key)){
    if(stream==null)return;
    Bitmap image;using(var decoded=new Bitmap(stream))image=new Bitmap(decoded);
    parent.Paint+=(s,e)=>{
     var g=e.Graphics;var saved=g.Save();
     g.InterpolationMode=System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
     if(circle)using(var path=new System.Drawing.Drawing2D.GraphicsPath()){path.AddEllipse(x,top,w,h);g.SetClip(path);}
     g.DrawImage(image,x,top,w,h);g.Restore(saved);
    };
    form.Disposed+=(s,e)=>image.Dispose();
   }
  }
  internal void Heading(string text,string summary,int index=-1,bool danger=false){
   title.Text=text;title.ForeColor=danger?red:ink;lead.Text=summary;
   if(index<0)return;
   section.Text="安裝精靈　／　第 "+(index+1)+" 步，共 10 步";
   for(int i=0;i<steps.Count;i++){
    Label l=steps[i];bool current=i==index;
    l.Text="  "+(i<index?"✓ ":current?"› ":"")+(i+1).ToString("D2")+"  "+l.Tag;
    l.AccessibleName=(i<index?"已完成":current?"目前":"未完成")+" 第 "+(i+1)+" 步 "+l.Tag;
    l.BackColor=current?blue:pale;l.ForeColor=current?SystemHighlightText():ink;
   }
  }
  Color SystemHighlightText(){return contrast?SystemColors.HighlightText:Color.White;}
  internal void Style(Button b,bool primary=false,bool danger=false){
   b.UseMnemonic=false;b.Font=form.Font;
   b.Paint-=ButtonEdges;
   if(contrast){b.FlatStyle=FlatStyle.System;return;}
   b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderSize=0;b.Paint+=ButtonEdges;
   b.BackColor=danger?red:primary?blue:white;b.ForeColor=primary||danger?white:blue;
   b.FlatAppearance.MouseOverBackColor=danger?Color.Maroon:primary?ink:pale;
   b.FlatAppearance.MouseDownBackColor=primary||danger?ink:Color.LightBlue;
  }
  void ButtonEdges(object sender,PaintEventArgs e){
   var b=(Button)sender;var g=e.Graphics;var r=b.ClientRectangle;r.Width--;r.Height--;
   g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
   using(var path=Outline(r,Px(7)))using(var pen=new Pen(line)){
    var saved=g.Save();using(var region=new Region(path))g.ExcludeClip(region);
    using(var brush=new SolidBrush(b.Parent.BackColor))g.FillRectangle(brush,b.ClientRectangle);
    g.Restore(saved);
    if(!b.Enabled){
     using(var brush=new SolidBrush(Color.FromArgb(239,244,248)))g.FillPath(brush,path);
     TextRenderer.DrawText(g,b.Text,b.Font,r,Color.FromArgb(80,100,121),TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);
    }
    g.DrawPath(pen,path);
    if(b.Focused){r.Inflate(-Px(4),-Px(4));ControlPaint.DrawFocusRectangle(g,r,b.ForeColor,b.BackColor);}
   }
  }
  internal void Actions(Button cancel,Button primary,Button back=null,bool danger=false){
   footer.Controls.Add(primary);Style(primary,true,danger);primary.TabIndex=2;
   if(cancel!=null){footer.Controls.Add(cancel);Style(cancel);cancel.TabIndex=0;form.CancelButton=cancel;}
   if(back!=null){footer.Controls.Add(back);Style(back);back.TabIndex=1;}
   int gap=Px(14),bh=Px(42),right=footer.Width-Px(20);
   int bw=Px(back==null?205:125);
   primary.SetBounds(right-bw,Px(16),bw,bh);
   if(back!=null)back.SetBounds(primary.Left-gap-bw,Px(16),bw,bh);
   if(cancel!=null)cancel.SetBounds(Px(20),Px(16),Math.Min(primary.Left-gap-Px(20),Px(back==null?180:98)),bh);
   form.AcceptButton=danger?cancel:primary;
   if(danger)form.ActiveControl=cancel;
  }
  internal void Reset(){
   Body.SuspendLayout();Body.AutoScrollPosition=Point.Empty;Body.AutoScrollMinSize=Size.Empty;
   Body.Controls.Clear();foreach(var c in temporary)c.Dispose();temporary.Clear();y=Px(18);
  }
  internal void Done(){
   Body.AutoScrollMinSize=new Size(0,y+Px(8));Body.ResumeLayout(true);
   Body.AutoScrollPosition=Point.Empty;
  }
  int Lines(string text,Font font,int w){
   return TextRenderer.MeasureText(text,font,new Size(w,Int32.MaxValue),TextFormatFlags.WordBreak|TextFormatFlags.NoPrefix|TextFormatFlags.TextBoxControl).Height;
  }
  internal void Put(Control c,int min=32){
   if(c is CheckBox){c.AccessibleName=c.Text;((CheckBox)c).UseMnemonic=false;}
   c.TabIndex=Body.Controls.Count;Body.Controls.Add(c);
   int h=Px(min);
   if(c is Label){
    var label=(Label)c;label.UseMnemonic=false;
    h=Math.Max(h,Lines(c.Text,c.Font,width-c.Padding.Horizontal)+c.Padding.Vertical+Px(5));
   }else if(c is CheckBox){
    h=Math.Max(h,Lines(c.Text,c.Font,width-Px(34))+Px(10));
   }else if(c is Button)Style((Button)c);
   c.SetBounds(left,y,width,h);y+=Math.Max(c.Height,h)+Px(10);
  }
  internal Label Note(string text,string type=""){
   var l=new Label{Text=text,ForeColor=muted,Font=type=="field"?bold:form.Font};
   if(type=="field")l.ForeColor=ink;
   if(type=="warn"||type=="error"||type=="info"){
    l.Padding=new Padding(Px(12),Px(9),Px(12),Px(9));
    l.ForeColor=type=="error"?red:type=="warn"?Shade(0x714100,SystemColors.WindowText):ink;
    l.BackColor=type=="error"?Shade(0xFFEDEB,SystemColors.Window):type=="warn"?Shade(0xFFF2D7,SystemColors.Window):pale;
   }
   temporary.Add(l);Put(l,24);return l;
  }
  internal void Field(string text,Control field){
   Note(text,"field");y-=Px(6);field.AccessibleName=text;
   if(field is TextBox)((TextBox)field).BorderStyle=BorderStyle.FixedSingle;
   Put(field,30);
  }
  internal Button Link(string text,Action click,bool primary=false){
   var b=new Button{Text=text};temporary.Add(b);Put(b,38);
   b.Width=Math.Min(width,Math.Max(Px(144),TextRenderer.MeasureText(text,b.Font).Width+Px(36)));
   Style(b,primary);b.Click+=(s,e)=>click();return b;
  }
  internal void More(string text){
   // Last row. Expanding does not reconstruct inputs or reset the scroll position.
   var detail=new Label{Text=text,UseMnemonic=false,ForeColor=muted,Visible=false};
   var toggle=Link("＋ 詳細說明",delegate{});
   toggle.AccessibleName="詳細說明，已收起";
   int bottom=y;
   detail.SetBounds(left,y,width,Lines(text,form.Font,width)+Px(8));
   Body.Controls.Add(detail);temporary.Add(detail);
   toggle.Click+=(s,e)=>{
    bool show=!detail.Visible;detail.Visible=show;
    toggle.Text=show?"－ 詳細說明":"＋ 詳細說明";
    toggle.AccessibleName="詳細說明，"+(show?"已展開":"已收起");
    Body.AutoScrollMinSize=new Size(0,bottom+Px(8)+(show?detail.Height:0));
    if(show)Body.ScrollControlIntoView(detail);
   };
  }
  internal void Credentials(string a,string b,Label first,Label second){
   string error=CredentialError(a,b);
   bool blank=String.IsNullOrWhiteSpace(a)||String.IsNullOrWhiteSpace(b);
   bool invalid=error.StartsWith("Channel secret");
   first.Text=blank?(String.IsNullOrWhiteSpace(a)?"○ 請填妥 Channel secret。":"○ 尚未檢查，請填妥兩欄。"):invalid?"✕ Channel secret 格式錯誤":"✓ Channel secret 格式正確";
   second.Text=blank?(String.IsNullOrWhiteSpace(b)?"○ 請填妥 Channel access token。":"○ 尚未檢查，請填妥兩欄。"):invalid?"○ 尚未檢查，請先修正上方欄位。":error!=""?"✕ Channel access token 格式錯誤":"✓ Channel access token 格式正確";
   foreach(var l in new[]{first,second}){
    l.ForeColor=l.Text.StartsWith("✕")?red:l.Text.StartsWith("✓")?Shade(0x146347,SystemColors.WindowText):muted;
    l.AccessibleName=l.Text;
   }
  }
  internal void BusyPage(string heading,string summary,int step=-1,bool reports=true){
   Heading(heading,summary,step);Reset();
   Note("作業期間無法退出或返回上一步。","warn");
   stageLabel=reports?Note("正在等候程式回報階段。","info"):null;Done();
  }
  Label stageLabel;
  internal async Task Run(Action work){
   if(Busy)throw new InvalidOperationException("INSTALL_BUSY");
   if(!(SynchronizationContext.Current is WindowsFormsSynchronizationContext))
    SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
   Busy=true;footer.Enabled=false;form.Refresh();
   try{
    var done=new TaskCompletionSource<bool>();
    var current=stageLabel;
    var worker=new Thread(()=>{
     stageChanged=value=>form.BeginInvoke(new Action(()=>{
      if(current==null||!Busy||current!=stageLabel||current.IsDisposed)return;
      stageLabel.Text="目前階段　"+StageName(value);
      stageLabel.AccessibleName=stageLabel.Text;
     }));
     Exception failure=null;
     try{work();}catch(Exception error){failure=error;}
     finally{stageChanged=null;}
     form.BeginInvoke(new Action(()=>{
      if(failure==null)done.SetResult(true);else done.SetException(failure);
     }));
    });
    // Keep COM in STA and keep the transaction lock entirely on this thread.
    worker.SetApartmentState(ApartmentState.STA);worker.Start();await done.Task;
   }finally{Busy=false;footer.Enabled=true;}
  }
 }
 [ThreadStatic] static Action<string> stageChanged;
 static string StageName(string stage){
  switch(stage){
   case "ROOT_RESTRICTED":return "已設定內部資料權限";
   case "INSTALL_LOCATION_RESTRICTED":return "已設定安裝位置權限";
   case "CONFIG_VALIDATING":return "檢查設定";
   case "CREDENTIALS_PROTECTING":return "加密儲存金鑰";
   case "SLEEP_CONFIGURING":return "設定並核對睡眠選項";
   case "CONFIG_SAVED":return "已儲存設定";
   case "PAYLOAD_EXTRACTING":return "解壓縮程式檔";
   case "PAYLOAD_VERIFYING":return "核對程式檔";
   case "PAYLOAD_VERIFIED":return "程式檔核對完成";
   case "TRANSACTION_PREPARED":return "已建立作業紀錄";
   case "SERVICE_STOPPING":return "停止背景服務";
   case "SNAPSHOT_CREATING":return "建立資料備份";
   case "SNAPSHOT_READY":return "備份已就緒";
   case "TRANSACTION_READY":return "準備切換版本";
   case "PAYLOAD_ACTIVATING":return "切換程式檔";
   case "SCM_CREATING":return "登錄背景服務";
   case "SCM_RECOVERY_CONFIGURING":return "設定服務自動重啟";
   case "SERVICE_STARTING":return "啟動背景服務";
   case "SERVICE_STARTED":return "背景服務已啟動";
   case "SERVICE_HEALTHY":return "已核對本機服務";
   case "SHORTCUT_CREATING":return "建立捷徑";
   case "ROLLBACK_STARTING":return "開始還原";
   case "TRANSACTION_RECOVERING":return "復原先前作業";
   case "TRANSACTION_RECOVERED":return "已完成交易復原";
   case "INSTALL_OK":case "REPAIR_OK":return "作業完成";
   default:return stage;
  }
 }
 sealed class CleanupConfirmDialog:Form{
  readonly string evidence;readonly Button confirm=new Button(),cancel=new Button();
  internal CleanupConfirmDialog(string evidenceDir){
   evidence=evidenceDir;
   var ui=new Paper(this,"再次確認清除內部資料","移除程式",null,true);
   ui.Heading("確定同時清除設定與 LINE 金鑰？","這項操作會清除內部資料，請再次確認。",-1,true);
   ui.Reset();ui.Note("！ 清除後重新安裝要重新貼金鑰、重新設定。","error");
   ui.Note("收件照片與使用者的存檔資料夾不會刪除；但索引清除後，收件瀏覽不會列出舊照片。","field");ui.Done();
   confirm.Text="確認清除並移除";confirm.DialogResult=DialogResult.OK;cancel.Text="返回";cancel.DialogResult=DialogResult.Cancel;
   ui.Actions(cancel,confirm,null,true);
   if(evidence!=null){var timer=new System.Windows.Forms.Timer{Interval=500};timer.Tick+=(s,e)=>{timer.Stop();CaptureEvidence("uninstall-clean-confirm.png");confirm.PerformClick();};Shown+=(s,e)=>timer.Start();}
  }
  void CaptureEvidence(string name){Refresh();Update();using(var image=new Bitmap(Width,Height)){DrawToBitmap(image,new Rectangle(0,0,Width,Height));image.Save(Path.Combine(evidence,name));}}
 }
 sealed class UninstallWizard:Form{
  Paper ui;Task pending=Task.FromResult(true);
  readonly string evidence;readonly CheckBox clean=new CheckBox();readonly Label heading=new Label(),details=new Label(),status=new Label();readonly Button primary=new Button(),cancel=new Button();bool completed=false;
  internal UninstallWizard(string evidenceDir){
   evidence=evidenceDir;if(evidence!=null){if(!Ci()||!Path.IsPathRooted(evidence)||!Flag(Read(Path.Combine(Root,"config.json")),"synthetic",false))throw new Exception("CI_EVIDENCE_REQUIRES_CI");Directory.CreateDirectory(evidence);}
    ui=new Paper(this,"移除 LINE 拍照收件小幫手","移除程式");
   heading.Text="準備移除";details.Text="將移除程式、背景服務與本程式捷徑。\r\n預設保留設定、LINE 加密金鑰、索引與所有收件照片。";
   clean.Text="同時清除設定與 LINE 金鑰";clean.Checked=false;
   status.Text="不論是否清除，收件照片與使用者的存檔資料夾一律保留。";
#if D_DRIVE
   details.Text+="\r\n同時解除原 D 槽掛載入口，保留空定位目錄供重裝。";
   clean.Text="同時清除設定、後台偏好與 LINE 金鑰";
#endif
   primary.Text="開始移除";cancel.Text="取消";cancel.Click+=(s,e)=>Close();
   primary.Click+=(s,e)=>{if(ui.Busy)return;if(completed)Close();else pending=RunRemoval();};
   ui.Actions(cancel,primary,null,true);LayoutPage();
   if(evidence!=null){var timer=new System.Windows.Forms.Timer{Interval=700};timer.Tick+=async (s,e)=>{timer.Stop();try{if(Has("/CI-UNINSTALL-CLEAR"))clean.Checked=true;CaptureEvidence("uninstall-clean-option.png");primary.PerformClick();await pending;if(!completed||Environment.ExitCode!=0)throw new Exception("CI_UNINSTALL_NOT_COMPLETED");Save(Path.Combine(evidence,"uninstall-wizard.json"),new Dictionary<string,object>{{"mode","normal"},{"cleanInternalData",clean.Checked},{"defaultChecked",false},{"optionScreenshot","uninstall-clean-option.png"},{"confirmationScreenshot",clean.Checked?"uninstall-clean-confirm.png":""}});BeginInvoke(new Action(()=>Close()));}catch(Exception error){Save(Path.Combine(evidence,"uninstall-wizard-error.json"),new Dictionary<string,object>{{"code",System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"CI_UNINSTALL_FAILED"}});Environment.ExitCode=1;Close();}};Shown+=(s,e)=>timer.Start();}
  }
  void LayoutPage(){
   ui.Heading(heading.Text,completed?"請查看移除結果與保留項目。":"移除程式前，請確認要保留哪些資料。",-1,!completed||Environment.ExitCode!=0);
   ui.Reset();ui.Note(details.Text,"field");
   if(!completed){ui.Put(clean);ui.Note("！ 清除內部資料會一併移除索引，之後須重新設定。","error");}
   ui.Note(status.Text,Environment.ExitCode==0?"info":"error");ui.Done();
   if(completed){ui.Style(primary,true);AcceptButton=primary;}
  }
  async Task RunRemoval(){
   bool requested=clean.Checked;if(requested)using(var confirm=new CleanupConfirmDialog(evidence)){if(confirm.ShowDialog(this)!=DialogResult.OK)return;}
   primary.Enabled=false;cancel.Enabled=false;clean.Enabled=false;status.Text="正在安全移除，請勿關閉電腦……";Refresh();
    try{UninstallResult result=null;ui.BusyPage("正在移除","正在安全移除，請勿關閉電腦……",reports:false);await ui.Run(()=>result=Uninstall(requested));completed=true;heading.Text="移除完成";primary.Text="完成";primary.Enabled=true;cancel.Visible=false;if(requested){details.Text=(result.Failures.Count==0?"程式、服務、設定、索引與 LINE 金鑰已清除。":"程式與服務已移除，部分內部資料仍待清除。")+"\r\n收件照片仍在原資料夾；重裝後的收件瀏覽不會列出舊照片。";if(result.Failures.Count==0){status.Text="內部資料已清除；重新安裝會走首次安裝精靈。";status.ForeColor=Color.DarkGreen;}else{status.Text="下列內部項目無法立即刪除，請手動處理：\r\n"+String.Join("\r\n",result.Failures.ToArray());status.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.Firebrick;}}else{details.Text="已移除程式、服務及本程式捷徑。\r\n原圖、浮水印、文字、索引、設定與憑證均保留。";status.Text="重新安裝會沿用保留資料，走「重新安裝」流程。";status.ForeColor=Color.DarkGreen;}if(result.Notes.Count>0)status.Text+="\r\n說明："+String.Join("；",result.Notes.ToArray());}
    catch(Exception error){completed=true;Environment.ExitCode=1;var failure=error as UninstallFailure;var result=failure==null?null:failure.Result;string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"UNINSTALL_FAILED";heading.Text="移除未完成";details.Text=code=="DESKTOP_STILL_RUNNING"?"小幫手後台仍在執行。請先在通知區選擇「結束本機後台」，再重新移除。":"部分項目尚未移除，可修正原因後重新執行移除。";if(code=="PAYLOAD_IN_USE")details.Text="程式檔案仍被使用，無法刪除 payload；可關閉占用程式後重新移除。";var completedItems=result==null?new string[0]:result.CompletedSteps.ToArray();var retainedItems=result==null?new[]{"保留狀態無法判定，請依原因代碼重試"}:result.RetainedItems.ToArray();status.Text="原因代碼："+code+"\r\n已完成："+(completedItems.Length==0?"尚無已完成步驟的紀錄":String.Join("、",completedItems))+"\r\n仍保留："+ "（含尚未確認移除）"+(retainedItems.Length==0?"無":String.Join("、",retainedItems));if(result!=null&&result.Notes.Count>0)status.Text+="\r\n說明："+String.Join("；",result.Notes.ToArray());status.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.Firebrick;primary.Text="關閉";primary.Enabled=true;cancel.Visible=false;}
   LayoutPage();
  }
  void CaptureEvidence(string name){Refresh();Update();using(var image=new Bitmap(Width,Height)){DrawToBitmap(image,new Rectangle(0,0,Width,Height));image.Save(Path.Combine(evidence,name));}}
 }
 sealed class Host:ServiceBase{
  Process child;
#if D_DRIVE
  System.Threading.Timer watchdog;
  int checking;
  void Watch(object _){
   if(Interlocked.Exchange(ref checking,1)!=0)return;
   try{Independent.Verify();}
   catch{
    try{var owned=child;if(owned!=null&&!owned.HasExited){owned.EnableRaisingEvents=false;owned.Kill();}}catch{}
    Environment.Exit(72);
   }finally{Interlocked.Exchange(ref checking,0);}
  }
#endif
  public Host(){ServiceName=Name;CanStop=true;AutoLog=false;}
  protected override void OnStart(string[] args){var active=ReadActive();string payload=Value(active,"payload");var p=new ProcessStartInfo(LaunchPath(Path.Combine(payload,"node.exe")),Quote(LaunchPath(Path.Combine(payload,"app","photo-inbox","installer","runtime.mjs")))+" --root="+Quote(Root)+" --version="+Value(active,"version")){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=LaunchPath(payload),RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8};p.EnvironmentVariables["PATH"]=LaunchPath(payload)+";"+Environment.GetEnvironmentVariable("PATH");
#if D_DRIVE
   Independent.Verify();
   Independent.ScrubLauncher(p);
   watchdog=new System.Threading.Timer(Watch,null,1000,1000);
#endif
   child=new Process{StartInfo=p,EnableRaisingEvents=true};child.OutputDataReceived+=(s,e)=>{};child.ErrorDataReceived+=(s,e)=>{
#if D_DRIVE
    try{Independent.Verify();}catch{return;}
#endif
    if(e.Data!=null&&System.Text.RegularExpressions.Regex.IsMatch(e.Data,"^[A-Z_]{3,80}$"))File.AppendAllText(Path.Combine(Root,"service-status.txt"),DateTime.UtcNow.ToString("o")+" "+e.Data+Environment.NewLine);};child.Exited+=(s,e)=>{Environment.Exit(1);};child.Start();child.BeginOutputReadLine();child.BeginErrorReadLine();}
  protected override void OnStop(){
#if D_DRIVE
   if(watchdog!=null)watchdog.Dispose();
#endif
   if(child==null||child.HasExited)return;child.EnableRaisingEvents=false;child.StandardInput.WriteLine("stop");if(!child.WaitForExit(30000)){child.Kill();child.WaitForExit();throw new Exception("SERVICE_DRAIN_TIMEOUT");}child.Dispose();child=null;}
 }
 sealed class UpdateWizard:Form{
  Paper ui;Task pending=Task.FromResult(true);
  readonly string beforeVersion,evidence;readonly bool repair;readonly Label heading=new Label(),details=new Label(),status=new Label();readonly Button primary=new Button(),cancel=new Button();readonly CheckBox openBackend=new CheckBox(),autoStart=new CheckBox();bool completed=false,succeeded=false;
  internal UpdateWizard(string evidenceDir){
   if(!File.Exists(Path.Combine(Root,"transaction.json")))CheckSetupVersion();
   var active=ReadActive();beforeVersion=Value(active,"version");evidence=evidenceDir;var config=Read(Path.Combine(Root,"config.json"));repair=beforeVersion==Version&&!File.Exists(Path.Combine(Install,"Uninstall.exe"));if(beforeVersion==Version&&!repair)repair=!InstallHealth.Assess(Version,Value(active,"payload"),Install,Flag(config,"desktopShortcut",true),new WindowsInstallHealthProbe()).Healthy;
   if(evidence!=null){if(!Ci()||!Path.IsPathRooted(evidence)||!Flag(Read(Path.Combine(Root,"config.json")),"synthetic",false))throw new Exception("CI_EVIDENCE_REQUIRES_CI");Directory.CreateDirectory(evidence);}
   ui=new Paper(this,"LINE 拍照收件小幫手更新","更新");
   openBackend.Text="按「完成」後打開小幫手後台";openBackend.Checked=true;openBackend.Visible=false;
   autoStart.Text="開機登入時自動打開小幫手後台";autoStart.Visible=false;
   cancel.Text="取消";cancel.Click+=(s,e)=>Close();
   primary.Click+=(s,e)=>{if(ui.Busy)return;if(completed){if(succeeded)Finish();else Close();}else pending=RunUpdate();};
   ui.Actions(cancel,primary);
   RenderConfirm();
   LayoutPage();
   if(evidence!=null){var timer=new System.Windows.Forms.Timer{Interval=700};timer.Tick+=async (s,e)=>{timer.Stop();try{CaptureEvidence("update-confirm.png");if(ui.Body.Controls.OfType<TextBox>().Any())throw new Exception("UPDATE_CREDENTIAL_INPUT_PRESENT");primary.PerformClick();await pending;if(!succeeded)throw new Exception("CI_UPDATE_NOT_COMPLETED");CaptureEvidence("update-complete.png");Save(Path.Combine(evidence,"update-wizard.json"),new Dictionary<string,object>{{"mode","normal"},{"steps",2},{"credentialInputCount",0},{"fromVersion",beforeVersion},{"toVersion",Version},{"confirmScreenshot","update-confirm.png"},{"completeScreenshot","update-complete.png"}});BeginInvoke(new Action(()=>Close()));}catch(Exception error){Save(Path.Combine(evidence,"update-wizard-error.json"),new Dictionary<string,object>{{"code",System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"CI_UPDATE_FAILED"}});Environment.ExitCode=1;Close();}};Shown+=(s,e)=>timer.Start();}
  }
  void RenderConfirm(){heading.Text=repair?"準備修復":"準備更新";details.Text="目前版本："+beforeVersion+"\r\n安裝版本："+Version+"\r\n\r\n將保留 LINE 金鑰、收件路徑、使用者／群組設定與既有資料。\r\n不會執行首次安裝精靈，也不需要重新輸入金鑰。";status.Text=repair?"偵測到服務、payload、ServiceHost、捷徑或登錄缺漏；修復包仍逐檔核對 SHA-256，並清除本程式舊的重開機待刪項目。":"更新包內容仍會逐檔核對 SHA-256；失敗時保留或還原舊版。";primary.Text=beforeVersion==Version?(repair?"修復":"此版本已安裝"):"確認更新";primary.Enabled=beforeVersion!=Version||repair;}
  void LayoutPage(){
   bool failed=completed&&!succeeded;
   ui.Heading(heading.Text,failed?"請查看原因代碼與後續處理方式。":succeeded?"請確認後台啟動選項。":"請確認保留的資料與設定。",-1,failed);
   ui.Reset();ui.Note(details.Text,failed?"error":"field");

   ui.Put(status,56);
   if(succeeded){ui.Put(openBackend);ui.Put(autoStart);}
   ui.Done();
  }
  async Task RunUpdate(){
   primary.Enabled=false;cancel.Enabled=false;status.Text="正在核對更新包並安全切換版本，請勿關閉電腦……";Refresh();
   try{ui.BusyPage(repair?"正在修復":"正在更新",status.Text);await ui.Run(()=>InstallPayload(null));completed=true;succeeded=true;heading.Text=repair?"修復完成":"更新完成";details.Text="更新前版本："+beforeVersion+"\r\n更新後版本："+Version+"\r\n\r\nLINE 金鑰、收件路徑、使用者／群組設定與既有資料均已保留。\r\n背景服務、payload、ServiceHost、Uninstall.exe、捷徑與登錄已補回並核對版本；本程式舊的重開機待刪項目已清除。";status.Text="選擇完成後是否開啟後台；原本的開機選擇已保留。";openBackend.Visible=autoStart.Visible=true;primary.Text="完成";primary.Enabled=true;cancel.Visible=false;}
   catch(Exception error){completed=true;string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"UPDATE_FAILED",active="無法讀取";try{active=Value(ReadActive(),"version");}catch{}heading.Text="更新未完成";details.Text=code=="INSTALL_DOWNGRADE_BLOCKED"||code.StartsWith("INSTALL_D_")?FriendlyLocationError(error):"目前讀到的版本："+active+"\r\n無法確認版本、設定、金鑰與既有資料是否已完整還原。\r\n\r\n原因代碼："+code+"\r\n請依隨包文件檢查權限、公司原則與儲存位置後重試。";status.Text="沒有放寬 SHA-256 或權限檢查。";status.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.Firebrick;primary.Text="關閉";primary.Enabled=true;cancel.Visible=false;if(evidence!=null)Environment.ExitCode=1;}
    if(succeeded){bool enabled;if(!ReadAutoStartOrDefault(AutoStartEnabled,out enabled))status.Text+="\r\n讀不到開機自動打開的設定，預設不勾，可在後台設定頁再開。";autoStart.Checked=enabled;}
   LayoutPage();
  }
   void Finish(){try{SetAutoStart(autoStart.Checked);}catch{MessageBox.Show(this,"開機自動打開沒設成功，可到後台設定頁再試。","開機自動打開設定未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);}if(openBackend.Checked)LaunchBackend();Close();}
  void CaptureEvidence(string name){Refresh();Update();using(var image=new Bitmap(Width,Height)){DrawToBitmap(image,new Rectangle(0,0,Width,Height));image.Save(Path.Combine(evidence,name));}}
 }
 sealed class ReinstallWizard:Form{
  Paper ui;Task pending=Task.FromResult(true);
  readonly bool needsCredentials;readonly string evidence;readonly Label heading=new Label(),details=new Label(),hint=new Label();readonly TextBox secret=new TextBox(),token=new TextBox();readonly Button primary=new Button(),cancel=new Button();readonly CheckBox openBackend=new CheckBox(),autoStart=new CheckBox();bool completed=false,succeeded=false;
   internal ReinstallWizard(bool missing,string evidenceDir){needsCredentials=missing;evidence=evidenceDir;if(evidence!=null){if(!Ci()||!Path.IsPathRooted(evidence)||!Flag(ReadRetainedConfig(),"synthetic",false))throw new Exception("CI_EVIDENCE_REQUIRES_CI");Directory.CreateDirectory(evidence);}ui=new Paper(this,"LINE 拍照收件小幫手重新安裝","重新安裝");
   openBackend.Text="按「完成」後打開小幫手後台";openBackend.Checked=true;openBackend.Visible=false;
   autoStart.Text="開機登入時自動打開小幫手後台";autoStart.Visible=false;
   cancel.Text="取消";cancel.Click+=(s,e)=>Close();
   primary.Click+=(s,e)=>{if(ui.Busy)return;if(completed){if(succeeded)Finish();else Close();}else pending=RunReinstall();};
   ui.Actions(cancel,primary);
   secret.UseSystemPasswordChar=token.UseSystemPasswordChar=true;
   secret.TextChanged+=(s,e)=>UpdateCredentialState();token.TextChanged+=(s,e)=>UpdateCredentialState();Render();
   LayoutPage();
   if(evidence!=null){var timer=new System.Windows.Forms.Timer{Interval=700};timer.Tick+=async (s,e)=>{timer.Stop();try{string first=needsCredentials?"reinstall-missing-key.png":"reinstall-confirm.png";CaptureEvidence(first);if(needsCredentials){secret.Text=Environment.GetEnvironmentVariable("PHOTO_INBOX_CI_SECRET")??"";token.Text=Environment.GetEnvironmentVariable("PHOTO_INBOX_CI_TOKEN")??"";UpdateCredentialState();}int expected=needsCredentials?2:0;if(ui.Body.Controls.OfType<TextBox>().Count()!=expected||!primary.Enabled)throw new Exception("REINSTALL_WIZARD_STATE_INVALID");primary.PerformClick();await pending;if(!succeeded)throw new Exception("CI_REINSTALL_NOT_COMPLETED");CaptureEvidence("reinstall-complete.png");Save(Path.Combine(evidence,"reinstall-wizard.json"),new Dictionary<string,object>{{"mode","reinstall"},{"credentialRequired",needsCredentials},{"credentialInputCount",expected},{"prompt",needsCredentials?"金鑰不見了，請重新貼上":""},{"confirmScreenshot",first},{"completeScreenshot","reinstall-complete.png"},{"openBackendDefault",openBackend.Checked},{"autoStartPreserved",autoStart.Checked}});BeginInvoke(new Action(()=>Close()));}catch(Exception error){Save(Path.Combine(evidence,"reinstall-wizard-error.json"),new Dictionary<string,object>{{"code",System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"CI_REINSTALL_FAILED"}});Environment.ExitCode=1;Close();}};Shown+=(s,e)=>timer.Start();}}
  void Render(){heading.Text="重新安裝";details.Text=needsCredentials?"已找到保留的設定與收件資料。\r\n金鑰不見了，請重新貼上。其他設定會照常沿用。":"已找到保留的設定、加密金鑰與收件資料。\r\n這次是重新安裝，不需要重新輸入金鑰或設定。";primary.Text="開始重新安裝";UpdateCredentialState();}
  readonly Label firstHint=new Label(),secondHint=new Label();
  void UpdateCredentialState(){if(completed||ui.Busy)return;if(!needsCredentials){primary.Enabled=true;return;}string error=CredentialError(secret.Text,token.Text);ui.Credentials(secret.Text,token.Text,firstHint,secondHint);hint.Text=error==""?"格式檢查完成。":error;primary.Enabled=error=="";}
    void LayoutPage(){
   bool failed=completed&&!succeeded;
   ui.Heading(heading.Text,failed?"請查看原因代碼與後續處理方式。":succeeded?"請確認後台啟動選項。":"請確認保留的資料與設定。",-1,failed);
   ui.Reset();ui.Note(details.Text,failed?"error":"field");
   if(needsCredentials&&!completed){
    ui.Field("Channel secret",secret);ui.Put(firstHint,38);
    ui.Field("Channel access token",token);ui.Put(secondHint,38);
   }
   ui.Put(hint,78);
   if(succeeded){ui.Put(openBackend);ui.Put(autoStart);}
   ui.Done();
  }
  async Task RunReinstall(){primary.Enabled=false;cancel.Enabled=false;hint.Text="正在安全重新安裝並啟動背景服務……";Refresh();try{string a=needsCredentials?secret.Text:null,b=needsCredentials?token.Text:null;ui.BusyPage("正在重新安裝",hint.Text);await ui.Run(()=>ReinstallPayload(a,b));secret.Text=token.Text="";completed=true;succeeded=true;heading.Text="重新安裝完成";details.Text="原本的收件路徑、使用者／群組設定與既有資料均已沿用。\r\n背景服務已啟動並核對版本。";hint.Text="選擇完成後是否開啟後台；原本的開機選擇已保留。";hint.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.DarkGreen;openBackend.Visible=autoStart.Visible=true;primary.Text="完成";primary.Enabled=true;cancel.Visible=false;}catch(Exception error){completed=true;string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"REINSTALL_FAILED";heading.Text="重新安裝未完成";details.Text="無法確認設定、金鑰與既有資料是否已完整保留。\r\n原因代碼："+code+"\r\n請依隨包文件檢查權限、公司原則與儲存位置後重試。";hint.Text="沒有放寬 SHA-256 或權限檢查。";hint.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.Firebrick;primary.Text="關閉";primary.Enabled=true;cancel.Visible=false;if(evidence!=null)Environment.ExitCode=1;}if(succeeded){bool enabled;if(!ReadAutoStartOrDefault(AutoStartEnabled,out enabled))hint.Text+="\r\n讀不到開機自動打開的設定，預設不勾，可在後台設定頁再開。";autoStart.Checked=enabled;}
   LayoutPage();}
    void Finish(){try{SetAutoStart(autoStart.Checked);}catch{MessageBox.Show(this,"開機自動打開沒設成功，可到後台設定頁再試。","開機自動打開設定未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);}if(openBackend.Checked)LaunchBackend();Close();}
  void CaptureEvidence(string name){Refresh();Update();using(var image=new Bitmap(Width,Height)){DrawToBitmap(image,new Rectangle(0,0,Width,Height));image.Save(Path.Combine(evidence,name));}}
 }
 sealed class Wizard:Form{
  Paper ui;Task pending=Task.FromResult(true);
  int step=0;Panel body;Button next=new Button(),back=new Button(),cancel=new Button();Dictionary<string,object> config;string evidence;System.Windows.Forms.Timer timer;bool executeCi;
  List<Dictionary<string,object>> evidenceStates=new List<Dictionary<string,object>>();
  [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]
  static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  static extern IntPtr SendMessage(IntPtr window,uint message,IntPtr word,IntPtr parameter);
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  static extern IntPtr SendMessage(IntPtr window,uint message,IntPtr word,StringBuilder parameter);
  [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
  static extern int GetWindowText(IntPtr window,StringBuilder text,int maximum);
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  static extern bool IsWindowEnabled(IntPtr window);
  Label credentialHint=new Label();
  TextBox installLocation=new TextBox();CheckBox desktopShortcut=new CheckBox(),openBackend=new CheckBox(),autoStart=new CheckBox();string riskApprovedLocation="";string documentOpened="";List<Dictionary<string,object>> buttonActions=new List<Dictionary<string,object>>();Dictionary<string,Button> pageButtons=new Dictionary<string,Button>();bool capturingButtons=false;string modalChoice="";
  void UpdateCredentials(){if(step!=2)return;string error=CredentialError(secret.Text,token.Text);next.Enabled=error=="";ui.Credentials(secret.Text,token.Text,firstHint,secondHint);
   credentialHint.Text=error==""?"格式檢查完成，可按下一步；連線狀態於第 9 頁檢查。":error;
   credentialHint.ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:error==""?Color.DarkGreen:Color.Firebrick;}
  TextBox secret=new TextBox(),token=new TextBox(),destination=new TextBox(),project=new TextBox();CheckedListBox naming=new CheckedListBox();CheckBox preserve=new CheckBox(),sleep=new CheckBox();ComboBox minutes=new ComboBox(),count=new ComboBox();Label preview=new Label();bool approved=false;
  string[] titles={"歡迎／適用條件","LINE 準備","LINE 憑證","存檔位置","檔名","拍照模式","浮水印","背景與電源","通道與連線","使用前須知／完成"};
   readonly bool replaceRetained;readonly string startupNotice;
   public Wizard(string input,string evidenceDir,bool installInCi=false,bool replaceExisting=false,string notice=""){
    if(evidenceDir!=null&&!Ci())throw new Exception("CI_EVIDENCE_REQUIRES_CI");evidence=evidenceDir;config=input==null?new Dictionary<string,object>():Read(input);executeCi=installInCi;replaceRetained=replaceExisting;startupNotice=notice;if(executeCi&&(!Ci()||!Flag(config,"synthetic",false)))throw new Exception("CI_SYNTHETIC_REQUIRED");
   ui=new Paper(this,"LINE 拍照收件小幫手 "+Version,"安裝精靈",titles);body=ui.Body;
   next.Text="下一步";back.Text="上一步";cancel.Text="退出";ui.Actions(cancel,next,back);
   next.Click+=(s,e)=>{if(!ui.Busy)pending=Advance();};back.Click+=(s,e)=>{if(!ui.Busy&&step>0){step--;Render();}};cancel.Click+=(s,e)=>Close();
   project.TextChanged+=(s,e)=>PreviewWatermark();
   destination.TextChanged+=(s,e)=>{preview.Text="";preview.Visible=false;};
   secret.Text=Value(config,"secret");token.Text=Value(config,"token");secret.UseSystemPasswordChar=token.UseSystemPasswordChar=true;destination.Text=Value(config,"destination",Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),"LINE收件"));project.Text=Value(config,"project");
    installLocation.Text=Value(config,"installLocation",RequestedInstall);desktopShortcut.Text="建立桌面捷徑";desktopShortcut.Checked=Flag(config,"desktopShortcut",true);openBackend.Text="按「完成」後打開小幫手後台";openBackend.Checked=true;autoStart.Text="開機登入時自動打開小幫手後台";autoStart.Checked=false;installLocation.TextChanged+=(s,e)=>{riskApprovedLocation="";config["riskAcknowledged"]=false;};desktopShortcut.CheckedChanged+=(s,e)=>{config["desktopShortcut"]=desktopShortcut.Checked;if(approved){var installed=Read(Path.Combine(Root,"config.json"));installed["desktopShortcut"]=desktopShortcut.Checked;Save(Path.Combine(Root,"config.json"),installed);Shortcut(Value(ReadActive(),"payload"),desktopShortcut.Checked);}};
   foreach(var x in new[]{"日期","時間","傳送者","群組","序號","原始檔名"})naming.Items.Add(x,x!="群組"&&x!="原始檔名");preserve.Text="檔案訊息保留原檔名";preserve.Checked=true;sleep.Text="關閉目前電源計畫的插電與電池自動睡眠（選填）";sleep.Checked=false;
   minutes.DropDownStyle=count.DropDownStyle=ComboBoxStyle.DropDownList;minutes.Items.AddRange(new object[]{"只算下一張","5 分鐘","10 分鐘","30 分鐘"});minutes.SelectedIndex=1;count.Items.AddRange(new object[]{"1 張","5 張","10 張","不限"});count.SelectedIndex=3;
   secret.TextChanged+=(s,e)=>UpdateCredentials();token.TextChanged+=(s,e)=>UpdateCredentials();
   Render();if(evidence!=null){Directory.CreateDirectory(evidence);timer=new System.Windows.Forms.Timer{Interval=700};timer.Tick+=async (s,e)=>{timer.Stop();try{if(executeCi){int previous=step;CaptureEvidence();if(step==9){if(!desktopShortcut.Checked)throw new Exception("DESKTOP_SHORTCUT_DEFAULT_MISMATCH");string link=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk");SendMessage(desktopShortcut.Handle,0x00F5,IntPtr.Zero,IntPtr.Zero);if(desktopShortcut.Checked||File.Exists(link))throw new Exception("DESKTOP_SHORTCUT_CANCEL_FAILED");RecordButton("建立桌面捷徑／取消勾選","桌面捷徑已移除",CaptureForm(this,"desktop-shortcut-unchecked"));SendMessage(desktopShortcut.Handle,0x00F5,IntPtr.Zero,IntPtr.Zero);if(!desktopShortcut.Checked||!File.Exists(link))throw new Exception("DESKTOP_SHORTCUT_RECREATE_FAILED");RecordButton("建立桌面捷徑／重新勾選","桌面捷徑已建立",CaptureForm(this,"desktop-shortcut-checked"));CaptureDesktopShortcut();}next.Enabled=true;next.PerformClick();await pending;if(previous==9)return;if(step!=previous+1)throw new Exception("CI_INSTALL_NAVIGATION_FAILED");RecordButton(previous==8?"安裝":"下一步",previous==8?"真實隔離安裝完成，已進入完成頁":"前進第 "+(step+1)+" 頁",CaptureForm(this,"installed-next-from-"+(previous+1)));timer.Start();return;}if(step==2)CaptureCredentialEvidence();CaptureEvidence();CaptureButtonEvidence();if(step==9){cancel.PerformClick();}else{step++;Render();timer.Start();}}catch(Exception error){Save(Path.Combine(evidence,"wizard-error.json"),new Dictionary<string,object>{{"page",step+1},{"type",error.GetType().FullName},{"code",System.Text.RegularExpressions.Regex.IsMatch(error.Message,"^[A-Z_]+$")?error.Message:"WIZARD_EVIDENCE_FAILED"}});Environment.Exit(1);}};Shown+=(s,e)=>timer.Start();}
  }
  void CaptureCredentialEvidence(){
   string originalSecret=secret.Text,originalToken=token.Text;
   string validSecret=new string('a',32),validToken=new string('A',160)+"/fake+==";
   var results=new List<Dictionary<string,object>>();
   string[][] cases={new[]{"blank","","","請填妥"},new[]{"whitespace","  ","  ","請填妥"},new[]{"secret-only",validSecret,"","請填妥"},new[]{"token-only","",validToken,"請填妥"},new[]{"invalid","wrong-secret",validToken,"32 碼"},new[]{"invalid-token",validSecret,"wrong token","token 格式"},new[]{"filled",validSecret,validToken,"格式檢查完成"}};
   foreach(var item in cases){
    secret.Text=item[1];token.Text=item[2];Refresh();Update();
    bool expected=item[0]=="filled",enabled=IsWindowEnabled(next.Handle);var hint=new StringBuilder(512);GetWindowText(credentialHint.Handle,hint,512);
    if(next.Enabled!=expected||enabled!=expected||!hint.ToString().Contains(item[3])||!secret.UseSystemPasswordChar||!token.UseSystemPasswordChar)throw new Exception("WIZARD_CREDENTIAL_STATE_MISMATCH");
    string file="wizard-03-"+item[0]+"-drawtobitmap.png";
    using(var drawn=new Bitmap(Width,Height)){DrawToBitmap(drawn,new Rectangle(0,0,Width,Height));drawn.Save(Path.Combine(evidence,file));}
    next.PerformClick();bool advanced=step==3;if(advanced!=expected)throw new Exception("WIZARD_CREDENTIAL_NAVIGATION_MISMATCH");
    results.Add(new Dictionary<string,object>{{"case",item[0]},{"nextEnabled",enabled},{"hint",hint.ToString()},{"advanced",advanced},{"credentialsMasked",true},{"file",file}});
    if(advanced){step=2;Render();}
   }
   Save(Path.Combine(evidence,"credential-states.json"),results);secret.Text=originalSecret;token.Text=originalToken;
  }
  Dictionary<string,object> ComboEvidence(ComboBox combo){var state=new Dictionary<string,object>{{"selectedIndex",combo.SelectedIndex},{"selectedItem",combo.SelectedItem==null?"":combo.SelectedItem.ToString()},{"text",combo.Text},{"handleCreated",combo.IsHandleCreated}};if(step==5){int index=SendMessage(combo.Handle,0x0147,IntPtr.Zero,IntPtr.Zero).ToInt32();var item=new StringBuilder(256);if(index>=0)SendMessage(combo.Handle,0x0148,new IntPtr(index),item);var text=new StringBuilder(256);GetWindowText(combo.Handle,text,256);state["nativeSelectedIndex"]=index;state["nativeSelectedItem"]=item.ToString();state["nativeWindowText"]=text.ToString();}return state;}
  void CaptureEvidence(){
   Activate();BringToFront();Refresh();body.Refresh();Update();
   string prefix="wizard-"+(step+1).ToString("D2");var mode=ComboEvidence(minutes);var amount=ComboEvidence(count);
   var state=new Dictionary<string,object>{{"page",step+1},{"title",titles[step]},{"minutes",mode},{"count",amount},{"credentialsMasked",secret.UseSystemPasswordChar&&token.UseSystemPasswordChar},{"drawToBitmapFile",prefix+"-drawtobitmap.png"}};
   evidenceStates.Add(state);Save(Path.Combine(evidence,"wizard-state.json"),evidenceStates);
   if(step==5&&(minutes.SelectedIndex!=1||Convert.ToString(minutes.SelectedItem)!="5 分鐘"||count.SelectedIndex!=3||Convert.ToString(count.SelectedItem)!="不限"||Convert.ToInt32(mode["nativeSelectedIndex"])!=1||Convert.ToString(mode["nativeSelectedItem"])!="5 分鐘"||Convert.ToInt32(amount["nativeSelectedIndex"])!=3||Convert.ToString(amount["nativeSelectedItem"])!="不限"))throw new Exception("WIZARD_DEFAULTS_MISMATCH");
   using(var drawn=new Bitmap(Width,Height)){DrawToBitmap(drawn,new Rectangle(0,0,Width,Height));drawn.Save(Path.Combine(evidence,prefix+"-drawtobitmap.png"));}
   bool screen=false,printed=false;
   // 原生擷取呼叫成功不代表拍到精靈；候選圖只留診斷後綴，不再複製成 wizard-0X.png 證據。
   using(var bitmap=new Bitmap(Width,Height)){try{using(var graphics=Graphics.FromImage(bitmap)){graphics.CopyFromScreen(Location,Point.Empty,Size,CopyPixelOperation.SourceCopy);}bitmap.Save(Path.Combine(evidence,prefix+"-screen.png"));screen=true;}catch{state["screenCaptureError"]="COPY_FROM_SCREEN_FAILED";}}
   using(var bitmap=new Bitmap(Width,Height)){using(var graphics=Graphics.FromImage(bitmap)){IntPtr dc=graphics.GetHdc();try{printed=PrintWindow(Handle,dc,0);}finally{graphics.ReleaseHdc(dc);}}if(printed)bitmap.Save(Path.Combine(evidence,prefix+"-printwindow.png"));}
   state["screenCaptureSucceeded"]=screen;state["printWindowSucceeded"]=printed;state["nativeCaptureCandidateMethod"]=screen?"Graphics.CopyFromScreen":printed?"user32.PrintWindow":"none";state["nativeDesktopVerified"]=false;state["primaryCaptureMethod"]="Control.DrawToBitmap";Save(Path.Combine(evidence,"wizard-state.json"),evidenceStates);
   if(!screen&&!printed)throw new Exception("WIZARD_NATIVE_CAPTURE_FAILED");
  }
  string CaptureForm(Form form,string name){string file="button-"+name+"-drawtobitmap.png";form.Refresh();form.Update();using(var image=new Bitmap(form.Width,form.Height)){form.DrawToBitmap(image,new Rectangle(0,0,form.Width,form.Height));image.Save(Path.Combine(evidence,file));}return file;}
  void RecordButton(string key,string result,string file){buttonActions.Add(new Dictionary<string,object>{{"page",step+1},{"button",key},{"result",result},{"file",file},{"actualClick",true}});Save(Path.Combine(evidence,"button-actions.json"),buttonActions);}
  void ShowDocument(bool tutorial){
    string filename=tutorial?"LINE拍照收件小幫手_教學.pdf":"使用前須知.txt",resource=tutorial?"line-tutorial.pdf":"before-use.txt";
   string folder=Path.Combine(Path.GetTempPath(),"LINEPhotoInbox-docs-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(folder);string file=Path.Combine(folder,filename);
    using(var stream=System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)){if(stream==null)throw new Exception("DOCUMENT_MISSING");if(tutorial){using(var output=File.Create(file))stream.CopyTo(output);}else using(var reader=new StreamReader(stream,Encoding.UTF8))File.WriteAllText(file,reader.ReadToEnd(),new UTF8Encoding(false));}
    if(tutorial){documentOpened=file;var opened=Process.Start(new ProcessStartInfo(file){UseShellExecute=true});if(evidence!=null){System.Threading.Thread.Sleep(2500);string shot="button-line-tutorial-default-pdf.png";var bounds=Screen.PrimaryScreen.Bounds;using(var image=new Bitmap(bounds.Width,bounds.Height)){using(var graphics=Graphics.FromImage(image))graphics.CopyFromScreen(bounds.Location,Point.Empty,bounds.Size,CopyPixelOperation.SourceCopy);image.Save(Path.Combine(evidence,shot));}RecordButton("帳號申請與設定教學",filename+"（系統預設 PDF 程式）",shot);try{if(opened!=null&&!opened.HasExited)opened.CloseMainWindow();}catch{}}return;}
   documentOpened=file;using(var viewer=new Form()){
    var readerUi=new Paper(viewer,"使用前須知","使用文件");viewer.StartPosition=FormStartPosition.CenterParent;
    readerUi.Heading("使用前須知","檔案："+filename);readerUi.Reset();
    var text=new TextBox{AccessibleName="使用前須知全文",Text=File.ReadAllText(file,Encoding.UTF8),Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical};
    readerUi.Put(text,Math.Max(90,(int)((readerUi.Body.Height-readerUi.Px(40))*100.0/readerUi.Px(100))));readerUi.Done();
    var close=new Button{Text="關閉"};close.Click+=(s,e)=>viewer.Close();readerUi.Actions(null,close);viewer.CancelButton=close;viewer.Shown+=(s,e)=>text.Select(0,0);
     System.Windows.Forms.Timer t=null;if(evidence!=null){t=new System.Windows.Forms.Timer{Interval=350};t.Tick+=(s,e)=>{t.Stop();string shot=CaptureForm(viewer,"before-use");RecordButton("開啟隨包使用文件",filename,shot);close.PerformClick();};viewer.Shown+=(s,e)=>t.Start();}viewer.ShowDialog(this);if(t!=null)t.Dispose();
   }
  }
  bool ConfirmRisk(string reason){
   using(var warning=new Form()){
    var dialog=new Paper(warning,"程式安裝位置風險","安裝精靈",null,true);
    dialog.Heading("程式安裝位置風險","建議改選本機硬碟，確保開機時能收件。",-1,true);
    dialog.Reset();dialog.Note(reason+"。","warn");
    dialog.Note("開機時磁碟未接上、尚未登入或同步時，背景服務可能起不來，收不到資料。\n建議改選本機硬碟；只有了解風險並按下同意，才會繼續。");dialog.Done();
    var yes=new Button{Text="我了解，仍要使用",DialogResult=DialogResult.OK};var no=new Button{Text="取消，重新選擇",DialogResult=DialogResult.Cancel};dialog.Actions(no,yes,null,true);
    System.Windows.Forms.Timer t=null;if(evidence!=null){t=new System.Windows.Forms.Timer{Interval=350};t.Tick+=(s,e)=>{t.Stop();string choice=modalChoice=="accept"?"accept":"cancel";string file=CaptureForm(warning,"risk-"+choice);if(choice=="accept")yes.PerformClick();else no.PerformClick();RecordButton(choice=="accept"?yes.Text:no.Text,"按下一步開出風險警告；實按後 DialogResult="+warning.DialogResult+"："+reason,file);};warning.Shown+=(s,e)=>t.Start();}var result=warning.ShowDialog(this);if(t!=null)t.Dispose();return result==DialogResult.OK;
   }
  }
  bool PinnedProgram {get{return replaceRetained||RecordedThisRun!=null;}}
  bool CheckProgramLocation(){
   try{
#if D_DRIVE
    LayoutGate();
#endif
    CheckData();
    if(PinnedProgram&&!String.Equals(installLocation.Text,RecordedThisRun??RequestedInstall,StringComparison.OrdinalIgnoreCase))throw new Exception("INSTALL_LOCATION_CHANGED");
    CheckProgram(installLocation.Text,destination.Text,PinnedProgram);
    string reason=RiskReason(installLocation.Text);if(reason!=""&&!String.Equals(riskApprovedLocation,installLocation.Text,StringComparison.OrdinalIgnoreCase)){if(!ConfirmRisk(reason))return false;riskApprovedLocation=installLocation.Text;}
    config["installLocation"]=Path.GetFullPath(installLocation.Text).TrimEnd('\\');config["riskAcknowledged"]=reason==""||riskApprovedLocation==installLocation.Text;RequestedInstall=(string)config["installLocation"];Install=ResolvedLocation(RequestedInstall);return true;
   }catch(Exception error){
    string candidate=null;
#if !D_DRIVE
    if(!PinnedProgram&&error.Message!="INSTALL_DATA_UNSAFE"&&evidence==null){
     try{candidate=SuggestProgram(installLocation.Text,destination.Text);}
     catch(Exception check){ShowLocationError(FriendlyLocationError(check));return false;}
    }
#endif
    ShowLocationError(FriendlyLocationError(error),candidate);return false;
   }
  }
  internal static void SetupSuggestion(Paper paper,Form dialog,string candidate){
   paper.Note("建議的程式位置（不會更改收件位置）","field");
   paper.Note(candidate,"info");paper.Done();
   var use=new Button{Text="使用建議位置",DialogResult=DialogResult.OK};
   var cancelChoice=new Button{Text="返回",DialogResult=DialogResult.Cancel};
   paper.Actions(cancelChoice,use);dialog.CancelButton=cancelChoice;
  }
  void ShowLocationError(string message,string candidate=null){
   using(var dialog=new Form()){
    var paper=new Paper(dialog,"位置檢查未完成","安裝精靈",null,true);
    paper.Heading("位置檢查未完成","請確認資料夾位置後再繼續。",-1,true);
    paper.Reset();paper.Note(message,"warn");
    if(candidate!=null){
     SetupSuggestion(paper,dialog,candidate);
     if(dialog.ShowDialog(this)==DialogResult.OK){
      installLocation.Text=candidate;step=0;Render();
     }
     return;
    }
    paper.Done();
    var ok=new Button{Text=evidence==null?"確定":"重新選擇",DialogResult=DialogResult.OK};paper.Actions(null,ok);dialog.CancelButton=ok;
    if(evidence==null){dialog.ShowDialog(this);return;}
    var t=new System.Windows.Forms.Timer{Interval=350};t.Tick+=(s,e)=>{t.Stop();string file=CaptureForm(dialog,"overlap-error");RecordButton("位置檢查",message,file);ok.PerformClick();};dialog.Shown+=(s,e)=>t.Start();dialog.ShowDialog(this);t.Dispose();}
  }
  [System.Runtime.InteropServices.DllImport("user32.dll")]static extern IntPtr GetLastActivePopup(IntPtr parent);
  [System.Runtime.InteropServices.DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr window,out NativeRect rect);
  [System.Runtime.InteropServices.DllImport("user32.dll")]static extern bool PostMessage(IntPtr window,uint message,IntPtr word,IntPtr data);
  [System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)]static extern bool DrawIconEx(IntPtr dc,int x,int y,IntPtr icon,int width,int height,uint frame,IntPtr background,uint flags);
  [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]struct NativeRect{public int Left,Top,Right,Bottom;}
  void ChooseFolder(TextBox field,string key){
   using(var chooser=new FolderBrowserDialog{Description=field==installLocation?"請選上層資料夾，精靈會建立 LINEPhotoInbox 專用資料夾":"選擇資料夾",ShowNewFolderButton=field!=installLocation,SelectedPath=Directory.Exists(field.Text)?field.Text:""}){
    System.Windows.Forms.Timer t=null;if(evidence!=null){t=new System.Windows.Forms.Timer{Interval=600};t.Tick+=(s,e)=>{t.Stop();IntPtr popup=GetLastActivePopup(Handle);NativeRect rect;if(popup==Handle||!GetWindowRect(popup,out rect))throw new Exception("FOLDER_DIALOG_NOT_OPEN");string file="button-"+key+"-native.png";using(var image=new Bitmap(Math.Max(1,rect.Right-rect.Left),Math.Max(1,rect.Bottom-rect.Top))){using(var g=Graphics.FromImage(image)){IntPtr dc=g.GetHdc();try{if(!PrintWindow(popup,dc,0))throw new Exception("FOLDER_DIALOG_CAPTURE_FAILED");}finally{g.ReleaseHdc(dc);}}image.Save(Path.Combine(evidence,file));}RecordButton(key,"已開啟 Windows FolderBrowserDialog；取消後保留原路徑",file);PostMessage(popup,0x0010,IntPtr.Zero,IntPtr.Zero);};}if(t!=null)t.Start();if(chooser.ShowDialog(this)==DialogResult.OK)field.Text=field==installLocation?Path.Combine(chooser.SelectedPath,Name):chooser.SelectedPath;if(t!=null)t.Dispose();}
  }
  void CaptureDesktopShortcut(){
   if(!Ci()||!executeCi||!approved||!Flag(config,"synthetic",false))throw new Exception("CI_EVIDENCE_REQUIRES_CI");
   string file=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),"LINE 拍照收件小幫手.lnk"),opened=Path.Combine(evidence,"desktop-shortcut-opened.png");
   if(!File.Exists(file)||File.Exists(opened))throw new Exception("DESKTOP_SHORTCUT_EVIDENCE_CONTEXT_INVALID");
   var link=(IShellLinkW)(object)new ShellLink();string originalArguments="";bool changed=false;
   try{
    var persist=(System.Runtime.InteropServices.ComTypes.IPersistFile)link;persist.Load(file,0);
    var target=new StringBuilder(32768);var arguments=new StringBuilder(32768);var iconPath=new StringBuilder(32768);int iconIndex;
    link.GetPath(target,32768,IntPtr.Zero,0);link.GetArguments(arguments,32768);link.GetIconLocation(iconPath,32768,out iconIndex);originalArguments=arguments.ToString();
    string expectedTarget=Path.Combine(Install,"ServiceHost.exe"),expectedIcon=Path.Combine(Value(ReadActive(),"payload"),"app","photo-inbox","assets","app.ico");
    if(!String.Equals(target.ToString(),expectedTarget,StringComparison.OrdinalIgnoreCase)||originalArguments!="--desktop"||!String.Equals(iconPath.ToString(),expectedIcon,StringComparison.OrdinalIgnoreCase)||iconIndex!=0||!File.Exists(iconPath.ToString()))throw new Exception("DESKTOP_SHORTCUT_READBACK_MISMATCH");
    var row=new Dictionary<string,object>{{"shortcut",file},{"target",target.ToString()},{"argumentsBefore",originalArguments},{"iconLocation",iconPath.ToString()},{"iconIndex",iconIndex},{"invocation","ShellExecute actual .lnk; temporary CI-only argument"},{"nativeDesktopScreenshot",false}};
    using(var inspection=new Form{Text="捷徑 IconLocation 解碼檢視（非桌面截圖）",Size=new Size(840,400),StartPosition=FormStartPosition.CenterParent,Font=Font,Icon=Icon}){
     using(var actualIcon=new Icon(iconPath.ToString(),new Size(48,48))){Bitmap decoded;using(var raster=new Bitmap(64,64,System.Drawing.Imaging.PixelFormat.Format32bppArgb)){using(var graphics=Graphics.FromImage(raster)){graphics.Clear(Color.White);IntPtr dc=graphics.GetHdc();try{if(!DrawIconEx(dc,8,8,actualIcon.Handle,48,48,0,IntPtr.Zero,3))throw new Exception("SHORTCUT_ICON_DECODE_FAILED");}finally{graphics.ReleaseHdc(dc);}}decoded=new Bitmap(raster);}row["iconRenderer"]="user32.DrawIconEx from read-back IconLocation; independently cloned bitmap; not Shell desktop screenshot";var picture=new PictureBox{Left=25,Top=25,Width=64,Height=64,Image=decoded,SizeMode=PictureBoxSizeMode.CenterImage};var text=new TextBox{Left=25,Top=110,Width=775,Height=225,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Text="實際桌面捷徑："+file+"\r\n目標："+target+"\r\n參數："+originalArguments+"\r\nIconLocation："+iconPath+"\r\nIconIndex："+iconIndex+"\r\n此圖是原生 COM 讀回 IconLocation 後解碼檢視，不是 Shell 繪製或 Windows 桌面畫面。"};inspection.Controls.AddRange(new Control[]{picture,text});inspection.Show(this);Application.DoEvents();string shot=CaptureForm(inspection,"desktop-shortcut-shell-readback");row["shellReadbackFile"]=shot;inspection.Close();picture.Image.Dispose();}
    }
    link.SetArguments(originalArguments+" --ci-shortcut-evidence="+Quote(opened));persist.Save(file,true);changed=true;
    Process.Start(new ProcessStartInfo(file){UseShellExecute=true});
    DateTime end=DateTime.UtcNow.AddSeconds(60);while(!File.Exists(opened)&&DateTime.UtcNow<end){Thread.Sleep(250);Application.DoEvents();}
    if(!File.Exists(opened))throw new Exception("DESKTOP_SHORTCUT_OPEN_EVIDENCE_MISSING");
    row["openedFile"]="desktop-shortcut-opened.png";row["opened"]=true;RecordButton("桌面捷徑","實際 ShellExecute 桌面 .lnk 開啟安裝後 Electron；擷取首窗後退出","desktop-shortcut-opened.png");
    link.SetArguments(originalArguments);persist.Save(file,true);changed=false;var restored=new StringBuilder(32768);link.GetArguments(restored,32768);if(restored.ToString()!=originalArguments)throw new Exception("DESKTOP_SHORTCUT_ARGUMENTS_NOT_RESTORED");row["argumentsAfter"]=restored.ToString();row["argumentsRestored"]=true;Save(Path.Combine(evidence,"desktop-shortcut.json"),row);
   }finally{if(changed){link.SetArguments(originalArguments);((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Save(file,true);}System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link);}
  }
  void CaptureButtonEvidence(){
   if(capturingButtons)return;capturingButtons=true;int original=step;try{
    foreach(var pair in pageButtons.ToArray()){pair.Value.PerformClick();if(pair.Key=="check-destination")RecordButton(pair.Value.Text,preview.Text,CaptureForm(this,"destination-check"));}
    if(step==0){string saved=installLocation.Text;installLocation.Text=Path.Combine(Path.GetTempPath(),"OneDrive","安裝位置 空白");modalChoice="cancel";next.Enabled=true;next.PerformClick();bool cancelled=step==0;RecordButton("下一步／風險取消","取消後仍在第 "+(step+1)+" 頁",CaptureForm(this,"risk-cancel-result"));modalChoice="accept";next.Enabled=true;next.PerformClick();bool accepted=step==1;RecordButton("下一步／風險同意","同意後前進第 "+(step+1)+" 頁",CaptureForm(this,"risk-accept-result"));if(!cancelled||!accepted)throw new Exception("RISK_CONFIRMATION_MISMATCH");step=0;Render();installLocation.Text=destination.Text;next.Enabled=true;next.PerformClick();if(step!=0)throw new Exception("OVERLAP_NOT_BLOCKED");RecordButton("下一步／資料重疊","重疊被擋，仍在第1頁",CaptureForm(this,"overlap-result"));installLocation.Text=saved;}
    if(step>0){back.Enabled=true;back.PerformClick();RecordButton("上一步","返回第 "+(step+1)+" 頁",CaptureForm(this,"back-from-"+(original+1)));step=original;Render();}
    if(step<8){string ss=secret.Text,tt=token.Text;if(step==2){secret.Text=new string('a',32);token.Text=new string('A',160)+"/fake+==";}next.Enabled=true;next.PerformClick();if(step!=original+1)throw new Exception("NEXT_BUTTON_DID_NOT_ADVANCE");RecordButton("下一步","前進第 "+(step+1)+" 頁",CaptureForm(this,"next-from-"+(original+1)));step=original;secret.Text=ss;token.Text=tt;Render();}
    else{RecordButton(step==8?"安裝":"開啟後台","須由實際隔離安裝／安裝後後台流程補證；本逐頁流程不執行安裝",CaptureForm(this,"requires-installed-flow-"+(step+1)));buttonActions[buttonActions.Count-1]["actualClick"]=false;Save(Path.Combine(evidence,"button-actions.json"),buttonActions);}
    if(step==9){RecordButton("退出","已呼叫實際退出；視窗關閉讀回於 FormClosed",CaptureForm(this,"exit-before-close"));FormClosed+=(s,e)=>{buttonActions[buttonActions.Count-1]["closed"]=true;Save(Path.Combine(evidence,"button-actions.json"),buttonActions);};}
   }finally{capturingButtons=false;}
  }
  readonly Label firstHint=new Label(),secondHint=new Label(),watermark=new Label();
  readonly Panel sample=new Panel();
  Button PageButton(string key,string text,Action action){
   return pageButtons[key]=ui.Link(text,action);
  }
  void Render(){
   ui.Reset();pageButtons.Clear();
   string[] summary={"先確認電腦符合需求，再選擇程式安裝位置。","準備好帳號和兩組金鑰再繼續。","請貼上 LINE 官方帳號的兩組金鑰。","選擇要存放照片和附件的資料夾。","選擇檔名要包含哪些資訊。","設定一次拍照模式的時間與張數上限。","輸入工程名稱，預覽右下角的浮水印。","收件時請保持電腦開機連網。","確認服務與連線方式後，按「安裝」。","請開啟後台，分別核對通道、webhook 與憑證。"};
#if D_DRIVE
   summary[0]="D 槽獨立安裝。請先確認原磁碟與收件位置。";
#endif
   ui.Heading(titles[step],summary[step],step);
   back.Enabled=step>0;next.Text=step==9?"完成":step==8?"安裝":"下一步";next.Enabled=evidence==null;
   ui.Style(next,true);AcceptButton=next;
   switch(step){
    case 0:
     if(startupNotice!="")ui.Note(startupNotice,"warn");
     ui.Note("LINE 拍照收件小幫手｜Windows 10／11 x64\n需要管理員權限；收件時保持開機連網。","field");
     ui.Note("！ 本版未購買程式簽章；請核對來源完整性，依 Windows 提示及公司 IT 規定處理。","warn");
     PageButton("before-use","開啟隨包使用文件",()=>ShowDocument(false));
#if D_DRIVE
     installLocation.ReadOnly=true;
     ui.Field("D 槽獨立模式｜程式位置（約需 1 GB）",installLocation);
     ui.Note(@"設定與加密憑證放在 D:\LINEPhotoInbox\Data，個人外觀放在 Profiles。","info");
     ui.Note("照片請放在專用目錄以外。原有 C 槽資料不會搬移。");
     ui.Note("安裝會在系統碟 Program Files 建立受保護的入口，可通往整顆原 D 槽。移除時解除掛載。","warn");
     ui.More("本版只使用原 D 槽。找不到原磁碟，或安全檢查失敗時會停止，不會切回 C 槽。");break;
#else
     ui.Field("程式安裝位置（約需 1 GB，與收件位置分開）",installLocation);
     installLocation.ReadOnly=PinnedProgram;
     if(!PinnedProgram)PageButton("choose-install","選擇資料夾",()=>ChooseFolder(installLocation,"choose-install"));
     ui.Note(PinnedProgram?"沿用原有的安裝位置。":"建議直接按「下一步」。精靈會檢查位置並建立受保護的專用資料夾。");
     ui.More("隨身碟、記憶卡、網路／NAS、OneDrive 或同步資料夾在開機時可能無法使用，背景服務會起不來、收不到資料。選用前會再次警告。");break;
#endif
    case 1:
     ui.Note("請依附帶教學準備 LINE 官方帳號及 Messaging API。\n準備 Channel secret、長期 Channel access token。","field");
     ui.Note("尚未準備好請退出；此頁不代表已連接 LINE。\n請勿沿用其他正式 Bot 的憑證。","warn");
     ui.Note("在 LINE Developers 設定 Use webhook 及 webhook 重送。");
     PageButton("line-tutorial","帳號申請與設定教學",()=>ShowDocument(true));
     ui.More("精靈完成後仍須核對通道、webhook 及憑證各別狀態。");break;
    case 2:
     ui.Field("Channel secret（本機 Windows 加密保存）",secret);ui.Put(firstHint,38);
     ui.Field("Channel access token（不寫 .env 或日誌）",token);ui.Put(secondHint,38);
     ui.Put(credentialHint,78);UpdateCredentials();
     ui.Note("此頁只檢查輸入格式，不需先測試連線。");
     ui.More("第 9 頁分別檢查通道、webhook 與憑證狀態。完成後請在後台確認實際連線。");break;
    case 3:
     ui.Field("收件根目錄（預設取 Windows 文件已知資料夾）",destination);
     PageButton("choose-destination","選擇資料夾",()=>ChooseFolder(destination,"choose-destination"));
     PageButton("check-destination","檢查權限／空間與預覽",CheckDestination);
     if(preview.Text!=""){preview.Visible=true;ui.Put(preview);}
     ui.Note("NAS／OneDrive 可作附件目的地；服務身分必須可存取。\n設定與索引保留在本機，不能把同步當作完整備份。","warn");break;
    case 4:
     ui.Note("勾選檔名組合（至少包含日期、時間、傳送者、序號或原始檔名之一）","field");
     naming.AccessibleName="檔名組合";naming.IntegralHeight=false;ui.Put(naming,170);ui.Put(preserve);
     ui.Note("會清理禁用字元並避免同名覆寫。");
     ui.More("範例：20261128_090000_示範使用者_1.jpg\n浮水印另存：20261128_090000_示範使用者_1_浮水印.jpg");break;
    case 5:
     ui.Field("模式時間（預設 5 分鐘）",minutes);ui.Field("張數（預設不限；仍有時間上限）",count);
     ui.Note("時間／張數任一先達就結束。「只算下一張」另有 30 分鐘安全逾時。","info");
     ui.Note("模式中相簿／轉傳照片無法可靠辨識，也會加浮水印。","warn");break;
    case 6:
     ui.Field("工程名稱（由管理者自行填寫）",project);
     ui.Note("預設開啟：收到時間、工程名稱、位置／工項\n預設關閉：拍攝者、備註、LOGO");
     ui.Put(sample,160);sample.AccessibleName="浮水印位置示意";
     if(!SystemInformation.HighContrast){sample.BackColor=Color.FromArgb(80,112,125);watermark.BackColor=Color.FromArgb(40,40,40);watermark.ForeColor=Color.White;}
     watermark.UseMnemonic=false;watermark.AutoEllipsis=true;
     watermark.SetBounds(sample.Width/2,sample.Height/2,sample.Width/2,sample.Height/2);
     sample.Controls.Add(watermark);PreviewWatermark();
     ui.Note("右下角、半透明底框，最大寬高各不超過照片 50%。");
     ui.More("進階版型、LOGO 與自訂欄位請在後台浮水印設計器設定。");break;
    case 7:
     ui.Note("將註冊 Windows SCM 開機自啟服務（LocalSystem），並設定失敗自動重啟。\n關閉後台不停止收件；服務只監聽 127.0.0.1。");
     ui.Note("不論是否關閉睡眠，都會註冊開機自啟服務。","warn");
     ui.Put(sleep,54);
     ui.Note("不勾會保留目前設定。電腦睡眠時會停止收件，醒來後可能無法補收。\n勾選才會將兩項睡眠逾時設為 0 並讀回確認。","info");break;
    case 8:
     ui.Note("按［安裝］後建立背景服務，保存憑證並檢查本機健康狀態。\n"+(sleep.Checked?"將關閉插電與電池自動睡眠。":"保留目前的睡眠設定。"),"field");
  #if D_DRIVE
     ui.Note("本版只使用原 D 槽。會啟動 Quick Tunnel，網址變更時更新本安裝 webhook。");
#else
     ui.Note("一般安裝會全自動啟動 Quick Tunnel；網址變更時更新本安裝 webhook。");
#endif
     ui.Note(Flag(config,"synthetic",false)?"目前為雲端合成驗收：Quick Tunnel 停用、正式 LINE 停用。\n通道：停用　webhook：未接通　憑證：假憑證未驗證":"通道：等待背景服務　webhook：尚未核對　憑證：尚未驗證\n本機服務啟動不代表 LINE 已接通；完成後請在後台核對三項各別狀態。","warn");
     ui.More("不需 Cloudflare 帳號，不要求輸入終端指令。");break;
    case 9:
     ui.Note("本機服務："+(approved?"已啟動並核對版本":"尚未安裝（此為逐頁畫面驗收）")+"\n通道／webhook／憑證："+(Flag(config,"synthetic",false)?"雲端驗收停用，尚未接通 LINE":"請開啟後台分別核對；未核對前尚未就緒"),"info");
     ui.Note("連線不保證 24 小時不中斷。關機、睡眠、斷網可能永久漏收；媒體也可能過期。\n未簽章 Windows 警告及公司管控請依文件與 IT 政策處理。","warn");
     ui.Note("注意磁碟空間並自行備份，群組啟用前需取得同意。");
     ui.Put(openBackend);ui.Put(autoStart);ui.Put(desktopShortcut);
     ui.More("「收到時間」不證明拍攝時間；LINE 原圖不一定是相機原檔。\n模式內相簿／轉傳照片可能加印。\n回傳浮水印照片的暫時網址 24 小時失效，已存照片保留。");break;
   }
   ui.Done();
  }
  void PreviewWatermark(){
   watermark.Text="收到時間：2026-11-28 09:00\n工程名稱："+project.Text+"\n位置／工項：";
   watermark.AccessibleName=watermark.Text;
  }
  void Failure(Exception error){
   string code=System.Text.RegularExpressions.Regex.IsMatch(error.Message,@"\A[A-Z_]{1,80}\z")?error.Message:"INSTALL_FAILED";
   int target=-1;string action="",reason="",advice="請依隨包文件檢查權限、公司原則與儲存位置後重試。";
   switch(code){
    case "INSTALL_DATA_UNSAFE":reason=FriendlyLocationError(error);advice="請聯絡管理員或使用另一台受管理的電腦。";break;
    case "INSTALL_FOLDER_OCCUPIED":case "INSTALL_PARENT_MISSING":case "INSTALL_LOCATION_CHANGED":
    case "INSTALL_RESERVED_NAME_OCCUPIED":case "INSTALL_VERSION_NAME_OCCUPIED":
    case "INSTALL_ANCESTOR_UNSAFE":case "INSTALL_LOCATION_INVALID":case "INSTALL_OVERLAPS_DATA":
    case "INSTALL_RISK_CONFIRMATION_REQUIRED":
     target=0;action="回到安裝位置";reason=FriendlyLocationError(error);advice="請回到第一頁重新檢查安裝位置。";break;
    case "DESTINATION_INVALID":case "DESTINATION_PATH_INVALID":case "DESTINATION_NOT_DIRECTORY":
    case "DESTINATION_INSIDE_INSTALL":case "DESTINATION_INSIDE_INTERNAL_DATA":case "INSTALL_OVERLAPS_RECEIPTS":
     target=3;action="回到存檔位置";reason=FriendlyLocationError(error);advice="請改選可寫入且與程式和設定分開的收件資料夾。";break;
    case "CREDENTIALS_REQUIRED":
     target=2;action="回到 LINE 憑證";reason="缺少必要的金鑰或格式不正確。";advice="請重新核對兩欄金鑰。";break;
    case "INSTALL_DOWNGRADE_BLOCKED":reason=FriendlyLocationError(error);advice="請改用同版修復包或較新的安裝包。";break;
    case "SLEEP_POLICY_NOT_APPLIED":
     sleep.Checked=false;target=7;action="回到背景與電源";reason="未能完成睡眠設定。"+error.Data["sleepState"];
     advice="已變更的項目不會自動還原。請檢查 Windows 電源設定，或保留現況、不勾選再繼續。";break;
    case "SERVICE_HEALTH_FAILED":reason="本機服務健康檢查未通過。";break;
    case "PAYLOAD_HASH_MISMATCH":reason="程式檔案雜湊值不符。";advice="請重新核對安裝包來源與完整性。";break;
    case "INSTALL_BUSY":reason="已有其他安裝作業正在執行。";advice="請等候其他作業完成後重試。";break;
    default:
     if(code.StartsWith("INSTALL_D_",StringComparison.Ordinal)){
      reason=FriendlyLocationError(error);
      advice="請記下原因代碼 "+code+"，關閉精靈並保留現況。請勿換碟、變更權限或自行刪除資料夾。";
      next.Enabled=false;back.Enabled=false;AcceptButton=cancel;
     }else reason="安裝時發生錯誤，無法確認原因。";
     break;
   }
   ui.Reset();ui.Heading("安裝未完成","請先查看原因，再決定如何處理。",step,true);
   ui.Note("！ "+reason,"error");ui.Note("目前狀態","field");
   ui.Note("這次安裝未完成。無法確認還原結果或 LINE 連線狀態。");
   ui.Note("下一步","field");ui.Note(advice);
   if(target>=0){
    var fix=ui.Link(action,()=>{step=target;Render();},true);
    AcceptButton=fix;ui.Style(next);fix.Select();
   }else AcceptButton=back.Enabled?back:cancel;
   ui.More("這次失敗的原因代碼："+code+"\n"+reason+"\n"+advice);
   ui.Done();
  }
  void CheckDestination(){try{var c=new Dictionary<string,object>{{"destination",destination.Text},{"secret","probe"},{"token","probe"}};Native.Validate(c);var drive=new DriveInfo(Path.GetPathRoot(destination.Text));preview.Text="可寫入；可用空間："+(drive.AvailableFreeSpace/1024/1024/1024)+" GB\n預覽："+Path.Combine(destination.Text,"一對一","示範使用者","2026-11-28","20261128_090000_示範使用者_1.jpg");}catch{preview.Text="位置無法寫入或超過 128 碼元，請重新選擇。";}Render();body.ScrollControlIntoView(preview);}
  async Task Advance(){try{if((step==0||step==3||step==8)&&!CheckProgramLocation())return;if(step==2&&CredentialError(secret.Text,token.Text)!=""){UpdateCredentials();return;}if(step==3){config["destination"]=destination.Text;var test=new Dictionary<string,object>{{"destination",destination.Text},{"secret",secret.Text},{"token",token.Text}};Native.Validate(test);}if(step==4&&(naming.CheckedIndices.Count==0||(naming.CheckedIndices.Count==1&&naming.GetItemChecked(3))))throw new Exception("請勾選有效的檔名組合。");
    if(step==8){config["desktopShortcut"]=desktopShortcut.Checked;config["secret"]=secret.Text;config["token"]=token.Text;bool disableSleepNow=sleep.Checked;config["destination"]=destination.Text;config["port"]=18947;config["mode"]=new Dictionary<string,object>{{"minutes",minutes.SelectedIndex==0?(object)"next":new int[]{0,5,10,30}[minutes.SelectedIndex]},{"count",count.SelectedIndex==3?null:(object)new int[]{1,5,10}[count.SelectedIndex]}};string[] keys={"date","time","sender","group","sequence","original"};config["naming"]=new Dictionary<string,object>{{"parts",naming.CheckedIndices.Cast<int>().Select(i=>keys[i]).ToArray()},{"preserveFileName",preserve.Checked}};config["project"]=project.Text;ui.BusyPage("正在安裝","請保持電腦開機連網，等候安裝完成。",step);try{await ui.Run(()=>InstallWizard(config,replaceRetained,disableSleepNow));}catch(Exception error){Failure(error);return;}approved=true;config.Remove("secret");config.Remove("token");secret.Text=token.Text="";}
   if(step==9){if(executeCi){var active=ReadActive();string p=Value(active,"payload"),extra=" --ci-open-backend-evidence="+Quote(Path.Combine(evidence,"opened-backend.png"));var child=Process.Start(new ProcessStartInfo(Path.Combine(p,"electron","electron.exe"),Quote(Path.Combine(p,"app","photo-inbox","desktop","main.mjs"))+" --installed-root="+Quote(Root)+extra){UseShellExecute=true});if(child==null||!child.WaitForExit(60000)||!File.Exists(Path.Combine(evidence,"opened-backend.png")))throw new Exception("BACKEND_OPEN_EVIDENCE_MISSING");RecordButton("完成","CI 隔離環境啟動安裝後 Electron 並擷取首窗；實機以 ServiceHost.exe --desktop 啟動","opened-backend.png");}else{SetAutoStart(autoStart.Checked);if(openBackend.Checked)LaunchBackend();}Close();return;}step++;Render();
  }catch(Exception e){MessageBox.Show(e.Message.StartsWith("INSTALL_")||e.Message.StartsWith("DESTINATION_")?FriendlyLocationError(e):System.Text.RegularExpressions.Regex.IsMatch(e.Message,"^[A-Z_]+$")?"未完成："+e.Message:e.Message,"請檢查設定",MessageBoxButtons.OK,MessageBoxIcon.Warning);}}
 }
}
