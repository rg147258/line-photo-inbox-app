using System;
using System.Collections.Generic;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Windows.Forms;
using System.Threading.Tasks;

class Issue42NativeTests {
 static void Check(bool ok,string label){if(!ok)throw new Exception(label);}
 static Exception Reject(Action action,string code){
  try{action();}catch(Exception error){if(error.Message==code)return error;throw;}
  throw new Exception("Expected "+code);
 }
 static DirectorySecurity Acl(bool trusted,FileSystemRights rights){
  var acl=new DirectorySecurity();
  var users=new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid,null);
  acl.SetOwner(trusted?new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null):users);
  acl.AddAccessRule(new FileSystemAccessRule(users,rights,AccessControlType.Allow));
  return acl;
 }
 static void Parents(){
  var safe=Acl(true,FileSystemRights.ReadAndExecute);
  var unsafeAcl=Acl(true,FileSystemRights.Modify);
  var visited=new List<string>();
  var parents=new Dictionary<string,DirectorySecurity>{{@"C:\",safe},{@"C:\middle",safe}};
  Action inspect=()=>Native.CheckPhysicalParents(@"C:\middle\missing\app",parents.ContainsKey,path=>{visited.Add(path);return parents[path];});
  inspect();
  Check(String.Join("|",visited)==@"C:\middle|C:\","nearest existing through root");
  parents[@"C:\"]=unsafeAcl;
  var root=Reject(inspect,"INSTALL_ANCESTOR_UNSAFE");
  Check(Native.FriendlyLocationError(root).Contains("根目錄"),"root advice");
  parents[@"C:\"]=safe;
  parents[@"C:\middle"]=Acl(false,FileSystemRights.Read);
  var middle=Reject(inspect,"INSTALL_ANCESTOR_UNSAFE");
  Check(Native.FriendlyLocationError(middle).Contains("上層")&&!Native.FriendlyLocationError(middle).Contains("middle"),"private advice");
  parents[@"C:\middle"]=safe;
  inspect();
  parents[@"C:\middle\missing"]=unsafeAcl;
  Reject(inspect,"INSTALL_ANCESTOR_UNSAFE");
 }
 static void Power(){
  var calls=new List<string>();
  const string zero="0x00000000 0x00000000";
  Native.ApplySleepChoice(false,calls.Add,()=>{calls.Add("query");return zero;});
  Check(calls.Count==0,"no consent");
  Native.ApplySleepChoice(true,calls.Add,()=>{calls.Add("query");return zero;});
  Check(String.Join("|",calls)=="/change standby-timeout-ac 0|/change standby-timeout-dc 0|query","both then verify");
  const string code="SLEEP_POLICY_NOT_APPLIED";
  var partial=Reject(()=>Native.ApplySleepChoice(true,s=>{if(s.Contains("-dc"))throw new Exception();},()=>"0x00000000 0x00000384"),code);
  Check(partial.Data["sleepState"].ToString().Contains("900"),"partial result");
  Reject(()=>Native.ApplySleepChoice(true,s=>{throw new Exception();},()=>zero),code);
  Reject(()=>Native.ApplySleepChoice(true,s=>{},()=>"0x00000001 0x00000000"),code);
  Reject(()=>Native.ApplySleepChoice(true,s=>{},()=>""),code);
  Reject(()=>Native.ApplySleepChoice(true,s=>{},()=>{throw new Exception();}),code);
 }
 static void PageEight(string input){
  const BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
  var type=typeof(Native).GetNestedType("Wizard",BindingFlags.NonPublic);
  using(var form=(Form)Activator.CreateInstance(type,new object[]{input,null,false,false,""})){
   var sleep=(CheckBox)type.GetField("sleep",flags).GetValue(form);
   var step=type.GetField("step",flags);
   Check(!sleep.Checked,"default off");
   foreach(bool toggle in new[]{false,true}){
    step.SetValue(form,7);
    type.GetMethod("Render",flags).Invoke(form,null);
    if(toggle){sleep.Checked=true;sleep.Checked=false;}
    ((Task)type.GetMethod("Advance",flags).Invoke(form,null)).GetAwaiter().GetResult();
    Check((int)step.GetValue(form)==8&&!sleep.Checked,"advance without consent");
   }
  }
 }
 [STAThread] static void Main(string[] args){
  Power();Parents();PageEight(null);
  foreach(string path in args)PageEight(path);
  Console.WriteLine("PASS issue42");
 }
}
