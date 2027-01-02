using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

internal static class VerifyLoginUpdate {
 static string work, stub;
 const string From = "1.0.0", To = "1.10.0";
 static readonly SecurityIdentifier sid = WindowsIdentity.GetCurrent().User;

 static void Check(bool status, string name) {
  if (!status) throw new Exception(name);
 }

 static void Pass(string name) { Console.WriteLine("PASS " + name); }

 static string Fixture(string name, string version = From, bool login = true) {
  string root = Path.Combine(work, name);
  Directory.CreateDirectory(root, Setup.PrivateSecurity(sid.Value));
  string runtime = Path.Combine(root, "Runtime");
  Directory.CreateDirectory(Path.Combine(runtime, @"resources\app"));
  File.Copy(stub, Path.Combine(runtime, "Inbox.exe"));
  File.WriteAllText(Path.Combine(runtime, LoginUpdateFiles.Package),
   "{\"version\":\""+version+"\",\"photoInboxLogin\":"+ (login?"true":"false")+"}");
  foreach (var namePart in new[] { @"Data\設定", "Photos", "Profile", "Unknown", "Runtime-old-existing", "Data-backup-existing" }) {
   string folder = Path.Combine(root, namePart);
   Directory.CreateDirectory(folder);
   File.WriteAllText(Path.Combine(folder, "fixture"), namePart);
  }
  return root;
 }

 static string Zip(string mode) {
  string file = Path.Combine(work, mode + ".zip");
  using (var zip = new ZipArchive(File.Create(file), ZipArchiveMode.Create)) {
   using (var entry = zip.CreateEntry(@"Runtime/resources/app/package.json").Open())
   using (var writer = new StreamWriter(entry)) writer.Write("{\"photoInboxLogin\":true,\"version\":\""+To+"\"}");
   using (var entry = zip.CreateEntry("Runtime/fixture-mode").Open())
   using (var writer = new StreamWriter(entry)) writer.Write(mode);
   using (var entry = zip.CreateEntry("Runtime/Inbox.exe").Open())
   using (var input = File.OpenRead(stub)) input.CopyTo(entry);
  }
  return file;
 }

 static string Pin(string file) { using (var input = File.OpenRead(file)) return Setup.Hash(input); }

 static LoginUpdate.Result Install(LoginUpdate updater, string zip) { return updater.Install(zip, Pin(zip), To); }

 static IDictionary<string,string> Snapshot(string root) {
  var result = new SortedDictionary<string,string>(StringComparer.Ordinal);
  Snapshot(root, "", result);
  return result;
 }

 static void Snapshot(string root, string relative, IDictionary<string,string> result) {
  string here = Path.Combine(root, relative);
  var attributes = File.GetAttributes(here);
  if ((attributes & FileAttributes.ReparsePoint) != 0) { result.Add(relative, "reparse"); return; }
  if ((attributes & FileAttributes.Directory) == 0) { result.Add(relative, Pin(here)); return; }
  result.Add(relative, Directory.GetAccessControl(here).GetSecurityDescriptorSddlForm(AccessControlSections.Owner|AccessControlSections.Access));
  foreach (string child in Directory.EnumerateFileSystemEntries(here)) Snapshot(root, Path.Combine(relative, Path.GetFileName(child)), result);
 }

 static IDictionary<string,string> Protected(string root) {
  var result = new SortedDictionary<string,string>();
  foreach (var name in new[]{"Data","Photos","Profile","Unknown","Runtime-old-existing","Data-backup-existing"}) Snapshot(root,name,result);
  return result;
 }

 static void Reject(string label, string root, Action action, string message) {
  var before = Snapshot(root);
  try { action(); throw new Exception("accepted: "+label); }
  catch (LoginUpdateException ex) { Check(ex.Message.Contains(message), "unexpected error "+label+": "+ex.Message); }
  Check(before.SequenceEqual(Snapshot(root)), "modified after reject: "+label);
  Pass("reject unchanged "+label);
 }

 static Process Run(string exe, string arguments = "") {
  return Process.Start(new ProcessStartInfo(exe, arguments) { UseShellExecute = false, CreateNoWindow = true });
 }

 static void Capture(Form form, string filename) {
  form.Refresh();
  using (var picture = new Bitmap(form.Width, form.Height)) {
   form.DrawToBitmap(picture, new Rectangle(Point.Empty, form.Size));
   picture.Save(Path.Combine(work, filename));
  }
 }

 static void ShowOffScreen(Form form) {
  form.StartPosition = FormStartPosition.Manual;
  form.Location = new Point(-5000, -5000);
  form.ShowInTaskbar = false;
  form.Show();
 }

 static void UpdateScreen(LoginUpdate updater) {
  Check(updater.Recover()==null&&updater.CurrentVersion()==From,"fixture validation before UI");
  using (var form = new Choose(updater)) {
   ShowOffScreen(form);
   for (int i = 0; i < 100; i++) {
    Application.DoEvents();
    if (form.Enabled && !form.auto.Visible) break;
    Thread.Sleep(30);
   }
   Check(form.Enabled,"chooser did not finish detection");
   form.login.Checked = true;
   Check(form.next.Text == "更新登入版" && !form.auto.Visible, "update controls");
   Check(form.Controls.OfType<Label>().Any(label=>label.Text=="目前 1.0.0 → 可更新到 1.10.0"), "update version label");
   Capture(form, "update.png");
  }
 }

 static void TestCrash(string step, string zip, bool committed = false) {
  string root = Fixture("crash-"+step);
  var before = Protected(root);
  string exe = Application.ExecutablePath;
  using (var worker = Run(exe, "cut \""+root+"\" \""+zip+"\" "+step)) {
   Check(worker.WaitForExit(18000) && worker.ExitCode == 91, "checkpoint was not reached: "+step);
  }
  var updater = LoginUpdate.ForTest(root);
  var result = updater.Recover();
  Check(committed ? result == null : result != null && !result.Success, "recovery outcome "+step);
  Check(updater.CurrentVersion() == (committed ? To : From), "active version "+step);
  Check(before.SequenceEqual(Protected(root)), "protected contents "+step);
  Check(updater.Recover() == null, "recovery idempotent "+step);
  Pass("cut "+step+" → "+(committed ? To : From));
 }

 static void AssertRollback(string label, string zip, Action<LoginUpdate,string> configure, string reason) {
  string root = Fixture(label);
  var updater = LoginUpdate.ForTest(root);
  configure(updater, root);
  var before = Protected(root);
  var result = Install(updater,zip);
  Check(!result.Success && updater.CurrentVersion() == From && result.Reason.Contains(reason), "rollback "+label+": "+result.Reason);
  Check(before.SequenceEqual(Protected(root)), "protected contents "+label);
  Check(result.Backup != null && Directory.Exists(result.Backup), "backup retained "+label);
  Check(LoginUpdateFiles.InUse(Path.Combine(root,"Runtime")), "old process reopened "+label);
  Pass("rollback "+label);
 }

 [STAThread] static void Main(string[] args) {
  Console.OutputEncoding = System.Text.Encoding.UTF8;
  try { Verify(args); }
  catch (Exception error) {
   for (var current=error; current!=null; current=current.InnerException) {
    Console.Error.WriteLine(current.GetType().FullName+": "+current.Message);
    Console.Error.WriteLine(current.StackTrace);
   }
   Environment.ExitCode=1;
  }
 }

 static void Verify(string[] args) {
  if (args[0] == "cut") {
   var updater = LoginUpdate.ForTest(args[1]);
   updater.Interrupt = step=>{if(step==args[3])Environment.Exit(91);};
   Install(updater,args[2]);
   Environment.Exit(92);
  }
  if (args[0] == "administrator") {
   try { LoginUpdate.ForTest(args[1]).ValidateRoot(); }
   catch (LoginUpdateException ex) {
    Check(ex.Message.Contains("請勿以管理員身分執行"), "administrator rejection reason: " + ex.Message);
    Pass("administrator rejected");
    return;
   }
   throw new Exception("administrator was accepted");
  }
  work = args[0];
  stub = args[1];
  Application.EnableVisualStyles();
  string good=Zip("good"), timeout=Zip("timeout"), wrong=Zip("wrong");
  string root=Fixture("success");
  var installed=LoginUpdate.ForTest(root);
  var original=Protected(root);
  UpdateScreen(installed);
  var success=Install(installed,good);
  Check(success.Success&&installed.CurrentVersion()==To&&success.OldBytes>0,"successful update: "+success.Reason+" "+installed.TestFailure);
  Check(LoginUpdateFiles.RuntimeVersion(success.OldFolder, "Inbox.exe") == From, "archive version");
  Check(original.SequenceEqual(Protected(root)), "Data, Photos and Profile must remain identical");
  Check(LoginUpdateFiles.Scan(Path.Combine(root,"Data"),true).Entries.SequenceEqual(LoginUpdateFiles.Scan(success.Backup,true).Entries), "backup hash");
  using (var completion=new UpdateCompletion(success)) { ShowOffScreen(completion); Capture(completion,"complete.png"); }
  Pass("1.0.0 → 1.10.0; Data, Photos, Profile and existing unrelated folders are byte-identical; no readiness file");
  string numeric = Fixture("numeric","1.9.0");
  Check(Install(LoginUpdate.ForTest(numeric),good).Success,"segment version comparison");
  Pass("1.9.0 → 1.10.0");

  foreach (var step in new[]{"Prepared","Staged","BackedUp","Parked","OldMoved","OldSaved","StageMoved","NewPlaced","Launching","Started","Ready"})
   TestCrash(step,good);
  TestCrash("Completed",good,true);

  AssertRollback("timeout-launch",timeout,(updater, unused)=>updater.TestTimeout=1200,"時限");
  AssertRollback("wrong-version",wrong,(updater, unused)=>{},"回報的版本");
  FileStream occupied=null;
  try {
   AssertRollback("rename-error",good,(updater, folder)=>{
    string locked = Path.Combine(folder,@"Runtime\resources\app\package.json");
    updater.Interrupt = step=>{if(step=="BackedUp") occupied=File.Open(locked,FileMode.Open,FileAccess.Read,FileShare.Read);};
   },"換名");
  } finally { if(occupied!=null)occupied.Dispose(); }
  Process raced=null;
  try {
   AssertRollback("reopened-during-swap",good,(updater, folder)=>{
    updater.Interrupt = step=>{if(step=="BeforeParking") raced=Run(Path.Combine(folder,@"Runtime\Inbox.exe"),"hold");};
   },"通知區");
   Check(raced != null && !raced.HasExited, "updater must not terminate the user's process");
  } finally { if(raced!=null){ if(!raced.HasExited)raced.Kill(); raced.Dispose(); } }

  // A scanner can hold a new file for a moment. That must delay the swap, not fail it.
  string scanned = Fixture("brief-scan");
  var patient = LoginUpdate.ForTest(scanned);
  patient.Interrupt = step=>{if(step=="BackedUp") {
   var held = File.Open(Path.Combine(scanned,@"Runtime\resources\app\package.json"),FileMode.Open,FileAccess.Read,FileShare.Read);
   ThreadPool.QueueUserWorkItem(unused=>{Thread.Sleep(2500);held.Dispose();});
  }};
  Check(Install(patient,good).Success,"brief scan must not fail the update: "+patient.TestFailure);
  Pass("brief file hold is retried");

  // After an update the user may put the kept old version back by hand, then update again.
  string manual = Fixture("manual-return");
  var first = Install(LoginUpdate.ForTest(manual),good);
  Check(first.Success,"manual return: first update");
  foreach (var process in Process.GetProcessesByName("Inbox")) using (process) {
   string image = null;
   try { image = process.MainModule.FileName; } catch (Exception) { }
   if (image != null && image.StartsWith(manual+"\\",StringComparison.OrdinalIgnoreCase)) { process.Kill(); process.WaitForExit(3000); }
  }
  LoginUpdateFiles.Move(Path.Combine(manual,"Runtime"),Path.Combine(manual,"Runtime-new-by-hand"));
  LoginUpdateFiles.Move(first.OldFolder,Path.Combine(manual,"Runtime"));
  Check(LoginUpdate.ForTest(manual).Recover()==null,"manual return must not be reported as damaged");
  Check(Install(LoginUpdate.ForTest(manual),good).Success,"manual return: update again");
  Pass("update again after the user restored the old version by hand");

  string newData = Fixture("new-receipt");
  var fresh = LoginUpdate.ForTest(newData);
  string receipt = Path.Combine(newData,@"Data\received");
  fresh.Interrupt = step=>{if(step=="NewPlaced") File.WriteAllText(receipt,"after backup");};
  var rolledBack = Install(fresh, wrong);
  Check(!rolledBack.Success && File.ReadAllText(receipt)=="after backup" && !File.Exists(Path.Combine(rolledBack.Backup,"received")), "rollback overwrote new records");
  Pass("rollback retains records created after backup");

  string same=Fixture("same",To);
  Reject("same version",same,()=>Install(LoginUpdate.ForTest(same),good),"沒有比");
  string newer=Fixture("newer","2.0.0");
  Reject("older bundle",newer,()=>Install(LoginUpdate.ForTest(newer),good),"沒有比");
  string nonlogin=Fixture("non-login",From,false);
  Reject("non-login installation",nonlogin,()=>Install(LoginUpdate.ForTest(nonlogin),good),"無法確認");
  string badVersion=Fixture("invalid-version","1.0");
  Reject("invalid installed version",badVersion,()=>Install(LoginUpdate.ForTest(badVersion),good),"版本格式");
  string badzip=Fixture("tampered");
  string corrupt=Path.Combine(work,"corrupt.zip");
  byte[] bytes=File.ReadAllBytes(good);
  bytes[40]^=1; File.WriteAllBytes(corrupt,bytes);
  Reject("zip changed one byte",badzip,()=>LoginUpdate.ForTest(badzip).Install(corrupt,Pin(good),To),"更新包不完整");
  string disk=Fixture("disk");
  var full=LoginUpdate.ForTest(disk); full.TestFreeSpace=50;
  Reject("disk capacity",disk,()=>Install(full,good),"磁碟空間不足");
  string running=Fixture("running");
  using(var process=Run(Path.Combine(running,@"Runtime\Inbox.exe"),"hold")) {
   Reject("helper running without a window",running,()=>Install(LoginUpdate.ForTest(running),good),"通知區");
   Check(!process.HasExited,"did not leave pre-existing process alone");
   process.Kill();
  }
  string busy=Fixture("file-busy");
  using(var file=File.Open(Path.Combine(busy,@"Runtime\Inbox.exe"),FileMode.Open,FileAccess.Read,FileShare.Read))
   Reject("executable held open",busy,()=>Install(LoginUpdate.ForTest(busy),good),"使用程式檔案");
  string pending=Fixture("pending-startup");
  File.WriteAllText(Path.Combine(pending,@"Data\startup-request"),"1");
  Reject("pending first-install startup choice",pending,()=>Install(LoginUpdate.ForTest(pending),good),"登入自啟設定待完成");
  string damaged=Fixture("damaged");
  File.WriteAllText(Path.Combine(damaged,LoginUpdate.JournalName),"not a journal");
  Reject("corrupt journal",damaged,()=>LoginUpdate.ForTest(damaged).Recover(),damaged);
  string acl=Fixture("acl");
  var permissions=Directory.GetAccessControl(acl);
  permissions.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.WorldSid,null),FileSystemRights.Read,AccessControlType.Allow));
  Directory.SetAccessControl(acl,permissions);
  Reject("unexpected access rule",acl,()=>Install(LoginUpdate.ForTest(acl),good),"權限不符");
  var ownership=Setup.PrivateSecurity(sid.Value);
  ownership.SetOwner(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null));
  try {
   LoginUpdateFiles.CheckAcl(ownership,sid,true);
   throw new Exception("accepted descriptor with incorrect owner");
  } catch (LoginUpdateException ex) { Check(ex.Message.Contains("擁有者"),"wrong-owner error"); }
  Pass("wrong owner rejected by ACL validator with otherwise identical rules");
  string linked=Fixture("linked");
  string data=Path.Combine(linked,"Data"), actual=Path.Combine(linked,"Data-other");
  Directory.Move(data,actual);
  using (var junction=Run(Path.Combine(Environment.SystemDirectory,"cmd.exe"),"/d /c mklink /j \""+data+"\" \""+actual+"\""))
   Check(junction.WaitForExit(3000)&&junction.ExitCode==0,"could not create scratch junction");
  Reject("Data junction",linked,()=>Install(LoginUpdate.ForTest(linked),good),"連結");
  string absent=Path.Combine(work,"not-installed");
  var missing=LoginUpdate.ForTest(absent);
  Check(!missing.Installed&&missing.Recover()==null&&!Directory.Exists(absent),"detect fresh install without writes");
  using(var chooser = new Choose(missing)) {
   ShowOffScreen(chooser);
   chooser.login.Checked=true;
   Check(chooser.next.Text=="安裝登入版"&&chooser.auto.Visible&&chooser.auto.Enabled&&chooser.auto.Checked,"original fresh-install button and defaults");
  }
  Pass("fresh-install chooser and defaults");
  var fallback = Fixture("old-system-disk");
  Check(LoginUpdate.DetectForTest(absent,fallback).CurrentVersion()==From,"existing system-disk installation should take precedence over a new D installation");
  try {
   LoginUpdate.DetectForTest(root,fallback);
   throw new Exception("ambiguous installation was accepted");
  } catch (LoginUpdateException ex) { Check(ex.Message.Contains(root)&&ex.Message.Contains(fallback),"ambiguity names both roots"); }
  Pass("detect existing system-disk installation and reject ambiguous roots");
 }
}
