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
 }
}
