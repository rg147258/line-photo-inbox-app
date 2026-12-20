using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;

static class Issue33NativeTests {
 static int assertions=0;
 static void Check(bool condition,string name){assertions++;if(!condition)throw new Exception("FAILED_"+name);}
 static int Main(){
  Check(Native.IsTaskNotFound(new FileNotFoundException()),"FILE_NOT_FOUND");
  Check(Native.IsTaskNotFound(new COMException("missing",unchecked((int)0x80070002))),"COM_NOT_FOUND");
  Check(Native.IsTaskNotFound(new TargetInvocationException(new FileNotFoundException())),"WRAPPED_NOT_FOUND");
  Check(!Native.IsTaskNotFound(new InvalidOperationException()),"OTHER_NOT_NOT_FOUND");
  Check(!Native.TaskExists(delegate{return Throw<object>(new FileNotFoundException());}),"TASK_EXISTS_MISSING_FALSE");
  bool threw=false;try{Native.TaskExists(delegate{return Throw<object>(new InvalidOperationException("boom"));});}catch(InvalidOperationException){threw=true;}Check(threw,"TASK_EXISTS_OTHER_RETHROWN");
  bool enabled=true,read=Native.ReadAutoStartOrDefault(delegate{throw new InvalidOperationException("read failed");},out enabled);Check(!read&&!enabled,"READ_FAILURE_DEFAULT_FALSE");
  bool removed=false;Native.RemoveAutoStartTask(delegate{return false;},delegate{removed=true;});Check(!removed,"REMOVE_MISSING_SKIPPED");
  foreach(string command in new[]{"--auto-start-status","--auto-start-enable","--auto-start-disable"}){
   string reported=null;int exit=Native.RunSilentAutoStartCommand(command,delegate{throw new InvalidOperationException("sensitive child output");},delegate(string code){reported=code;Native.ReportAutoStartFailure(code);});
   Check(exit==1,"SILENT_FAILURE_EXIT_"+command);Check(reported==Native.AutoStartFailureCode(command),"SILENT_FAILURE_CODE_"+command);
  }
  Console.WriteLine("PASS assertions="+assertions);
  return 0;
 }
 static T Throw<T>(Exception error){throw error;}
}
