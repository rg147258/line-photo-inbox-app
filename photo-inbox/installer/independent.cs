// #44. Compiled only into the dedicated D-drive package. No option, environment
// variable, config file or registry string can supply an arbitrary installation path.
#if D_DRIVE
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

static partial class Native {
 internal static class Independent {
  internal const string Drive=@"D:\", Home=Drive+Name, App=Home+@"\App", Data=Home+@"\Data", Profiles=Home+@"\Profiles";
  internal const string Format="independent-d-v1";
  const string LegacyRegistration=@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\"+Name;
  const string ServiceKey=@"SYSTEM\CurrentControlSet\Services\"+Name;
  const string ValueName="Binding";
  static readonly string[] Roots={Home,App,Data,Profiles};
  static readonly string[] Fields={"format","volume","drive","home","app","data","profiles","anchor","entry"};
  // Windows mounts the original volume in an otherwise empty, protected
  // directory. This is the only reparse point the installer manages.
  internal static readonly string Anchor=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Name+".Volume");
  internal static readonly string Point=Path.Combine(Anchor,"Disk");
  static bool mounted;
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
  static extern bool SetVolumeMountPointW(string point,string volume);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
  static extern bool DeleteVolumeMountPointW(string point);
  [DllImport("advapi32.dll",ExactSpelling=true)]
  static extern uint GetSecurityInfo(SafeFileHandle file,int type,uint flags,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl,out IntPtr descriptor);
  [DllImport("advapi32.dll",ExactSpelling=true)]
  static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
  [DllImport("kernel32.dll",ExactSpelling=true)]
  static extern IntPtr LocalFree(IntPtr pointer);
  static void EntrySecurity(SafeFileHandle file){
   IntPtr descriptor;
   if(GetSecurityInfo(file,1,5,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,out descriptor)!=0||descriptor==IntPtr.Zero)throw Refuse("ENTRY");
   try{
    uint size=GetSecurityDescriptorLength(descriptor);
    if(size==0||size>65536)throw Refuse("ENTRY");
    var bytes=new byte[size];Marshal.Copy(descriptor,bytes,0,bytes.Length);
    var acl=new DirectorySecurity();acl.SetSecurityDescriptorBinaryForm(bytes,AccessControlSections.Owner|AccessControlSections.Access);
    CheckPrivateAcl(acl);
   }finally{LocalFree(descriptor);}
  }
  static string EntryId(string path,bool mayMount,bool keep){
   // OPEN_REPARSE_POINT + READ_CONTROL reads the entry itself, never the
   // mounted disk's ACL. Its file ID must survive both attach and detach.
   var handle=CreateFile(path,0x20000,keep?3u:7u,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
   try{
    FileIdentityInfo info;
    if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||(info.attributes&0x10)==0||
       (!mayMount&&(info.attributes&0x400)!=0)||(info.indexHigh==0&&info.indexLow==0))throw Refuse("ENTRY");
    EntrySecurity(handle);
    if(keep){leases.Add(handle);handle=null;}
    return Digest(String.Format(System.Globalization.CultureInfo.InvariantCulture,"{0}|{1}:{2}:{3}:{4}:{5}",
      path.ToUpperInvariant(),info.volume,info.indexHigh,info.indexLow,info.creationHigh,info.creationLow));
   }finally{if(handle!=null)handle.Dispose();}
  }
  internal static void MatchMount(string expected,string observed,string finalRoot){
   if(!ValidVolume(expected)||!Same(expected,observed)||!Same(expected,finalRoot))throw Refuse("MOUNT");
  }
  static bool EntryState(string volume){
   DirectPath(Anchor);
   var entries=Directory.GetFileSystemEntries(Anchor);
   if(entries.Length!=1||!Same(entries[0],Point))throw Refuse("ENTRY");
   var attributes=File.GetAttributes(Point);
   if((attributes&FileAttributes.Directory)==0)throw Refuse("ENTRY");
   if((attributes&FileAttributes.ReparsePoint)==0){
    if(Directory.EnumerateFileSystemEntries(Point).Any())throw Refuse("ENTRY");
    return false;
   }
   var target=new StringBuilder(128);
   if(!GetVolumeNameForVolumeMountPointW(Point+"\\",target,target.Capacity))throw Refuse("MOUNT");
   using(var root=CreateFile(Point+"\\",0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)){
    if(root.IsInvalid)throw Refuse("MOUNT");
    MatchMount(volume,target.ToString(),HandlePath(root));
   }
   foreach(string path in Roots){
    using(var file=CreateFile(Path.Combine(Point,path.Substring(3)),0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)){
     if(file.IsInvalid||!Same(HandlePath(file),BindPath(volume,path)))throw Refuse("MOUNT");
    }
   }
   return true;
  }
  internal static void RequireDetachedState(bool interactive,bool active,bool occupied,bool registrations){
   if(!interactive||active||occupied||registrations)throw Refuse("DETACHED");
  }
  static void CheckDetached(bool interactive){
   using(var key=Registry.LocalMachine.OpenSubKey(LegacyRegistration)){
    RequireDetachedState(interactive,HasActive()||File.Exists(Path.Combine(Data,"transaction.json")),
      Directory.EnumerateFileSystemEntries(App).Any()&&!PendingCleanupOnly(App),
      key!=null||ServiceExists()||AutoStartEnabled());
   }
  }
  internal static void ChangeEntry(bool attach,Func<bool> read,Func<bool> apply){
   // Refuse a duplicate / unexpected state. Both probes verify the target.
   if(read()==attach||!apply()||read()!=attach)throw Refuse("MOUNT");
  }
  static void Attach(){
   Verify();
   if(mounted)return;
   CheckDetached(Args!=null&&Args.Length==0);
   string volume=Value(binding,"volume");
   ChangeEntry(true,()=>EntryState(volume),()=>SetVolumeMountPointW(Point+"\\",volume));
   mounted=true;Verify();
  }
  internal static void Detach(){
   lock(Sync){
    Verify();CheckDetached(true);
    if(!mounted)throw Refuse("MOUNT");
    ChangeEntry(false,()=>EntryState(Value(binding,"volume")),()=>DeleteVolumeMountPointW(Point+"\\"));
    mounted=false;Verify();
   }
  }
  static readonly object Sync=new object();
  // Launch only through the verified Windows mounted folder.
  // Keep non-delete-sharing handles for the lifetime of this process as well.
  static readonly List<SafeFileHandle> leases=new List<SafeFileHandle>();
  static Dictionary<string,object> binding;
  static string initialVolume;
  static bool lost;
  static bool Same(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
  static Exception Refuse(string reason){return new Exception("INSTALL_D_"+reason);}
  static string Digest(string value){
   using(var input=new MemoryStream(Encoding.UTF8.GetBytes(value)))return HashStream(input);
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
  static extern bool GetVolumeNameForVolumeMountPointW(string path,StringBuilder name,int length);

  internal static bool ValidVolume(string volume){
   return volume!=null&&System.Text.RegularExpressions.Regex.IsMatch(volume,@"\A\\\\\?\\Volume\{[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\}\\\z");
  }
  static string HandlePath(SafeFileHandle handle){
   var s=new StringBuilder(32768);
   uint length=GetFinalPathNameByHandle(handle,s,(uint)s.Capacity,1);
   if(length==0||length>=s.Capacity)throw Refuse("OFFLINE");
   return s.ToString();
  }
  internal static string Volume(){
   var disk=new DriveInfo(Drive);
   var name=new StringBuilder(128);
   if(!disk.IsReady||disk.DriveType!=DriveType.Fixed||!Same(disk.DriveFormat,"NTFS")||
      !GetVolumeNameForVolumeMountPointW(Drive,name,name.Capacity)||!ValidVolume(name.ToString()))throw Refuse("OFFLINE");
   using(var handle=CreateFile(Drive,0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)){
    if(handle.IsInvalid||!Same(HandlePath(handle),name.ToString()))throw Refuse("VOLUME");
   }
   return name.ToString();
  }
  internal static string BindPath(string volume,string path){
   if(!ValidVolume(volume)||String.IsNullOrEmpty(path)||
      !(Same(path,Home)||path.StartsWith(Home+"\\",StringComparison.OrdinalIgnoreCase))||
      path.IndexOfAny(new[]{'/', '"','\r','\n','\0'})>=0||path.Substring(2).Contains(":")||
      path.Substring(3).Split('\\').Any(part=>part==""||part.EndsWith(".")||part.EndsWith(" "))||
      !Same(Path.GetFullPath(path),path))throw Refuse("PATH");
   return volume+path.Substring(3);
  }
  internal static string Bound(string path){
   lock(Sync){
    if(binding==null||lost||!mounted)throw Refuse("BINDING");
    string volume=Value(binding,"volume");
    BindPath(volume,path); // reject non-canonical or foreign names
    return Path.Combine(Point,path.Substring(3));
   }
  }
  internal static void CheckReceipt(string requested,string resolved){
   if(Overlap(Home,requested)||Overlap(Home,resolved)||Overlap(Anchor,requested)||Overlap(Anchor,resolved))throw new Exception("DESTINATION_INSIDE_INTERNAL_DATA");
  }
  internal static void CheckRecord(Dictionary<string,object> record,Dictionary<string,object> actual){
   if(record==null||record.Count!=Fields.Length||actual==null||actual.Count!=Fields.Length||
      Value(record,"format")!=Format||!ValidVolume(Value(record,"volume")))throw Refuse("BINDING");
   foreach(string field in Fields){
    string value=Value(record,field);
    if(!record.ContainsKey(field)||!(record[field] is string)||!actual.ContainsKey(field)||!Same(value,Value(actual,field))||
       (field!="volume"&&field!="format"&&!System.Text.RegularExpressions.Regex.IsMatch(value,@"\A[0-9a-fA-F]{64}\z")))
     throw Refuse("CHANGED");
   }
  }
  static string Stamp(string path,string volume,bool keep){
   var h=CreateFile(path,0,keep?3u:7u,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
   try{
    FileIdentityInfo info;
    if(h.IsInvalid||!GetFileInformationByHandle(h,out info)||(info.attributes&0x410)!=0x10||
       (info.indexHigh==0&&info.indexLow==0)||!Same(HandlePath(h),Same(path,Drive)?volume:BindPath(volume,path)))
     throw Refuse("CHANGED");
    string stamp=Digest(String.Format(System.Globalization.CultureInfo.InvariantCulture,"{0}:{1}:{2}:{3}:{4}",
      info.volume,info.indexHigh,info.indexLow,info.creationHigh,info.creationLow));
    if(keep){leases.Add(h);h=null;}
    return stamp;
   }finally{if(h!=null)h.Dispose();}
  }
  static Dictionary<string,object> SnapshotIds(string volume,bool keep){
   var result=new Dictionary<string,object>{{"format",Format},{"volume",volume},{"drive",Stamp(Drive,volume,false)}};
   for(int i=0;i<Roots.Length;i++)result[Fields[3+i]]=Stamp(Roots[i],volume,keep);
   result["anchor"]=EntryId(Anchor,false,keep);
   result["entry"]=EntryId(Point,true,false);
   return result;
  }

  internal static RegistrySecurity AnchorAcl(){
   var acl=new RegistrySecurity();
   acl.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;;KA;;;SY)(A;;KA;;;BA)");
   return acl;
  }
  internal static void CheckAnchorAcl(RegistrySecurity acl){
   var owner=(SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier));
   if(!acl.AreAccessRulesProtected||owner==null||!owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid))throw Refuse("REGISTRY");
   var expected=new HashSet<string>{"S-1-5-18","S-1-5-32-544"};
   foreach(RegistryAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
    if(rule.IsInherited||rule.AccessControlType!=AccessControlType.Allow||rule.RegistryRights!=RegistryRights.FullControl||
       !expected.Remove(rule.IdentityReference.Value))throw Refuse("REGISTRY");
   }
   if(expected.Count!=0)throw Refuse("REGISTRY");
  }
  static Dictionary<string,object> ReadBinding(){
   using(var key=Registry.LocalMachine.OpenSubKey(IndependentKey,false)){
    if(key==null)return null;
    CheckAnchorAcl(key.GetAccessControl());
    if(key.ValueCount!=1||key.SubKeyCount!=0||key.GetValueKind(ValueName)!=RegistryValueKind.String)throw Refuse("BINDING");
    string value=key.GetValue(ValueName,null,RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
    if(String.IsNullOrEmpty(value)||value.Length>2048)throw Refuse("BINDING");
    var record=new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Dictionary<string,object>>(value);
    CheckRecord(record,record);return record;
   }
  }
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
  static extern int RegCreateKeyExW(SafeRegistryHandle key,string subkey,int reserved,string cls,int options,int access,
       ref SecurityAttributes security,out SafeRegistryHandle result,out int disposition);
  static void Register(Dictionary<string,object> record){
   var bin=AnchorAcl().GetSecurityDescriptorBinaryForm();
   var pin=GCHandle.Alloc(bin,GCHandleType.Pinned);
   try{
    var security=new SecurityAttributes{length=Marshal.SizeOf(typeof(SecurityAttributes)),descriptor=pin.AddrOfPinnedObject()};
    SafeRegistryHandle handle;int disposition;
    using(var machine=RegistryKey.OpenBaseKey(RegistryHive.LocalMachine,RegistryView.Registry64)){
     int status=RegCreateKeyExW(machine.Handle,IndependentKey,0,null,0,(int)RegistryRights.FullControl|0x100,ref security,out handle,out disposition);
     using(handle){
      if(status!=0||disposition!=1)throw Refuse("REGISTRY");
      using(var key=RegistryKey.FromHandle(handle,RegistryView.Registry64)){
       CheckAnchorAcl(key.GetAccessControl());
       key.SetValue(ValueName,Json.Serialize(record),RegistryValueKind.String);key.Flush();
      }
     }
    }
   }finally{pin.Free();}
   CheckRecord(ReadBinding(),record);
  }

  internal static bool CanLog(){
   if(!RootTrusted)return false;
   try{Verify();return true;}catch{return false;}
  }
  internal static void CheckNewState(bool occupied,bool legacy,bool hasService,bool registered,bool unattended){
   if(occupied)throw Refuse("OCCUPIED");
   if(legacy||hasService||registered)throw Refuse("CONFLICT");
   if(unattended)throw Refuse("MISSING");
  }
  internal static void CheckBase(){
   if(!Same(Install,App)||!Same(Root,Data)||!Same(RequestedInstall,App))
    throw Refuse("PATH");
   // The system supplies the service manager, OS libraries and machine policy.
   // A second disk is not a reason to trust an unsafe Windows parent.
   try{
    if(Same(Path.GetPathRoot(Environment.SystemDirectory),Drive))throw Refuse("SYSTEM");
    AssertInstallAncestors(Path.Combine(Environment.SystemDirectory,Name));
    string system=Path.GetPathRoot(Environment.SystemDirectory);
    if(!Same(Path.GetPathRoot(Anchor),system)||!Same(new DriveInfo(system).DriveFormat,"NTFS"))throw Refuse("SYSTEM");
    DirectPath(Anchor);
   }catch(Exception error){throw new Exception("INSTALL_D_SYSTEM",error);}
   string volume=Volume();
   if(initialVolume!=null&&!Same(initialVolume,volume))throw Refuse("VOLUME");
   DirectPath(Home); // includes #43 owner, root identity and child-control checks
   if(initialVolume==null)initialVolume=volume;
  }
  static void Fresh(bool attended){
   CheckBase();
   foreach(string path in ShortcutPaths()){
    AssertInstallAncestors(path);
    if(File.Exists(path)||Directory.Exists(path))throw Refuse("OCCUPIED");
   }
   bool legacy=ExistingDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),Name));
   using(var key=Registry.LocalMachine.OpenSubKey(LegacyRegistration))
    CheckNewState(ExistingDirectory(Home)||ExistingDirectory(Anchor),legacy,ServiceExists(),key!=null||AutoStartEnabled(),!attended);
  }
  internal static void Enter(bool attended){
   lock(Sync){
    if(lost)throw Refuse("OFFLINE");
    if(binding!=null){Verify();return;}
    CheckBase();
    var record=ReadBinding();
    if(record==null){Fresh(attended);return;}
    string volume=Volume();
    if(!Same(Value(record,"volume"),volume))throw Refuse("VOLUME");
    foreach(string path in Roots)DirectPath(path);
    CheckRecord(record,SnapshotIds(volume,true));
    mounted=EntryState(volume);
    if(!mounted)CheckDetached(attended);
    binding=record;
    Verify();
   }
  }
  internal static bool Registered {get{return binding!=null;}}
  internal static void Verify(){
   lock(Sync){
    if(lost||binding==null)throw Refuse("BINDING");
    try{
     CheckBase();
     CheckRecord(binding,ReadBinding());
     CheckRecord(binding,SnapshotIds(Volume(),false));
     if(mounted!=EntryState(Value(binding,"volume")))throw Refuse("MOUNT");
     foreach(string path in Roots)DirectPath(path);
     AssertRestricted(Home);AssertInstallPermissions();
     CheckPrivateAcl(new DirectoryInfo(Data).GetAccessControl());
     CheckPrivateAcl(new DirectoryInfo(Profiles).GetAccessControl());
     foreach(string entry in Directory.GetFileSystemEntries(Home))
      if(!Roots.Skip(1).Any(x=>Same(entry,x)))throw Refuse("OCCUPIED");
     if(!File.Exists(Path.Combine(Data,".inbox-directory")))throw Refuse("BINDING");
     RejectReparse(Path.Combine(Data,".inbox-directory"));
    }catch{lost=true;RootTrusted=false;throw;}
   }
  }
  internal static void ExpectUnconfigured(){
   Verify();
   if(Directory.GetFileSystemEntries(Data).Any(x=>Path.GetFileName(x)!=".inbox-directory"&&Path.GetFileName(x)!="installer-status.txt")||
      Directory.EnumerateFileSystemEntries(Profiles).Any()||
      (Directory.EnumerateFileSystemEntries(App).Any()&&!PendingCleanupOnly(App)))throw Refuse("UNOWNED");
   using(var k=Registry.LocalMachine.OpenSubKey(LegacyRegistration))
    if(k!=null||ServiceExists()||AutoStartEnabled())throw Refuse("CONFLICT");
  }
  internal static void ProgramChoice(string selected,bool registered){
   if(!Same(selected,App))throw Refuse("PATH");
   if(!Registered){
    if(registered||ExistingDirectory(Home))throw Refuse("OCCUPIED");
    CheckBase();return;
   }
   Verify();
   if(!registered&&Directory.EnumerateFileSystemEntries(App).Any()&&!PendingCleanupOnly(App))throw Refuse("OCCUPIED");
  }
  internal static DirectorySecurity ProgramAcl(bool container){
   var acl=PrivateAcl();
   acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),
     container?FileSystemRights.Traverse:FileSystemRights.ReadAndExecute,
     container?InheritanceFlags.None:InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,
     PropagationFlags.None,AccessControlType.Allow));
   return acl;
  }
  internal static void Prepare(bool interactive){
   lock(Sync){
    if(Registered){Attach();return;}
    Fresh(interactive);
    if(ReadBinding()!=null)throw Refuse("CONFLICT");
    string volume=Volume();
    // Nothing is reused or re-ACL'd if an exclusive creation fails.
    CreateProtected(Home,ProgramAcl(true));
    CreateProtected(App,ProgramAcl(false));
    CreateProtected(Data,PrivateAcl());
    CreateProtected(Profiles,PrivateAcl());
    CheckPrivateAcl(new DirectoryInfo(Data).GetAccessControl());
    CheckPrivateAcl(new DirectoryInfo(Profiles).GetAccessControl());
    AssertInstallPermissions();
    using(File.Open(Path.Combine(Data,".inbox-directory"),FileMode.CreateNew,FileAccess.Write,FileShare.None)){}
    CreateProtected(Anchor,PrivateAcl());CreateProtected(Point,PrivateAcl());
    var created=SnapshotIds(volume,true);
    if(!Same(volume,Volume()))throw Refuse("VOLUME");
    Register(created);binding=created;Attach();
   }
  }
  internal static string ProfileLeaf(SecurityIdentifier user){
   if(user==null||user.IsWellKnown(WellKnownSidType.LocalSystemSid)||user.IsWellKnown(WellKnownSidType.AnonymousSid))
    throw Refuse("PROFILE");
   return "user-"+Digest(Format+"|"+user.Value).ToLowerInvariant();
  }
  internal static string DesktopProfile(){
   Verify();
   string leaf;
   using(var principal=WindowsIdentity.GetCurrent()){
    if(!new WindowsPrincipal(principal).IsInRole(WindowsBuiltInRole.Administrator))throw Refuse("PROFILE");
    leaf=ProfileLeaf(principal.User);
   }
   string path=Path.Combine(Profiles,leaf);
   if(!ExistingDirectory(path)){
    CreateProtected(path,PrivateAcl());
    using(File.Open(Path.Combine(path,".inbox-profile"),FileMode.CreateNew,FileAccess.Write,FileShare.None)){}
   }
   CheckProfile(path);
   return path;
  }
  // No privileged startup command may depend solely on the current drive letter.
  internal static void CheckTask(dynamic task){
   Verify();
   dynamic d=task.Definition;
   if(d.Actions.Count!=1||d.Principal.LogonType!=3||d.Principal.RunLevel!=1)throw Refuse("TASK");
   dynamic a=d.Actions.Item(1);
   if(a.Type!=0||!Same((string)a.Path,AutoStartHost())||(string)a.Arguments!="--desktop --auto-start"||
       !Same((string)a.WorkingDirectory,Bound(App)))throw Refuse("TASK");
  }
  internal static void CheckUninstallKey(RegistryKey key){
   string command=Quote(Bound(Path.Combine(App,"Uninstall.exe")));
   if(!Same(key.GetValue("InstallLocation","") as string,App)||
      !Same(key.GetValue("UninstallString","",RegistryValueOptions.DoNotExpandEnvironmentNames) as string,command)||
      !Same(key.GetValue("QuietUninstallString","",RegistryValueOptions.DoNotExpandEnvironmentNames) as string,command+" /S"))
    throw Refuse("UNINSTALL");
  }
  internal static void CheckShortcut(string file){
   Verify();
   RejectReparse(file);AssertSingleFile(file);
   var link=(IShellLinkW)(object)new ShellLink();
   try{
    ((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Load(file,0);
    var target=new StringBuilder(32768);var arguments=new StringBuilder(32768);var folder=new StringBuilder(32768);
    link.GetPath(target,target.Capacity,IntPtr.Zero,4);link.GetArguments(arguments,arguments.Capacity);link.GetWorkingDirectory(folder,folder.Capacity);
    if(!Same(target.ToString(),AutoStartHost())||arguments.ToString()!="--desktop"||!Same(folder.ToString(),Bound(App)))throw Refuse("SHORTCUT");
   }finally{Marshal.FinalReleaseComObject(link);}
  }
  internal static void CheckExistingCommands(){
   Verify();
   if(ServiceExists())CheckServiceImage();
   using(var key=Registry.LocalMachine.OpenSubKey(LegacyRegistration)){
    if(key!=null)CheckUninstallKey(key);
   }
   AutoStartEnabled(); // validate any existing action before overwriting/removing it
   foreach(string path in ShortcutPaths()){
    AssertInstallAncestors(path);
    if(File.Exists(path))CheckShortcut(path);
    else if(Directory.Exists(path))throw Refuse("SHORTCUT");
   }
  }
  internal static IEnumerable<string> ShortcutPaths(){
   const string file="LINE 拍照收件小幫手.lnk";
   yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory),file);
   yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms),Name,file);
  }
  internal static void CheckProgramRecord(string selected,string physical){
   if(!Same(App,selected)||!Same(App,physical))throw Refuse("PATH");
  }
  internal static void CheckMode(string[] args){
   if(args.Length==0)return;
   if(args.Length==1&&new[]{"/S","--desktop","--independent-profile","--restart","--service","--auto-start-enable","--auto-start-disable","--auto-start-status"}.Contains(args[0]))return;
   if(args.Length==2&&args[0]=="--desktop"&&args[1]=="--auto-start")return;
   if(args.Length==2&&(args[0]=="--encrypt"||args[0]=="--decrypt")&&Same(args[1],Path.Combine(Data,"credentials.bin")))return;
   if(args.Length==3&&args[0]=="--import-publish")return;
   throw Refuse("MODE");
  }
  internal static void ScrubLauncher(System.Diagnostics.ProcessStartInfo start){
   start.EnvironmentVariables.Remove("NODE_OPTIONS");start.EnvironmentVariables.Remove("NODE_PATH");
   start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");start.EnvironmentVariables.Remove("ELECTRON_NO_ATTACH_CONSOLE");
  }
  internal static string SystemTool(string file){
   if(file!="sc.exe"&&file!="powercfg.exe")throw Refuse("SYSTEM");
   return Path.Combine(Environment.SystemDirectory,file);
  }
  internal static string ProcessLocation(string file){
   string prefix=Bound(App)+"\\";
   return file.StartsWith(prefix,StringComparison.OrdinalIgnoreCase)?Path.Combine(App,file.Substring(prefix.Length)):file;
  }
  internal static void CheckCurrentHost(){
   Verify();
   string exe=System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
   if(!Same(exe,Bound(Path.Combine(App,"ServiceHost.exe"))))throw Refuse("HOST");
   using(var file=CreateFile(exe,0,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
    if(file.IsInvalid||!Same(HandlePath(file),BindPath(Value(binding,"volume"),Path.Combine(App,"ServiceHost.exe"))))throw Refuse("HOST");
   }
  }
  internal static void CheckActivePackage(){
   Verify();
   var current=ReadActive();
   string payload=Value(current,"payload");
   if(Value(current,"version")!=Version||!ManagedVersion(Version))throw Refuse("VERSION");
   DirectPath(payload);ValidateOwnedTree(payload);
   string file=Path.Combine(payload,"app","package.json");
   if(Value(Read(file),"photoInboxLayout")!=Format||
     HashFile(Path.Combine(payload,"ServiceHost.exe"))!=HashFile(Path.Combine(App,"ServiceHost.exe")))throw Refuse("PACKAGE");
  }
  internal static void RequireService(string expectedHost,string image,string account){
   if(!Same(image,Quote(expectedHost)+" --service")||!Same(account,"LocalSystem"))throw Refuse("SERVICE");
  }
  internal static void CheckServiceImage(){
   Verify();
   using(var key=Registry.LocalMachine.OpenSubKey(ServiceKey)){
    if(key==null)throw Refuse("SERVICE");
    string actual=key.GetValue("ImagePath","",RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
    RequireService(Bound(Path.Combine(App,"ServiceHost.exe")),actual,key.GetValue("ObjectName","") as string);
   }
  }
  // Scope every rollback to an exact installation, including the entry IDs.
  internal static string BindingDigest(Dictionary<string,object> record){
   CheckRecord(record,record);
   return Digest(String.Join("|",Fields.Select(field=>Value(record,field).ToUpperInvariant())));
  }
  internal static void CheckTransaction(Dictionary<string,object> record){
   Verify();
   if(Value(record,"layout")!=Format||Value(record,"installation")!=BindingDigest(binding))
    throw Refuse("RECOVERY");
  }
  internal static void StampTransaction(string file,object value){
   Verify();
   if(!Same(file,Path.Combine(Data,"transaction.json"))&&!Same(file,Path.Combine(Data,"install-location.json")))return;
   var record=(Dictionary<string,object>)value;
   if(record.ContainsKey("installation")||record.ContainsKey("layout"))CheckTransaction(record);
   record["layout"]=Format;record["installation"]=BindingDigest(binding);
  }
  internal static void RequireBackupPath(string root,string backup){
   if(String.IsNullOrEmpty(backup)||!Same(Path.GetDirectoryName(Path.GetFullPath(backup)),root)||
     !Same(Path.GetFullPath(backup),backup)||
     !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(backup),@"\Arollback-[0-9a-f]{32}\z"))throw Refuse("RECOVERY");
  }
  static string[] SnapshotFiles={"config.json","credentials.bin","initialized","management.token"};
  static string TreeDigest(string directory){
   RejectReparse(directory);
   var rows=new List<string>();
   foreach(string name in Directory.GetFileSystemEntries(directory).OrderBy(s=>s,StringComparer.Ordinal)){
    RejectReparse(name);
    bool folder=Directory.Exists(name);
    if(!folder)AssertSingleFile(name);
    rows.Add((folder?"D":"F")+Path.GetFileName(name)+"|"+(folder?TreeDigest(name):HashFile(name)));
   }
   return Digest(String.Join("\n",rows));
  }
  internal static string SnapshotDigest(string backup){
   var values=new List<string>();
   foreach(string name in SnapshotFiles.Concat(new[]{"previous-installer.bin","data"})){
    string path=Path.Combine(backup,name);
    if(!File.Exists(path)&&!Directory.Exists(path)){values.Add(name+"|-");continue;}
    RejectReparse(path);
    if((name=="data")!=Directory.Exists(path))throw Refuse("RECOVERY");
    if(name!="data")AssertSingleFile(path);
    values.Add(name+"|"+(name=="data"?TreeDigest(path):HashFile(path)));
   }
   return Digest(String.Join("\n",values));
  }
  internal static void CheckBackup(string root,string backup,string installation){
   RequireBackupPath(root,backup);CheckInventory(backup);
   var manifest=Read(Path.Combine(backup,"complete.json"));
   if(!Flag(manifest,"ready",false)||Value(manifest,"layout")!=Format||
      Value(manifest,"installation")!=installation||Value(manifest,"digest")!=SnapshotDigest(backup))
    throw Refuse("RECOVERY");
  }
  internal static void SealBackup(string backup){
   Verify();RequireBackupPath(Data,backup);
   string prior=Path.Combine(App,"Uninstall.exe"),copy=Path.Combine(backup,"previous-installer.bin");
   if(File.Exists(prior)){
    RejectReparse(prior);AssertSingleFile(prior);File.Copy(prior,copy);
    if(HashFile(prior)!=HashFile(copy))throw Refuse("RECOVERY");
   }
   Save(Path.Combine(backup,"complete.json"),new Dictionary<string,object>{
    {"ready",true},{"layout",Format},{"installation",BindingDigest(binding)},{"digest",SnapshotDigest(backup)}});
   ValidateBackup(backup);
  }
  internal static void ValidateBackup(string backup){
   Verify();CheckBackup(Data,backup,BindingDigest(binding));
  }
  internal static void RestoreCommands(string backup,string payload,string version,bool desktop){
   ValidateBackup(backup);
   string prior=Path.Combine(backup,"previous-installer.bin"),destination=Path.Combine(App,"Uninstall.exe");
   if(File.Exists(prior)){
    File.Copy(prior,destination,true);
    if(HashFile(prior)!=HashFile(destination))throw Refuse("RECOVERY");
    RegisterInstalledLayout(payload,destination,version);
   }else if(File.Exists(destination)){
    // The previous installation had no registered uninstaller. Never leave
    // an unverified, newer copy in service and pretend the restore succeeded.
    throw Refuse("RECOVERY");
   }
   RestrictInstallRoot();
   Shortcut(payload,desktop);
   CheckExistingCommands();
  }
  static bool Matches(string name,string pattern){
   return System.Text.RegularExpressions.Regex.IsMatch(name,@"\A(?:"+pattern+@")\z");
  }
  internal static bool OwnedRuntime(string relative,bool folder){
   // Internal queues, generated preview/samples and SQLite sidecars only.
   if(folder)return relative=="staging"||relative==@"staging\public-images"||relative=="previews"||relative=="samples";
   return Matches(relative,@"photo-inbox\.sqlite(?:-wal|-shm|-journal)?")||
    Matches(relative,@"staging\\[0-9a-f]{64}(?:\.part(?:\.ready)?|\.txt\.ready|\.watermark\.part\.jpg)")||
    Matches(relative,@"staging\\public-images\\[a-zA-Z0-9_-]{43}\.jpg")||
    Matches(relative,@"previews\\[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg")||
    Matches(relative,@"samples\\(?:landscape|portrait|logo)\.png");
  }
  internal static void CheckRuntime(string root,string dir){
   RejectReparse(dir);
   foreach(string item in Directory.GetFileSystemEntries(dir)){
    RejectReparse(item);
    bool folder=Directory.Exists(item);
    if(!OwnedRuntime(item.Substring(root.Length+1),folder))throw Refuse("UNOWNED");
    if(folder)CheckRuntime(root,item);else AssertSingleFile(item);
   }
  }
  internal static void CheckInventory(string dir){
   RejectReparse(dir);
   foreach(string file in Directory.GetFileSystemEntries(dir)){
    RejectReparse(file);
    string name=Path.GetFileName(file);
    if(name=="data"&&Directory.Exists(file)){CheckRuntime(file,file);continue;}
    if(Directory.Exists(file)||(!SnapshotFiles.Contains(name)&&name!="complete.json"&&name!="previous-installer.bin"))
     throw Refuse("UNOWNED");
    AssertSingleFile(file);
   }
  }
  internal static void CheckManagedFolders(){
   Verify();
   string versions=Path.Combine(App,"versions");
   if(!Directory.Exists(versions))return;
   RejectReparse(versions);
   foreach(string folder in Directory.GetFileSystemEntries(versions)){
    RejectReparse(folder);
    string version=Path.GetFileName(folder);
    if(!Directory.Exists(folder)||!ManagedVersion(version)||!Matches(version,@"\d+\.\d+\.\d+"))throw Refuse("UNOWNED");
    CheckPayload(folder);
   }
  }
  internal static void CheckPayload(string folder){
   RejectReparse(folder);
   string manifest=Path.Combine(folder,"payload-sha256.json");
   RejectReparse(manifest);AssertSingleFile(manifest);
   var index=Json.Deserialize<Dictionary<string,string>>(File.ReadAllText(manifest));
   var known=new HashSet<string>(StringComparer.OrdinalIgnoreCase){manifest};
   foreach(string entry in index.Keys){
    string path=Path.GetFullPath(Path.Combine(folder,entry));
    if(!path.StartsWith(folder+"\\",StringComparison.OrdinalIgnoreCase)||!known.Add(path))throw Refuse("UNOWNED");
   }
   // ValidateOwnedTree has already rejected all links and foreign owners.
   var stack=new Stack<string>();stack.Push(folder);
   while(stack.Count>0){
    foreach(string item in Directory.GetFileSystemEntries(stack.Pop())){
     RejectReparse(item);
     if(Directory.Exists(item)){
      if(!known.Any(p=>p.StartsWith(item+"\\",StringComparison.OrdinalIgnoreCase)))throw Refuse("UNOWNED");
      stack.Push(item);
     }else if(!known.Contains(item))throw Refuse("UNOWNED");
    }
   }
   VerifyPayload(folder);
  }
  internal static bool IsOwnedData(string name,bool folder){
   if(folder)return name=="data"||
    System.Text.RegularExpressions.Regex.IsMatch(name,@"\A(?:failed|rollback)-[0-9a-f]{32}\z");
   return new[]{".inbox-directory","config.json","credentials.bin","initialized","management.token",
    "install-location.json","pending-initial.json","health.json","health.tmp","service-status.txt","installer-status.txt",
    "transaction.json","release-check.json","restart-result.json","update-result.json"}.Contains(name);
  }
  internal static void CheckProfile(string path){
   DirectPath(path);CheckPrivateAcl(new DirectoryInfo(path).GetAccessControl());
   string marker=Path.Combine(path,".inbox-profile");
   if(!File.Exists(marker))throw Refuse("PROFILE");
   RejectReparse(marker);AssertSingleFile(marker);
  }
  internal static void CheckCleanup(){
   Verify();CheckPrivateEntries(Data,true);CheckPrivateEntries(Profiles,true);
   foreach(string item in Directory.GetFileSystemEntries(Data)){
    bool directory=Directory.Exists(item);
    if(!IsOwnedData(Path.GetFileName(item),directory))throw Refuse("UNOWNED");
    if(directory){
     if(Path.GetFileName(item)=="data")CheckRuntime(item,item);
     else CheckInventory(item);
    }
   }
   foreach(string path in Directory.GetFileSystemEntries(Profiles)){
    if(!Directory.Exists(path)||!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(path),@"\Auser-[0-9a-f]{64}\z"))throw Refuse("UNOWNED");
    CheckProfile(path);
    // A profile is a dedicated Chromium data store. Unexpected user media
    // are never claimed, even under an otherwise valid per-account folder.
    foreach(string f in Directory.EnumerateFiles(path,"*",SearchOption.AllDirectories))
     if(Matches(Path.GetExtension(f).ToLowerInvariant(),@"\.(?:jpe?g|png|gif|webp|heic|mp4|mov|txt|pdf)"))throw Refuse("UNOWNED");
   }
  }
  internal static void ClearOwnedSettings(UninstallResult result){
   // Leave only the non-secret machine binding and directory identity marker.
   // Removing the installation record last makes a partial cleanup detectable.
   CheckCleanup();
   foreach(string path in Directory.GetFileSystemEntries(Profiles))DeleteInternalEntry(path,result.Failures);
   foreach(string item in Directory.GetFileSystemEntries(Data)){
    string name=Path.GetFileName(item);
    if(name==".inbox-directory"||name=="install-location.json")continue;
    if(!IsOwnedData(name,Directory.Exists(item)))throw Refuse("UNOWNED");
    DeleteInternalEntry(item,result.Failures);
   }
   if(result.Failures.Count!=0)throw Refuse("CLEANUP");
   Verify();
   File.Delete(Path.Combine(Data,"install-location.json"));
   if(Directory.GetFileSystemEntries(Data).Length!=1||Directory.EnumerateFileSystemEntries(Profiles).Any())throw Refuse("CLEANUP");
  }
  internal static void RetireUninstaller(string file){
   Verify();
   string pending=Path.Combine(App,".uninstall-cleaning-"+Guid.NewGuid().ToString("N")+".exe");
   if(!MoveFileEx(Bound(file),Bound(pending),0)||File.Exists(file)||!File.Exists(pending))throw new Exception("UNINSTALL_SELF_RENAME_FAILED");
   // No drive-letter-wide or directory-level pending deletes on D.
   if(!MoveFileEx(BindPath(Value(binding,"volume"),pending),null,4))throw new Exception("UNINSTALL_SELF_CLEANUP_FAILED");
  }
 }
}
#endif
