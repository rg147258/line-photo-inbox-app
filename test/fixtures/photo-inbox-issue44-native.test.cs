using System;
using System.IO;
using System.Collections.Generic;
using System.Security.AccessControl;
using System.Security.Principal;
using D = Native.Independent;

// Synthetic policies and isolated temp files. This fixture cannot mount a volume,
// install a service, change power settings or access a Windows credential.
class Issue44NativeTests {
 static int total;
 const string First=@"\\?\Volume{11111111-aaaa-4aaa-8aaa-111111111111}\";
 const string Other=@"\\?\Volume{22222222-bbbb-4bbb-8bbb-222222222222}\";
 static void Check(bool ok){if(!ok)throw new Exception("assert "+total);total++;}
 static void Deny(Action action,string code){
  try{action();}catch(Exception error){if(error.Message!=code)throw;total++;return;}
  throw new Exception("missing "+code+" test "+total);
 }
 static Dictionary<string,object> Record(){
  var r=new Dictionary<string,object>{{"volume",First},{"format",D.Format}};
  foreach(var key in new[]{"drive","home","app","data","profiles","anchor","entry"})r[key]=new string('c',64);
  return r;
 }
 static void Lifecycle(){
  string trial=Path.Combine(Path.GetTempPath(),"pi44-"+Guid.NewGuid().ToString("N"));
  string receipts=Path.Combine(trial,"receipts"),data=Path.Combine(trial,"Data"),live=Path.Combine(data,"data");
  string backup=Path.Combine(data,"rollback-"+new string('1',32)),copy=Path.Combine(backup,"data");
  Directory.CreateDirectory(receipts);Directory.CreateDirectory(live);Directory.CreateDirectory(copy);
  string photo=Path.Combine(receipts,"image.jpg"),text=Path.Combine(receipts,"note.txt");
  File.WriteAllText(photo,"original synthetic image");File.WriteAllText(text,"original text");
  string photoHash=Native.HashFile(photo),textHash=Native.HashFile(text);
  string stamp=D.BindingDigest(Record());var other=Record();other["volume"]=Other;
  Check(stamp!=D.BindingDigest(other));
  string db=Path.Combine(live,"photo-inbox.sqlite"),source=Path.Combine(copy,"photo-inbox.sqlite");
  File.WriteAllText(db,"new-db");File.WriteAllText(source,"prior-db");
  File.WriteAllText(Path.Combine(data,"config.json"),"new-config");
  File.WriteAllText(Path.Combine(backup,"config.json"),"prior-config");
  var manifest=new Dictionary<string,object>{{"ready",true},{"layout",D.Format},{"installation",stamp},{"digest",D.SnapshotDigest(backup)}};
  File.WriteAllText(Path.Combine(backup,"complete.json"),new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(manifest));
  D.CheckBackup(data,backup,stamp);
  Deny(()=>D.CheckBackup(data,backup,D.BindingDigest(other)),"INSTALL_D_RECOVERY");
  Deny(()=>D.CheckBackup(data,receipts,stamp),"INSTALL_D_RECOVERY");
  Deny(()=>D.CheckBackup(data,Path.Combine(data,"data","..",Path.GetFileName(backup)),stamp),"INSTALL_D_RECOVERY");
  File.WriteAllText(source,"changed");
  Deny(()=>D.CheckBackup(data,backup,stamp),"INSTALL_D_RECOVERY");
  Check(File.ReadAllText(db)=="new-db");File.WriteAllText(source,"prior-db");
  Action verify=()=>D.CheckBackup(data,backup,stamp);
  Deny(()=>Native.RestoreOwnedData(data,backup,()=>{throw new Exception("INSTALL_D_OFFLINE");}),"INSTALL_D_OFFLINE");
  Check(File.ReadAllText(db)=="new-db");
  Native.RestoreOwnedData(data,backup,verify);
  Check(File.ReadAllText(db)=="prior-db"&&File.ReadAllText(Path.Combine(data,"config.json"))=="prior-config");
  var preserved=Directory.GetDirectories(data,"failed-*");
  Check(preserved.Length==1&&File.ReadAllText(Path.Combine(preserved[0],"data","photo-inbox.sqlite"))=="new-db");
  Check(File.ReadAllText(Path.Combine(preserved[0],"config.json"))=="new-config");
  File.WriteAllText(Path.Combine(copy,"foreign.jpg"),"do not claim");
  Deny(()=>D.CheckBackup(data,backup,stamp),"INSTALL_D_UNOWNED");
  string package=Path.Combine(trial,"app");Directory.CreateDirectory(package);
  string file=Path.Combine(package,"app.txt");
  File.WriteAllText(file,"managed");
  File.WriteAllText(Path.Combine(package,"payload-sha256.json"),"{\"app.txt\":\""+Native.HashFile(file)+"\"}");
  D.CheckPayload(package);
  File.WriteAllText(Path.Combine(package,"other.jpg"),"foreign image");
  Deny(()=>D.CheckPayload(package),"INSTALL_D_UNOWNED");
  Check(D.OwnedRuntime(@"staging\"+new string('a',64)+".part.ready",false));
  Check(!D.OwnedRuntime(@"staging\photo.jpg",false)&&!D.OwnedRuntime("other.txt",false));
  Check(Directory.GetFiles(receipts).Length==2&&Native.HashFile(photo)==photoHash&&Native.HashFile(text)==textHash);
  Console.WriteLine("PASS isolated rollback; changed disk, edited backup, foreign file and lost storage denied; original hashes unchanged=2");
 }
 static void Main(){
  Check(Native.Root==@"D:\LINEPhotoInbox\Data"&&Native.Install==@"D:\LINEPhotoInbox\App");
  Check(D.ValidVolume(First)&&D.ValidVolume(Other));
  foreach(string value in new[]{null,"","D:\\",First+"a",First+"..",First.TrimEnd('\\'),@"\\machine\share",First+"\n"})
   Check(!D.ValidVolume(value));
  Check(D.BindPath(First,D.App+@"\ServiceHost.exe")==First+@"LINEPhotoInbox\App\ServiceHost.exe");
  foreach(string value in new[]{D.Home+"2",D.Home+@"\..\other",D.Home+@"\\App",D.Home+@"\App.",D.Home+@"\App ",
    D.Home+@"\App:stream",D.Home+@"/App","relative",D.Home+"\r",D.Home+"\\a\""})
   Deny(()=>D.BindPath(First,value),"INSTALL_D_PATH");
  Deny(()=>D.Bound(D.App),"INSTALL_D_BINDING");
  D.MatchMount(First,First,First);
  Deny(()=>D.MatchMount(First,Other,First),"INSTALL_D_MOUNT");
  Deny(()=>D.MatchMount(First,First,Other),"INSTALL_D_MOUNT");
  Deny(()=>D.MatchMount(First,"",First),"INSTALL_D_MOUNT");
  Deny(()=>D.MatchMount(First,First,First+"other"),"INSTALL_D_MOUNT");
  D.CheckRecord(Record(),Record());
  foreach(string key in Record().Keys){
   var changed=Record();changed[key]=key=="volume"?Other:new string('e',64);
   Deny(()=>D.CheckRecord(Record(),changed),"INSTALL_D_CHANGED");
   var missing=Record();missing.Remove(key);
   Deny(()=>D.CheckRecord(Record(),missing),"INSTALL_D_BINDING");
  }
  var unexpected=Record();unexpected["alternate"]="C:";
  Deny(()=>D.CheckRecord(unexpected,Record()),"INSTALL_D_BINDING");
  var invalid=Record();invalid["app"]="bad";
  Deny(()=>D.CheckRecord(invalid,invalid),"INSTALL_D_CHANGED");
  D.CheckNewState(false,false,false,false,false);
  Deny(()=>D.CheckNewState(true,false,false,false,false),"INSTALL_D_OCCUPIED");
  Deny(()=>D.CheckNewState(false,true,false,false,false),"INSTALL_D_CONFLICT");
  Deny(()=>D.CheckNewState(false,false,true,false,false),"INSTALL_D_CONFLICT");
  Deny(()=>D.CheckNewState(false,false,false,true,false),"INSTALL_D_CONFLICT");
  Deny(()=>D.CheckNewState(false,false,false,false,true),"INSTALL_D_MISSING");
  D.RequireDetachedState(true,false,false,false);
  Deny(()=>D.RequireDetachedState(false,false,false,false),"INSTALL_D_DETACHED");
  Deny(()=>D.RequireDetachedState(true,true,false,false),"INSTALL_D_DETACHED");
  Deny(()=>D.RequireDetachedState(true,false,true,false),"INSTALL_D_DETACHED");
  Deny(()=>D.RequireDetachedState(true,false,false,true),"INSTALL_D_DETACHED");
  bool state=false;int writes=0;
  D.ChangeEntry(true,()=>state,()=>{writes++;state=true;return true;});
  Deny(()=>D.ChangeEntry(true,()=>state,()=>{writes++;return true;}),"INSTALL_D_MOUNT");
  Check(writes==1&&state);
  Deny(()=>D.ChangeEntry(false,()=>state,()=>false),"INSTALL_D_MOUNT");
  Deny(()=>D.ChangeEntry(false,()=>state,()=>true),"INSTALL_D_MOUNT");
  Deny(()=>D.ChangeEntry(false,()=>{D.MatchMount(First,Other,First);return true;},()=>{writes++;return true;}),"INSTALL_D_MOUNT");
  D.ChangeEntry(false,()=>state,()=>{writes++;state=false;return true;});
  D.ChangeEntry(true,()=>state,()=>{writes++;state=true;return true;});
  Check(writes==3&&state);
  var a=D.AnchorAcl();
  D.CheckAnchorAcl(a);
  var users=new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null);
  a.AddAccessRule(new RegistryAccessRule(users,RegistryRights.ReadKey,AccessControlType.Allow));
  Deny(()=>D.CheckAnchorAcl(a),"INSTALL_D_REGISTRY");
  var changeOwner=D.AnchorAcl();changeOwner.SetOwner(users);
  Deny(()=>D.CheckAnchorAcl(changeOwner),"INSTALL_D_REGISTRY");
  var privateAcl=Native.PrivateAcl();Native.CheckPrivateAcl(privateAcl);
  privateAcl.AddAccessRule(new FileSystemAccessRule(users,FileSystemRights.Read,AccessControlType.Allow));
  Deny(()=>Native.CheckPrivateAcl(privateAcl),"INSTALL_DATA_UNSAFE");
  foreach(bool container in new[]{true,false}){
   var acl=D.ProgramAcl(container);
   bool found=false;
   foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
    if(rule.IdentityReference.Value!=users.Value)continue;
    found=true;
    Check((rule.FileSystemRights&(FileSystemRights.Modify&~FileSystemRights.ReadAndExecute|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership|FileSystemRights.DeleteSubdirectoriesAndFiles))==0);
   }
   Check(found);
  }
  string host=Path.Combine(D.Point,@"LINEPhotoInbox\App\ServiceHost.exe");
  D.RequireService(host,Native.Quote(host)+" --service","LocalSystem");
  Deny(()=>D.RequireService(host,Native.Quote(host)+" --service","OtherUser"),"INSTALL_D_SERVICE");
  Deny(()=>D.RequireService(host,Native.Quote(D.App+@"\ServiceHost.exe")+" --service","LocalSystem"),"INSTALL_D_SERVICE");
  Deny(()=>D.RequireService(host,Native.Quote(host)+" --desktop","LocalSystem"),"INSTALL_D_SERVICE");
  var one=new SecurityIdentifier("S-1-5-21-101-102-103-1001");
  var two=new SecurityIdentifier("S-1-5-21-101-102-103-1002");
  Check(D.ProfileLeaf(one).Length==69&&D.ProfileLeaf(one)==D.ProfileLeaf(one)&&D.ProfileLeaf(one)!=D.ProfileLeaf(two));
  Deny(()=>D.ProfileLeaf(new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null)),"INSTALL_D_PROFILE");
  Deny(()=>D.ProfileLeaf(null),"INSTALL_D_PROFILE");
  foreach(string path in new[]{D.Home,D.Home.ToLowerInvariant(),D.App,D.Data,D.Profiles,D.Home+@"\new\child",D.Point,D.Anchor,@"D:\"}){
   Deny(()=>D.CheckReceipt(path,@"E:\safe"),"DESTINATION_INSIDE_INTERNAL_DATA");
   Deny(()=>D.CheckReceipt(@"E:\safe",path),"DESTINATION_INSIDE_INTERNAL_DATA");
  }
  D.CheckReceipt(D.Home+"-photos",D.Home+"-photos");
  Check(D.IsOwnedData("config.json",false)&&D.IsOwnedData("data",true)&&D.IsOwnedData("rollback-"+new string('a',32),true));
  foreach(string path in new[]{"photo.jpg","..","data-old","user","D:\\","rollback-1","Profiles","documents","config.JSON"})
   Check(!D.IsOwnedData(path,true)&&!D.IsOwnedData(path,false));
  D.CheckProgramRecord(D.App,D.App);
  Deny(()=>D.CheckProgramRecord(D.App,@"C:\other"),"INSTALL_D_PATH");
  Deny(()=>D.CheckProgramRecord(D.Data,D.App),"INSTALL_D_PATH");
  D.CheckMode(new string[0]);
  D.CheckMode(new[]{"--desktop","--auto-start"});D.CheckMode(new[]{"--service"});
  D.CheckMode(new[]{"--independent-profile"});D.CheckMode(new[]{"--auto-start-status"});
  foreach(var args in new[]{new[]{"/CONFIG=other"},new[]{"--independent-profile","other"},
   new[]{"--release-setup"},new[]{"--desktop","--root=C:"},new[]{"--service","--auto-start-enable"},
   new[]{"--unzip"},new[]{"--auto-start-disable","--desktop"},new[]{"--decrypt","unrelated"},
   new[]{"--encrypt","other"},new[]{"/S","/CI-RECOVER-ONLY"}})
   Deny(()=>D.CheckMode(args),"INSTALL_D_MODE");
  Check(D.OwnedRuntime(@"samples\logo.png",false)&&!D.OwnedRuntime(@"samples\other.png",false));
  Lifecycle();
  Console.WriteLine("PASS issue44 checks="+total);
 }
}
