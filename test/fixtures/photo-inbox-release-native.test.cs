using System;
using System.IO;
using System.Threading;

static class ReleaseNativeTests {
 static void Reject(string installed,string candidate,string code){
  try{Native.RejectDowngrade(installed,candidate);}
  catch(Exception error){if(error.Message==code)return;throw;}
  throw new Exception("VERSION_CHECK_ACCEPTED_INVALID_INPUT");
 }

 static int Main(string[] args){
  if(args.Length==3&&args[0]=="--release-setup"){
   string root=Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
   try{return Native.RunReleaseSetup(root,args[1],args[2]);}
   catch(Exception error){Console.Error.WriteLine(error.Message);return 17;}
  }
  if(args.Length!=0){
   if(args.Length!=1||args[0]!="/S")return 19;
   string parent=Path.GetDirectoryName(Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location));
   File.WriteAllText(Path.Combine(parent,"setup-started"),"合成測試安裝入口");
   for(int i=0;i<200&&!File.Exists(Path.Combine(parent,"setup-continue"));i++)Thread.Sleep(25);
   return File.Exists(Path.Combine(parent,"setup-continue"))?7:19;
  }
  Reject("0.5.10","0.5.9","INSTALL_DOWNGRADE_BLOCKED");
  Reject("2.0.0","1.999.999","INSTALL_DOWNGRADE_BLOCKED");
  Reject("0.5.10","0.5.11-preview","ACTIVE_CONTEXT_INVALID");
  Native.RejectDowngrade("0.5.10","0.5.10");
  Native.RejectDowngrade("0.5.9","0.5.10");
  Native.RejectDowngrade("0.5.10","0.5.999999999999999999999999");
  if(!Native.FriendlyLocationError(new Exception("INSTALL_DOWNGRADE_BLOCKED")).Contains("比目前安裝的版本舊"))return 18;
  Console.WriteLine("PASS assertions=7");
  return 0;
 }
}
