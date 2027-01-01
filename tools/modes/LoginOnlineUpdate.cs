using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class LoginOnlineUpdate {
 internal const string Launcher = "LoginLauncher.exe", Runner = "LoginUpdate.exe", Work = "login-online-update";
 const string Handoff = "handoff.state";
 const string RunOnce = @"Software\Microsoft\Windows\CurrentVersion\RunOnce";
 const string RecoveryName = "!LINEPhotoInbox.Login.Recover";
 const string Shortcut = "LINE 拍照收件小幫手（登入版）.lnk";
 static readonly Regex Id = new Regex(@"\A[0-9a-f]{32}\z");
 static readonly Regex Hash = new Regex(@"\A[0-9a-f]{64}\z");
 static readonly Regex ZipName = new Regex(@"\ALINEPhotoInbox-(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)-Login\.zip\z");
 static string RecoveryCommand(string root) { return "\"" + Path.Combine(root, Launcher) + "\" --recover-online"; }

 internal static void SetShortcut(string root) {
#if MODE_TESTS
  if (Fixture(root)) return;
#endif
  var launcher = Path.Combine(root, Launcher);
  LoginUpdateFiles.Plain(launcher, false);
  var link = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Shortcut);
  bool existed = LoginUpdateFiles.Exists(link);
  if (existed) LoginUpdateFiles.Plain(link, false);
  dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
  dynamic shortcut = shell.CreateShortcut(link);
  string target = shortcut.TargetPath;
  if (existed && (!string.IsNullOrEmpty((string)shortcut.Arguments) ||
      (!Same(target, launcher) && !Same(target, Inbox(root))))) throw new IOException();
  shortcut.TargetPath = launcher;
  shortcut.WorkingDirectory = root;
  shortcut.IconLocation = launcher + ",0";
  shortcut.Save();
  dynamic saved = shell.CreateShortcut(link);
  if (!Same((string)saved.TargetPath, launcher) || !string.IsNullOrEmpty((string)saved.Arguments)) throw new IOException();
 }

 static bool Same(string left, string right) { return string.Equals(left, right, StringComparison.OrdinalIgnoreCase); }
 static string Inbox(string root) { return Path.Combine(root, "Runtime", LoginUpdateFiles.Exe); }
 static string Staged(string root) { return Path.Combine(root, Work, Runner); }

 static void PrepareLauncher(string root, Stream trusted) {
  var target = Path.Combine(root, Launcher);
  var partial = Path.Combine(root, Work, "launcher.part");
  if (LoginUpdateFiles.Exists(target)) LoginUpdateFiles.Plain(target, false);
  using (var file = new FileStream(partial, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) {
   trusted.CopyTo(file);
   file.Flush(true);
  }
  LoginUpdateFiles.Move(partial, target, true);
 }

 static string OwnPin() {
  using (var own = File.Open(Application.ExecutablePath, FileMode.Open, FileAccess.Read, FileShare.Read)) return Setup.Hash(own);
 }

 static void RecoveryRegistration(string root, bool enable) {
#if MODE_TESTS
  if (Fixture(root)) return;
#endif
  using (var key = enable ? Registry.CurrentUser.CreateSubKey(RunOnce) : Registry.CurrentUser.OpenSubKey(RunOnce, true)) {
   if (key == null) return;
   string command = RecoveryCommand(root);
   var previous = key.GetValue(RecoveryName);
   if (enable) {
    if (command.Length >= 260 || (previous != null && !Same(previous as string, command))) throw new IOException();
    key.SetValue(RecoveryName, command, RegistryValueKind.String);
    key.Flush();
   } else if (Same(previous as string, command)) { key.DeleteValue(RecoveryName, false); key.Flush(); }
  }
 }

 static Mutex OnlineGate(string root) {
  var sid = WindowsIdentity.GetCurrent().User;
  var access = new MutexSecurity();
  access.AddAccessRule(new MutexAccessRule(sid, MutexRights.FullControl, AccessControlType.Allow));
  string digest;
  using (var data = new MemoryStream(Encoding.UTF8.GetBytes(root.ToUpperInvariant()))) digest = Setup.Hash(data);
  bool created;
  return new Mutex(false, @"Global\LINEPhotoInbox.Online." + sid.Value + "." + digest, out created, access);
 }

 static bool Take(Mutex gate, int milliseconds) {
  try { return gate.WaitOne(milliseconds); }
  catch (AbandonedMutexException) { return true; }
 }

 // Inspect every entry before removing anything. No recursion and no wildcard deletion.
 internal static void Clean(string root, bool keepRunner) {
  var work = Path.Combine(root, Work);
  if (!LoginUpdateFiles.Exists(work)) return;
  LoginUpdateFiles.Plain(work, true);
  LoginUpdateFiles.CheckAcl(work, WindowsIdentity.GetCurrent().User, false);
  var files = Directory.GetFileSystemEntries(work);
  foreach (var file in files) {
   LoginUpdateFiles.Plain(file, false);
   var name = Path.GetFileName(file);
   if (name != Runner && name != Handoff && name != "setup.part" && name != "launcher.part" && !ZipName.IsMatch(name)) throw new IOException();
  }
  foreach (var file in files) {
   var name = Path.GetFileName(file);
   if (!keepRunner || (name != Runner && name != Handoff)) { LoginUpdateFiles.Plain(file, false); File.Delete(file); }
  }
  if (!keepRunner) Directory.Delete(work);
 }

 [DllImport("kernel32.dll", SetLastError = true)]
 static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);

 static string ReadLine(Stream stream, int timeout) {
  var watch = Stopwatch.StartNew();
  var bytes = new byte[384];
  for (int n = 0; n < bytes.Length; n++) {
   var read = stream.BeginRead(bytes, n, 1, null, null);
   using (var ready = read.AsyncWaitHandle) {
    if (!ready.WaitOne(Math.Max(0, timeout - (int)watch.ElapsedMilliseconds))) throw new IOException();
    if (stream.EndRead(read) == 0) throw new EndOfStreamException();
   }
   if (bytes[n] == 10) return Encoding.ASCII.GetString(bytes, 0, n);
   if (bytes[n] < 32 || bytes[n] > 126) throw new IOException();
  }
  throw new IOException();
 }

 static void Send(Stream pipe, string line) {
  var bytes = Encoding.ASCII.GetBytes(line + "\n");
  pipe.Write(bytes, 0, bytes.Length);
 }

 static Process OpenProcess(int pid, string image) {
  var process = Process.GetProcessById(pid);
  try {
   var handle = process.Handle;
   if (handle == IntPtr.Zero || !Same(process.MainModule.FileName, image)) throw new IOException();
   return process;
  } catch { process.Dispose(); throw; }
 }

 static Process Launch(string file, string args, string root) {
  return Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = false, WorkingDirectory = root });
 }

 static void CheckSettings(string root) {
  if (LoginUpdateFiles.Exists(Path.Combine(root, @"Data\startup-request"))) throw new IOException();
 }

 static string HandoffPath(string root) { return Path.Combine(root, Work, Handoff); }

 static void RecordHandoff(string root) {
  using (var file = new FileStream(HandoffPath(root), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) {
   file.WriteByte(1);
   file.Flush(true);
  }
 }

 static bool HasHandoff(string root) {
  var file = HandoffPath(root);
  if (!LoginUpdateFiles.Exists(file)) return false;
  LoginUpdateFiles.Parents(Path.GetDirectoryName(file));
  LoginUpdateFiles.Plain(file, false);
  using (var input = File.OpenRead(file)) return input.Length == 1 && input.ReadByte() == 1;
 }

#if MODE_TESTS
 static bool Fixture(string root) {
  var path = Path.Combine(root, "online-fixture");
  return File.Exists(path) && File.ReadAllText(path) == "LPI60";
 }
#endif

 static string UserReason(Exception error) {
  if (error is LoginUpdateException && error.Message.IndexOfAny(new[] {'\\','\r','\n'}) < 0) return error.Message;
  return "更新程式無法完成核對或存取檔案。請檢查空間與資料夾權限，並保留舊版與備份。";
 }

 static void Apply(string root, string id, int pid, LoginUpdate updater, OnlineWindow window, Action handedOff) {
  bool committed = false, registered = false, parentExited = false, safeToClear = false;
  string from = null;
  try {
   using (var parent = OpenProcess(pid, Inbox(root)))
   using (var gate = OnlineGate(root))
   using (var pipe = new NamedPipeClientStream(".", "LINEPhotoInbox.Online." + id, PipeDirection.InOut, PipeOptions.Asynchronous)) {
    pipe.Connect(10000);
    uint owner;
    if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out owner) || owner != pid) throw new IOException();
    if (!Take(gate, 0)) { Send(pipe, "ERROR busy"); return; }
    try {
     var fields = ReadLine(pipe, 10000).Split(' ');
     long size, expanded, entries;
     if (fields.Length != 6 || !LoginUpdateFiles.IsVersion(fields[0]) || !LoginUpdateFiles.IsVersion(fields[1]) ||
         LoginUpdateFiles.Compare(fields[1], fields[0]) <= 0 || !Hash.IsMatch(fields[3]) ||
         !long.TryParse(fields[2], NumberStyles.None, CultureInfo.InvariantCulture, out size) || size < 1 || size >= 2147483648L ||
         !long.TryParse(fields[4], NumberStyles.None, CultureInfo.InvariantCulture, out expanded) || expanded < 1 || expanded > 4294967296L ||
         !long.TryParse(fields[5], NumberStyles.None, CultureInfo.InvariantCulture, out entries) || entries < 1 || entries > 100000) throw new IOException();
     from = updater.CurrentVersion();
     if (from != fields[0]) throw new IOException();
     try { CheckSettings(root); }
     catch { Send(pipe, "ERROR settings"); return; }
     string package = Path.Combine(root, Work, "LINEPhotoInbox-" + fields[1] + "-Login.zip");
     string pin = fields[3].ToUpperInvariant();
     FileStream verified = null;
     try {
      verified = Setup.Verified(package, pin);
      using (var payload = new LoginUpdateFiles.Payload(verified, root)) {
       if (verified.Length != size || payload.Version != fields[1] || payload.Bytes != expanded || payload.Count != entries)
        throw new InvalidDataException();
       payload.VerifyOnlineRunner();
      }
     } catch { if (verified != null) verified.Dispose(); Send(pipe, "ERROR changed"); return; }
     FileStream launcher;
     try { launcher = Setup.Verified(Path.Combine(root, Launcher), OwnPin()); }
     catch { verified.Dispose(); Send(pipe, "ERROR recovery"); return; }
     using (verified)
     using (launcher) {
      try { SetShortcut(root); }
      catch { Send(pipe, "ERROR recovery"); return; }
      Send(pipe, "READY");
      try { if (ReadLine(pipe, 50000) != "COMMIT") return; }
      catch (IOException) { return; }
      try { RecoveryRegistration(root, true); registered = true; RecordHandoff(root); }
      catch { Send(pipe, "ERROR recovery"); return; }
      window.Step("正在等待舊版完成佇列並關閉");
      Send(pipe, "GO");
      committed = true;
      handedOff();
      int exitTimeout = 20000;
#if MODE_TESTS
      if (Fixture(root)) exitTimeout = 1500;
#endif
      if (!parent.WaitForExit(exitTimeout)) {
       safeToClear = true;
       try { Send(pipe, "TIMEOUT"); } catch (IOException) { }
       window.Finish("後台未在時限內關閉", "目前仍是 " + from + "。請檢查首頁收件狀態。若仍未收件，從通知區結束後用開始功能表捷徑重新開啟。", false);
       return;
      }
      parentExited = true;
      updater.Progress = window.Step;
      var result = updater.Install(package, pin, fields[1]);
      safeToClear = true;
      if (result.Success) window.Finish("更新完成，已開啟新版後台", "目前版本 " + result.Version + "。請在首頁確認收件狀態。", true);
      else window.Finish("更新失敗，已換回 " + result.Version, result.Reason + "\n已開啟舊版後台，請在首頁確認收件狀態。", false);
     }
    } finally { gate.ReleaseMutex(); }
   }
  } catch (Exception error) {
   if (!committed) return;
   var detail = "請用開始功能表的登入版捷徑復原，並確認版本與收件狀態。";
   if (parentExited) try {
    var recovered = updater.Recover();
    string version = recovered == null ? updater.OpenCurrent() : recovered.Version;
    detail = "已開啟 " + version + "。請在首頁確認收件狀態。";
    safeToClear = true;
   } catch { /* The journal and recovery entry are preserved. */ }
   window.Finish("更新未完成", UserReason(error) + "\n" + detail, false);
  } finally {
   if (registered && (!committed || safeToClear)) try { RecoveryRegistration(root, false); } catch { }
   if (committed) {
    try { Clean(root, true); } catch { window.CleanupWarning(); }
   } else window.CloseWhenReady();
  }
 }

 static string CleanupEvent(int pid, string token) { return @"Local\LINEPhotoInbox.Cleanup." + pid + "." + token; }

 static void StartCleaner(string root) {
  int pid = Process.GetCurrentProcess().Id;
  string token = Guid.NewGuid().ToString("N");
  using (var ready = new EventWaitHandle(false, EventResetMode.AutoReset, CleanupEvent(pid, token)))
  using (Setup.Verified(Path.Combine(root, Launcher), OwnPin()))
  using (Launch(Path.Combine(root, Launcher), "--clean-online " + pid + " " + token, root)) { ready.WaitOne(3000); }
 }

 [STAThread] public static int Main(string[] args) {
  try {
   string image = Application.ExecutablePath, folder = Path.GetDirectoryName(image);
   bool stable = Same(Path.GetFileName(image), Launcher);
   var root = stable ? folder : Path.GetDirectoryName(folder);
   LoginUpdate updater;
#if MODE_TESTS
   if (Fixture(root)) {
    updater = LoginUpdate.ForTest(root);
    var cut = Path.Combine(root, "online-cut");
    if (File.Exists(cut)) {
     string checkpoint = File.ReadAllText(cut);
     updater.Interrupt = step => { if (step == checkpoint) Environment.Exit(91); };
    }
    updater.TestTimeout = 1500;
   } else
#endif
   updater = LoginUpdate.AtInstalledRoot(root);
   updater.ValidateRoot();
   Application.EnableVisualStyles();
   int pid;
   if (!stable && Same(folder, Path.Combine(root, "Runtime")) && args.Length == 4 && args[0] == "--broker" &&
       Id.IsMatch(args[1]) && int.TryParse(args[2], out pid) && pid > 0 && Hash.IsMatch(args[3])) {
    using (OpenProcess(pid, Inbox(root)))
    using (var trusted = Setup.Verified(Staged(root), args[3].ToUpperInvariant())) {
     PrepareLauncher(root, trusted);
     using (Launch(Staged(root), "--apply " + args[1] + " " + pid, root)) { }
    }
    return 0;
   }
   if (!stable && Same(image, Staged(root)) && args.Length == 3 && args[0] == "--apply" &&
       Id.IsMatch(args[1]) && int.TryParse(args[2], out pid) && pid > 0) {
    bool committed = false;
    var window = new OnlineWindow(view => Apply(root, args[1], pid, updater, view, () => committed = true));
#if MODE_TESTS
    if (Fixture(root)) window.TestFolder = root;
#endif
    Application.Run(window);
    if (committed) try { StartCleaner(root); } catch { }
    return 0;
   }
   if (!stable) return 1;
   if (args.Length == 3 && args[0] == "--clean-online" && int.TryParse(args[1], out pid) && pid > 0 && Id.IsMatch(args[2])) {
    // Open the mapped worker before it exits. A reused PID cannot authorize cleaning.
    using (var worker = OpenProcess(pid, Staged(root)))
    using (var ready = EventWaitHandle.OpenExisting(CleanupEvent(pid, args[2]))) {
     ready.Set();
     if (!worker.WaitForExit(15000)) return 1;
    }
    using (var gate = OnlineGate(root)) {
     if (!Take(gate, 0)) return 1;
     try { Clean(root, false); } finally { gate.ReleaseMutex(); }
    }
    return 0;
   }
   if (args.Length != 0 && (args.Length != 1 || args[0] != "--recover-online")) return 1;
   using (var gate = OnlineGate(root)) {
    if (!Take(gate, 0)) {
     if (args.Length == 0) MessageBox.Show("登入版更新仍在進行，請等更新視窗顯示結果。", "登入版更新");
     return 1;
    }
    try {
     bool running = LoginUpdateFiles.Exists(Inbox(root)) && LoginUpdateFiles.InUse(Path.Combine(root, "Runtime"));
     var result = updater.Recover();
     try { if (result != null || !running || HasHandoff(root)) Clean(root, false); }
     catch { if (args.Length == 0) MessageBox.Show("上次的更新暫存含有無法清理的檔案。請保留資料夾，並聯絡管理員。", "登入版更新"); }
     if (result == null) updater.OpenCurrent();
     RecoveryRegistration(root, false);
     if (result != null
#if MODE_TESTS
      && !Fixture(root)
#endif
     ) MessageBox.Show("上次更新中斷，已換回 " + result.Version + " 並開啟舊版後台。請回首頁確認收件。", "登入版復原");
    } finally { gate.ReleaseMutex(); }
   }
   return 0;
  } catch (Exception error) {
   if (args.Length == 0 || (args.Length == 1 && args[0] == "--recover-online"))
    MessageBox.Show(UserReason(error) + "\n請關閉其他更新視窗後，再用開始功能表捷徑復原，或開啟完整更新包內的 Choose.exe。", "登入版復原");
   return 1;
  }
 }
}

internal sealed class OnlineWindow : Form {
 readonly Label headline = new Label(), detail = new Label();
 readonly Button close = new Button();
 bool finished;
#if MODE_TESTS
 internal string TestFolder;
 void Capture(string name) {
  if (TestFolder == null) return;
  using (var image = new Bitmap(Width, Height)) {
   DrawToBitmap(image, new Rectangle(Point.Empty, Size));
   image.Save(Path.Combine(TestFolder, name + ".png"));
  }
 }
#endif
 internal OnlineWindow(Action<OnlineWindow> action) {
  Text = "LINE 拍照收件小幫手 · 登入版更新";
  StartPosition = FormStartPosition.CenterScreen;
  ClientSize = new Size(526, 244);
  FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false;
  BackColor = Color.FromArgb(248, 246, 237);
  ForeColor = Color.FromArgb(25, 61, 66);
  Font = new Font("Microsoft JhengHei UI", 11);
  headline.SetBounds(22, 20, 482, 46); headline.Font = new Font(Font.FontFamily, 17, FontStyle.Bold);
  headline.Text = "更新中，請勿關機";
  detail.SetBounds(24, 76, 476, 109); detail.Text = "正在核對更新包與復原入口";
  close.SetBounds(404, 190, 96, 34); close.Text = "關閉"; close.Enabled = false;
  close.Click += delegate { Close(); };
  Controls.AddRange(new Control[]{headline, detail, close});
  FormClosing += (sender, args) => { if (!finished && args.CloseReason == CloseReason.UserClosing) args.Cancel = true; };
  Shown += delegate {
#if MODE_TESTS
   Capture("online-progress");
#endif
   Task.Run(() => action(this));
  };
 }

 void OnUi(Action action) { if (!IsDisposed) BeginInvoke(action); }
 internal void Step(string step) { OnUi(() => detail.Text = step); }
 internal void Finish(string title, string message, bool success) {
  OnUi(() => {
   headline.Text = title; detail.Text = message; close.Enabled = true; finished = true; AcceptButton = close;
   int dismiss = success ? 15000 : 0;
#if MODE_TESTS
   Capture(success ? "online-complete" : "online-failed");
   if (TestFolder != null) dismiss = 150;
#endif
   if (dismiss > 0) {
    var timer = new System.Windows.Forms.Timer { Interval = dismiss };
    timer.Tick += delegate { timer.Dispose(); Close(); }; timer.Start();
   }
  });
 }
 internal void CleanupWarning() { OnUi(() => detail.Text += "\n暫存未清除。請保留陌生檔案，結束後用捷徑重新開啟。 "); }
 internal void CloseWhenReady() { OnUi(() => { finished = true; Close(); }); }
}
