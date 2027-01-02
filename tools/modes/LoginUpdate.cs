using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Choose and the login release runner use the same transaction. The caller
// supplies the already trusted release version and SHA-256, never a destination.
internal sealed class LoginUpdate {
 internal const string JournalName = "login-update.state";
 const long Reserve = 1024L * 1024 * 1024;
 const int ReadyTimeout = 120000;
 readonly string root, runtime, data, journalPath;
 readonly SecurityIdentifier sid;

 enum Phase { Prepared, Staged, BackedUp, OldSaved, NewPlaced, Launching, Started, Ready, Completed, Restoring, Restored, RolledBack }

 internal sealed class Result {
  internal bool Success;
  internal string Version, OldFolder, Backup, Reason;
  internal long OldBytes;
 }

 internal static LoginUpdate Detect() { return Detect(Setup.Homes()); }

 static LoginUpdate Detect(string[] candidates) {
  var existing = candidates.Where(LoginUpdateFiles.Exists).ToArray();
  if (existing.Length > 1)
   throw new LoginUpdateException("這個 Windows 帳號找到兩個登入版資料夾。請保留兩個資料夾並聯絡管理員確認要更新的位置。\n" +
    string.Join("\n", existing));
  return new LoginUpdate(existing.Length == 1 ? existing[0] : candidates[0]);
 }

 LoginUpdate(string destination) {
  root = destination;
  runtime = Path.Combine(root, "Runtime");
  data = Path.Combine(root, "Data");
  journalPath = Path.Combine(root, JournalName);
  sid = WindowsIdentity.GetCurrent().User;
 }

 internal static LoginUpdate AtInstalledRoot(string destination) {
  if (!Setup.Homes().Contains(destination, StringComparer.OrdinalIgnoreCase))
   throw new LoginUpdateException("無法確認這是目前帳號的登入版資料夾。");
  return new LoginUpdate(destination);
 }

 internal Action<string> Progress;

#if MODE_TESTS
 internal static LoginUpdate ForTest(string root) { return new LoginUpdate(root); }
 internal static LoginUpdate DetectForTest(params string[] candidates) { return Detect(candidates); }
 internal Action<string> Interrupt;
 internal long? TestFreeSpace;
 internal int? TestTimeout;
 internal Exception TestFailure;
#endif

 void Checkpoint(string name) {
#if MODE_TESTS
  if (Interrupt != null) Interrupt(name);
#endif
 }

 internal bool Installed {
  get {
   LoginUpdateFiles.Parents(Path.GetDirectoryName(root));
   return LoginUpdateFiles.Exists(root);
  }
 }

 internal void ValidateRoot() {
  using (var identity = WindowsIdentity.GetCurrent()) {
   if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
    throw new LoginUpdateException("更新登入版請使用原安裝帳號開啟 Choose.exe，請勿以管理員身分執行。");
  }
  LoginUpdateFiles.Parents(root);
  LoginUpdateFiles.CheckAcl(root, sid, true);
  LoginUpdateFiles.Plain(data, true);
  LoginUpdateFiles.CheckAcl(data, sid, false);
 }

 internal string CurrentVersion() {
  ValidateRoot();
  LoginUpdateFiles.Plain(runtime, true);
  LoginUpdateFiles.CheckAcl(runtime, sid, false);
  return LoginUpdateFiles.RuntimeVersion(runtime, LoginUpdateFiles.Exe);
 }

 sealed class Record {
  internal readonly string Id, From, To;
  internal Phase Step;
  internal Record(string id, string from, string to, Phase step) { Id = id; From = from; To = to; Step = step; }
  internal string Stage { get { return "Runtime-stage-" + Id; } }
  internal string Old { get { return "Runtime-old-" + Id; } }
  internal string Backup { get { return "Data-backup-" + Id; } }
  internal string Failed { get { return "Runtime-failed-" + Id; } }
  internal string Parked { get { return "Inbox.update-" + Id; } }
 }

 static string Digest(string text) {
  using (var bytes = new MemoryStream(Encoding.UTF8.GetBytes(text))) return Setup.Hash(bytes);
 }

 LoginUpdateException InvalidJournal() {
  return new LoginUpdateException("更新進度紀錄損壞，或與現有資料夾不符。請保留整個資料夾並聯絡管理員：\n" + root);
 }

 Record ReadRecord() {
  if (!LoginUpdateFiles.Exists(journalPath)) return null;
  try {
   LoginUpdateFiles.Plain(journalPath, false);
   string value;
   using (var file = File.Open(journalPath, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)) {
    if (file.Length > 512) throw new InvalidDataException();
    using (var reader = new StreamReader(file, new UTF8Encoding(false, true), false))
     value = reader.ReadToEnd();
   }
   var parts = value.Split('\n');
   Phase step;
   if (parts.Length != 6 || parts[0] != "LPI1" || !Regex.IsMatch(parts[1], @"\A[0-9a-f]{32}\z") ||
       !LoginUpdateFiles.IsVersion(parts[2]) || !LoginUpdateFiles.IsVersion(parts[3]) ||
       LoginUpdateFiles.Compare(parts[3], parts[2]) <= 0 ||
       !Enum.TryParse(parts[4], false, out step) || step.ToString() != parts[4] || !Enum.IsDefined(typeof(Phase), step) ||
       Digest(string.Join("\n", parts.Take(5))) != parts[5]) throw new InvalidDataException();
   return new Record(parts[1], parts[2], parts[3], step);
  } catch (Exception ex) {
   if (!(ex is IOException || ex is InvalidDataException || ex is ArgumentException || ex is UnauthorizedAccessException)) throw;
   throw InvalidJournal();
  }
 }

 void RecordStep(Record record, Phase step) {
  var contents = string.Join("\n", "LPI1", record.Id, record.From, record.To, step.ToString());
  var bytes = Encoding.UTF8.GetBytes(contents + "\n" + Digest(contents));
  var temporary = Path.Combine(root, ".login-update-" + Guid.NewGuid().ToString("N") + ".tmp");
  using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) {
   file.Write(bytes, 0, bytes.Length);
   file.Flush(true);
  }
  LoginUpdateFiles.Move(temporary, journalPath, true);
  record.Step = step;
  Checkpoint(step.ToString());
 }

 T Exclusive<T>(Func<T> work) {
  var security = new MutexSecurity();
  security.AddAccessRule(new MutexAccessRule(sid, MutexRights.FullControl, AccessControlType.Allow));
  bool created;
  var gateName = @"Global\LINEPhotoInbox.Update." + sid.Value + "." + Digest(root.ToUpperInvariant());
  using (var gate = new Mutex(false, gateName, out created, security)) {
   try {
    if (!gate.WaitOne(0)) throw new LoginUpdateException("另一個更新視窗正在處理登入版。請等它結束後再試。");
   } catch (AbandonedMutexException) { /* The durable record decides how to resume. */ }
   try { return work(); }
   finally { gate.ReleaseMutex(); }
  }
 }

 Record NewRecord(string from, string to) {
  for (int attempt = 0; attempt < 16; attempt++) {
   var record = new Record(Guid.NewGuid().ToString("N"), from, to, Phase.Prepared);
   if (!(new[] { record.Stage, record.Old, record.Backup, record.Failed }).Any(name => LoginUpdateFiles.Exists(Path.Combine(root, name))) &&
       !LoginUpdateFiles.Exists(Path.Combine(runtime, record.Parked))) return record;
  }
  throw new LoginUpdateException("無法選出未使用的備份資料夾名稱。請保留現況並聯絡管理員。");
 }

 internal Result Install(string archive, string digest, string targetVersion) {
  return Exclusive(() => {
   ValidateRoot();
   var previous = ReadRecord();
   if (previous != null && previous.Step != Phase.Completed && previous.Step != Phase.RolledBack)
    throw new LoginUpdateException("上次更新尚未完成。請關閉後重新開啟 Choose.exe，讓它先復原。");
   string from = CurrentVersion();
   if (!LoginUpdateFiles.IsVersion(targetVersion) || LoginUpdateFiles.Compare(targetVersion, from) <= 0)
    throw new LoginUpdateException("這個更新包的版本沒有比目前的登入版新。請解壓縮較新的完整更新包後再試。");
   if (LoginUpdateFiles.StillInUse(runtime)) throw new LoginUpdateException(LoginUpdateFiles.RunningMessage + "。若已結束，請關閉正在使用程式檔案的其他視窗。");
   // The legacy runtime handles this first-install request on any launch.
   // Let the user finish that installation before a rollback can start it.
   if (LoginUpdateFiles.Exists(Path.Combine(data, "startup-request")))
    throw new LoginUpdateException("舊版安裝還有一次登入自啟設定待完成。請先用原本的捷徑開啟小幫手，確認登入自啟設定後，從通知區結束再更新。");
   var disk = Path.GetPathRoot(root);
   try { Setup.CheckVolume(disk); }
   catch (IOException) { throw new LoginUpdateException("更新需要權限合格的本機 NTFS 磁碟及至少 1 GB 可用空間。請檢查空間並請管理員核對磁碟。"); }
   Stream stream;
   LoginUpdateFiles.Payload payload;
   try {
    stream = Setup.Verified(archive, digest);
    try { payload = new LoginUpdateFiles.Payload(stream, root); }
    catch { stream.Dispose(); throw; }
   } catch (Exception ex) {
    if (!(ex is IOException || ex is InvalidDataException || ex is UnauthorizedAccessException || ex is ArgumentException)) throw;
    throw new LoginUpdateException("登入版更新包不完整、內容不符或無法讀取。請重新解壓縮完整新版，核對下載頁的 SHA-256 後再試。");
   }
   using (stream)
   using (payload) {
    if (payload.Version != targetVersion)
     throw new LoginUpdateException("更新包內的登入版版本與選擇視窗不符。請重新解壓縮完整新版。");
    var dataTree = LoginUpdateFiles.Scan(data, false);
    LoginUpdateFiles.Scan(runtime, false);
    long free = new DriveInfo(disk).AvailableFreeSpace;
#if MODE_TESTS
    free = TestFreeSpace ?? free;
#endif
    long allocation = LoginUpdateFiles.AllocationUnit(disk);
    if (free < checked(Reserve + payload.Bytes + dataTree.Bytes + (payload.Count + dataTree.Count) * allocation))
     throw new LoginUpdateException("磁碟空間不足以放新版及設定備份。請先騰出磁碟空間，再按一次更新。");
    var record = NewRecord(from, targetVersion);
    return Change(record, payload);
   }
  });
 }

 Result Change(Record record, LoginUpdateFiles.Payload payload) {
  string stage = Path.Combine(root, record.Stage), old = Path.Combine(root, record.Old), backup = Path.Combine(root, record.Backup);
  string exe = Path.Combine(runtime, LoginUpdateFiles.Exe), parked = Path.Combine(runtime, record.Parked);
  Process child = null;
  NamedPipeServerStream pipe = null;
  string reason = "無法寫入更新進度紀錄。請檢查磁碟空間與資料夾權限。";
  try {
   Report("正在解壓並核對新版");
   RecordStep(record, Phase.Prepared);
   reason = "無法解壓或核對新版。請重新解壓縮完整更新包。";
   LoginUpdateFiles.CreateDirectoryNew(stage);
   payload.Extract(stage);
   RecordStep(record, Phase.Staged);
   Report("正在備份設定與收件紀錄");
   reason = "無法備份或核對設定。請結束小幫手並檢查磁碟空間。";
   LoginUpdateFiles.CreateDirectoryNew(backup);
   var copied = LoginUpdateFiles.Scan(data, true, backup);
   if (!copied.Entries.SequenceEqual(LoginUpdateFiles.Scan(backup, true).Entries))
    throw new InvalidDataException();
   RecordStep(record, Phase.BackedUp);
   Report("正在更換登入版程式");
   reason = "無法換名程式資料夾。請結束小幫手，並關閉正在使用程式檔案的其他視窗。";
   if (LoginUpdateFiles.StillInUse(runtime)) throw new LoginUpdateException(LoginUpdateFiles.RunningMessage + "。");
   Checkpoint("BeforeParking");
   // Rename the launch target first. NTFS can rename a running image, but an
   // exclusive write-open cannot succeed while a process still maps the image.
   // The fixed launch path remains unavailable until the runtime has moved.
   LoginUpdateFiles.Move(exe, parked);
   Checkpoint("Parked");
   if (LoginUpdateFiles.StillInUse(runtime, record.Parked)) throw new LoginUpdateException(LoginUpdateFiles.RunningMessage + "。若已結束，請關閉正在使用程式檔案的其他視窗。");
   if (!copied.Entries.SequenceEqual(LoginUpdateFiles.Scan(data, true).Entries))
    throw new LoginUpdateException("備份後發現設定或紀錄有變動。" + LoginUpdateFiles.RunningMessage + "。");
   LoginUpdateFiles.Move(runtime, old);
   Checkpoint("OldMoved");
   LoginUpdateFiles.Move(Path.Combine(old, record.Parked), Path.Combine(old, LoginUpdateFiles.Exe));
   RecordStep(record, Phase.OldSaved);
   LoginUpdateFiles.Move(stage, runtime);
   Checkpoint("StageMoved");
   RecordStep(record, Phase.NewPlaced);
   Report("正在等新版後台確認就緒");
   reason = "新版後台無法啟動或未在時限內確認就緒。請保留備份並聯絡管理員。";
   pipe = ReadinessPipe(record);
   RecordStep(record, Phase.Launching);
   child = Start("--login-update=" + record.Id);
   RecordStep(record, Phase.Started);
   AwaitReadiness(pipe, child, record);
   RecordStep(record, Phase.Ready);
   if (child.HasExited) throw new IOException();
   long oldBytes = LoginUpdateFiles.Scan(old, false).Bytes;
   RecordStep(record, Phase.Completed);
   return new Result { Success = true, Version = record.To, OldFolder = old, OldBytes = oldBytes, Backup = backup };
  } catch (Exception ex) {
#if MODE_TESTS
   TestFailure = ex;
#endif
   if (ex is LoginUpdateException) reason = ex.Message;
   if (pipe != null) { pipe.Dispose(); pipe = null; }
   try {
    Report("更新未完成，正在還原舊版");
    StopOwnChild(child);
    var saved = ReadRecord();
    if (saved == null || saved.Id != record.Id) throw new LoginUpdateException(reason);
    return Restore(saved, reason);
   } catch (LoginUpdateException) { throw; }
   catch (Exception) {
    throw RecoveryBlocked(reason, record);
   }
  } finally {
   if (pipe != null) pipe.Dispose();
   if (child != null) child.Dispose();
  }
 }

 void Report(string step) { if (Progress != null) Progress(step); }

 internal string OpenCurrent() {
  return Exclusive(() => {
   string version = CurrentVersion();
   var record = ReadRecord();
   if (record != null && record.Step != Phase.Completed && record.Step != Phase.RolledBack)
    throw new LoginUpdateException("上次更新尚未完成，請用開始功能表的登入版捷徑復原。");
   using (Start("")) {}
   return version;
  });
 }

 internal Result Recover() {
  if (!Installed) return null;
  return Exclusive(() => {
   // The candidate can be an unfinished first install. Only updates have a journal.
   LoginUpdateFiles.Parents(root);
   if (!LoginUpdateFiles.Exists(journalPath)) return null;
   ValidateRoot();
   var record = ReadRecord();
   // A finished record never blocks: the user may have put the kept old version back.
   if (record.Step == Phase.Completed || record.Step == Phase.RolledBack) return null;
   string reason = "上次更新中斷，已檢查進度並保留備份。";
   try { return Restore(record, reason); }
   catch (LoginUpdateException) { throw; }
   catch (Exception) { throw RecoveryBlocked(reason, record); }
  });
 }

 LoginUpdateException RecoveryBlocked(string reason, Record record) {
  string backup = Path.Combine(root, record.Backup);
  return new LoginUpdateException(reason + "\n目前未能啟動舊版。請結束通知區的小幫手，關閉開著的程式檔案，再重開 Choose.exe。\n安裝資料夾：" +
   root + (LoginUpdateFiles.Exists(backup) ? "\n備份位置：" + backup : ""));
 }

 string VersionAt(string path, Record record, out bool parked) {
  LoginUpdateFiles.Plain(path, true);
  LoginUpdateFiles.CheckAcl(path, sid, false);
  parked = LoginUpdateFiles.Exists(Path.Combine(path, record.Parked));
  if (parked && LoginUpdateFiles.Exists(Path.Combine(path, LoginUpdateFiles.Exe))) throw InvalidJournal();
  return LoginUpdateFiles.RuntimeVersion(path, parked ? record.Parked : LoginUpdateFiles.Exe);
 }

 Result Restore(Record record, string reason) {
  string old = Path.Combine(root, record.Old), stage = Path.Combine(root, record.Stage);
  string failed = Path.Combine(root, record.Failed), backup = Path.Combine(root, record.Backup);
  bool hasOld = LoginUpdateFiles.Exists(old), hasStage = LoginUpdateFiles.Exists(stage);
  bool hasFailed = LoginUpdateFiles.Exists(failed), hasBackup = LoginUpdateFiles.Exists(backup);
  foreach (var owned in new[] { stage, failed, backup }.Where(LoginUpdateFiles.Exists)) {
   LoginUpdateFiles.Plain(owned, true);
   LoginUpdateFiles.CheckAcl(owned, sid, false);
  }
  bool parked = false, oldParked = false;
  string active = LoginUpdateFiles.Exists(runtime) ? VersionAt(runtime, record, out parked) : null;
  if (hasOld && VersionAt(old, record, out oldParked) != record.From) throw InvalidJournal();
  bool oldActive = active == record.From && !hasOld;
  bool newActive = active == record.To && hasOld && !parked && !oldParked && !hasStage && !hasFailed;
  bool between = active == null && hasOld && (hasStage != hasFailed);
  bool placed = newActive && hasBackup;
  bool valid;
  switch (record.Step) {
   case Phase.Prepared: valid = oldActive && !parked && !hasBackup && !hasFailed; break;
   case Phase.Staged: valid = oldActive && !parked && hasStage && !hasFailed; break;
   case Phase.BackedUp: valid = (oldActive || between) && hasStage && hasBackup && !hasFailed; break;
   case Phase.OldSaved: valid = (between && hasStage && !oldParked && hasBackup) || placed; break;
   case Phase.NewPlaced:
   case Phase.Launching:
   case Phase.Started:
   case Phase.Ready: valid = placed; break;
   case Phase.Restoring: valid = oldActive || newActive || between; break;
   case Phase.Restored: valid = oldActive && !parked; break;
   default: valid = false; break;
  }
  if (!valid) throw InvalidJournal();
  if (newActive) {
   var watch = Stopwatch.StartNew();
   while (LoginUpdateFiles.InUse(runtime) && watch.ElapsedMilliseconds < 6000) Thread.Sleep(100);
   if (LoginUpdateFiles.InUse(runtime)) throw RecoveryBlocked(reason, record);
  }
  if (record.Step != Phase.Restored) {
   RecordStep(record, Phase.Restoring);
   if (newActive) LoginUpdateFiles.Move(runtime, failed);
   if (hasOld) {
    if (oldParked) LoginUpdateFiles.Move(Path.Combine(old, record.Parked), Path.Combine(old, LoginUpdateFiles.Exe));
    LoginUpdateFiles.Move(old, runtime);
   }
   if (parked) LoginUpdateFiles.Move(Path.Combine(runtime, record.Parked), Path.Combine(runtime, LoginUpdateFiles.Exe));
   if (CurrentVersion() != record.From) throw InvalidJournal();
   RecordStep(record, Phase.Restored);
  }
  using (Start("")) {}
  RecordStep(record, Phase.RolledBack);
  return new Result { Version = record.From, Reason = reason, Backup = hasBackup ? backup : null };
 }

 Process Start(string arguments) {
  return Process.Start(new ProcessStartInfo(Path.Combine(runtime, LoginUpdateFiles.Exe), arguments) {
   UseShellExecute = false, WorkingDirectory = runtime
  });
 }

 static void StopOwnChild(Process child) {
  if (child == null || child.HasExited || child.WaitForExit(3000)) return;
  try { child.Kill(); }
  catch (InvalidOperationException) { if (!child.HasExited) throw; }
  if (!child.WaitForExit(3000)) throw new IOException();
 }

 NamedPipeServerStream ReadinessPipe(Record record) {
  var security = new PipeSecurity();
  security.AddAccessRule(new PipeAccessRule(sid, PipeAccessRights.FullControl, AccessControlType.Allow));
  return new NamedPipeServerStream("LINEPhotoInbox.Update." + record.Id, PipeDirection.InOut, 1,
   PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 128, 128, security);
 }

 [DllImport("kernel32.dll", SetLastError = true)]
 static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);

 static void WaitFor(IAsyncResult operation, Process child, Stopwatch watch, int limit) {
  while (!operation.IsCompleted) {
   if (child.HasExited || watch.ElapsedMilliseconds >= limit) throw new IOException();
   Thread.Sleep(50);
  }
  if (child.HasExited || watch.ElapsedMilliseconds >= limit) throw new IOException();
 }

 void AwaitReadiness(NamedPipeServerStream pipe, Process child, Record record) {
  int limit = ReadyTimeout;
#if MODE_TESTS
  limit = TestTimeout ?? limit;
#endif
  var watch = Stopwatch.StartNew();
  var connected = pipe.BeginWaitForConnection(null, null);
  WaitFor(connected, child, watch, limit);
  pipe.EndWaitForConnection(connected);
  uint pid;
  if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid) || pid != child.Id)
   throw new LoginUpdateException("新版後台的啟動回報來源不符。請重新核對更新包。");
  var reply = new byte[128];
  int used = 0;
  while (used < reply.Length) {
   var read = pipe.BeginRead(reply, used, reply.Length - used, null, null);
   WaitFor(read, child, watch, limit);
   int count = pipe.EndRead(read);
   if (count == 0) throw new IOException();
   used += count;
   if (reply[used - 1] == '\n') {
    if (Encoding.ASCII.GetString(reply, 0, used) == record.To + "\n") return;
    throw new LoginUpdateException("新版後台回報的版本與更新包不符。請重新核對更新包。");
   }
  }
  throw new IOException();
 }
}
