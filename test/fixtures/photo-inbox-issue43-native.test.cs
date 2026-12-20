using System;
using System.Collections.Generic;
using System.Security.AccessControl;
using System.Security.Principal;

class Issue43NativeTests {
 static int total;
 static void Check(bool ok){if(!ok)throw new Exception("assertion "+total);total++;}
 static void Deny(Action action,string code){
  try{action();}catch(Exception error){Check(error.Message==code);return;}
  throw new Exception("Missing "+code);
 }
 static DirectorySecurity Acl(FileSystemRights rights){
  var a=Native.PrivateAcl();
  a.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null),rights,AccessControlType.Allow));
  return a;
 }
 static void Main(){
  // All descriptors below are in memory. No installer entry point or writes.
  var privateAcl=Native.PrivateAcl();
  Native.CheckPrivateAcl(privateAcl);
  var restored=new DirectorySecurity();
  restored.SetSecurityDescriptorBinaryForm(privateAcl.GetSecurityDescriptorBinaryForm());
  Native.CheckPrivateAcl(restored);
  Check(restored.AreAccessRulesProtected);
  Deny(()=>Native.CheckPrivateAcl(Acl(FileSystemRights.Read)),"INSTALL_DATA_UNSAFE");
  privateAcl.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null));
  Deny(()=>Native.CheckPrivateAcl(privateAcl),"INSTALL_DATA_UNSAFE");
  var program=Acl(FileSystemRights.ReadAndExecute);
  var bad=new[]{FileSystemRights.Modify,FileSystemRights.DeleteSubdirectoriesAndFiles,FileSystemRights.ChangePermissions,FileSystemRights.TakeOwnership,FileSystemRights.FullControl};
  foreach(var right in bad){
   var acl=Acl(right);
   Native.CheckPhysicalParents(@"D:\Tools\App",p=>true,p=>program);
   Deny(()=>Native.CheckPhysicalParents(@"D:\Tools\App",p=>true,p=>p==@"D:\"?acl:program),"INSTALL_ANCESTOR_UNSAFE");
   Deny(()=>Native.CheckPhysicalParents(@"D:\Tools\App",p=>true,p=>p==@"D:\"?program:acl),"INSTALL_ANCESTOR_UNSAFE");
  }
  var candidates=new[]{"default","reserved","unknown","backup"};
  int calls=0;
  Check(Native.FirstSafeCandidate(candidates,"other",p=>{calls++;return true;})=="default"&&calls==1);
  Check(Native.FirstSafeCandidate(candidates,"DEFAULT",p=>{
   if(p=="unknown")throw new UnauthorizedAccessException();
   return p!="reserved";
  })=="backup");
  Check(Native.FirstSafeCandidate(candidates,"other",p=>false)==null);
  var seen=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
  Native.CheckIdentity(seen,"path",null);
  Native.CheckIdentity(seen,"path","first");
  Native.CheckIdentity(seen,"PATH","first");
  Deny(()=>Native.CheckIdentity(seen,"path","second"),"INSTALL_LOCATION_CHANGED");
  Deny(()=>Native.CheckIdentity(seen,"path",null),"INSTALL_LOCATION_CHANGED");
  var hint=Native.FriendlyLocationError(new Exception("INSTALL_DATA_UNSAFE"));
  Check(hint.Contains("換程式磁碟無法解決"));
  Console.WriteLine("PASS issue43 checks="+total);
  int original=total;
  var modify=Acl(FileSystemRights.Modify);
  int callsToProof=0;
  Func<string,DirectorySecurity,bool> proof=(path,descriptor)=>{
   if(path!=@"D:\"||descriptor!=modify)throw new Exception("unexpected verification");
   callsToProof++;return true;
  };
  Native.CheckPhysicalParents(@"D:\App",p=>true,p=>modify,proof);
  Check(callsToProof==1);
  Deny(()=>Native.CheckPhysicalParents(@"D:\App",p=>true,p=>modify,(p,a)=>false),"INSTALL_ANCESTOR_UNSAFE");
  Deny(()=>Native.CheckPhysicalParents(@"D:\Tools\App",p=>true,p=>modify,proof),"INSTALL_ANCESTOR_UNSAFE");
  foreach(var right in new[]{FileSystemRights.DeleteSubdirectoriesAndFiles,FileSystemRights.ChangePermissions,FileSystemRights.TakeOwnership,FileSystemRights.FullControl}){
   var mixed=Acl(FileSystemRights.Modify|right);
   Deny(()=>Native.CheckPhysicalParents(@"D:\App",p=>true,p=>mixed,proof),"INSTALL_ANCESTOR_UNSAFE");
  }
  var split=Acl(FileSystemRights.Modify);
  split.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.WorldSid,null),FileSystemRights.DeleteSubdirectoriesAndFiles,AccessControlType.Allow));
  Deny(()=>Native.CheckPhysicalParents(@"D:\App",p=>true,p=>split,proof),"INSTALL_ANCESTOR_UNSAFE");
  Deny(()=>Native.CheckPhysicalParents(@"D:\App",p=>true,p=>privateAcl,proof),"INSTALL_ANCESTOR_UNSAFE");
  Check(callsToProof==1);
  foreach(string invalid in new[]{@"D:\Tools",@"\\server\share\",@"\\?\D:\",@"D:",@"D:\Tools\..\"})
   Check(!Native.VerifiedNtfsRoot(invalid,modify));
  var unsafeRoot=Native.UnsafeParent(@"C:\");
  unsafeRoot.Data["childControl"]=true;
  Check(Native.FriendlyLocationError(new Exception("INSTALL_DATA_UNSAFE",unsafeRoot)).Contains("固定設定位置所在磁碟"));
  Check(Native.FriendlyLocationError(new Exception("INSTALL_D_SYSTEM",unsafeRoot)).Contains("Windows 系統磁碟"));
  Check(!Native.FriendlyLocationError(new Exception("INSTALL_D_SYSTEM",Native.UnsafeParent(@"C:\Example"))).Contains("根目錄"));
  Console.WriteLine("PASS root proof checks="+(total-original));
 }
}
