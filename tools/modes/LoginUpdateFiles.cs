using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class LoginUpdateException : IOException {
 internal LoginUpdateException(string message) : base(message) {}
}

internal static class LoginUpdateFiles {
 internal const string RunningMessage = "請先從右下角通知區結束小幫手，再按一次更新";
 internal const string Package = @"resources\app\package.json";
 internal const string Exe = "Inbox.exe";
 internal const int MaxManifest = 1024 * 1024;

 internal static bool IsVersion(string value) {
  return value != null && value.Length <= 96 &&
   Regex.IsMatch(value, @"\A(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\z");
 }

 internal static int Compare(string left, string right) {
  var a = left.Split('.');
  var b = right.Split('.');
  for (int i = 0; i < a.Length; i++) {
   int byLength = a[i].Length.CompareTo(b[i].Length);
   if (byLength != 0) return byLength;
   int byNumber = string.CompareOrdinal(a[i], b[i]);
   if (byNumber != 0) return byNumber;
  }
  return 0;
 }

 internal static string Manifest(Stream file) {
  try {
   using (var reader = new StreamReader(file, new UTF8Encoding(false, true), true, 4096, true)) {
    var contents = new char[MaxManifest + 1];
    int count = reader.ReadBlock(contents, 0, contents.Length);
    if (count > MaxManifest) throw new InvalidDataException();
    var json = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(new string(contents, 0, count));
    object login, version;
    if (json == null || !json.TryGetValue("photoInboxLogin", out login) || !true.Equals(login) ||
        !json.TryGetValue("version", out version) || !IsVersion(version as string)) throw new InvalidDataException();
    return (string)version;
   }
  } catch (Exception ex) {
   if (!(ex is ArgumentException || ex is InvalidOperationException || ex is InvalidDataException || ex is DecoderFallbackException)) throw;
   throw new LoginUpdateException("無法確認這是登入版或版本格式不正確。請保留安裝資料夾並聯絡管理員。");
  }
 }

 internal static bool Exists(string path) {
  try { File.GetAttributes(path); return true; }
  catch (FileNotFoundException) { return false; }
  catch (DirectoryNotFoundException) { return false; }
 }

 internal static void Plain(string path, bool directory) {
  var attributes = File.GetAttributes(path);
  if ((attributes & FileAttributes.ReparsePoint) != 0)
   throw new LoginUpdateException("發現連結或磁碟掛載點，已停止。請保留資料夾並聯絡管理員。");
  if (((attributes & FileAttributes.Directory) != 0) != directory)
   throw new LoginUpdateException("安裝資料夾結構不正確。請保留資料夾並聯絡管理員。");
 }

 internal static void Parents(string path) {
  for (var directory = new DirectoryInfo(path); directory != null; directory = directory.Parent)
   Plain(directory.FullName, true);
 }

 internal static void CheckAcl(string root, SecurityIdentifier sid, bool protectedRoot) {
  CheckAcl(Directory.GetAccessControl(root, AccessControlSections.Owner | AccessControlSections.Access), sid, protectedRoot);
 }

 internal static void CheckAcl(DirectorySecurity acl, SecurityIdentifier sid, bool protectedRoot) {
  var expected = Setup.PrivateSecurity(sid.Value);
  // Compare the complete rule set so that write grants, deny rules and inheritance
  // changes cannot be hidden by an otherwise valid owner or allow rule.
  Func<DirectorySecurity, string[]> rules = security => security.GetAccessRules(true, true, typeof(SecurityIdentifier))
   .Cast<FileSystemAccessRule>()
   .Select(rule => string.Join("|", rule.IdentityReference.Value, rule.FileSystemRights, rule.AccessControlType,
    rule.InheritanceFlags, rule.PropagationFlags))
   .OrderBy(rule => rule, StringComparer.Ordinal).ToArray();
  if (!sid.Equals(acl.GetOwner(typeof(SecurityIdentifier))) ||
      (protectedRoot && !acl.AreAccessRulesProtected) || !rules(acl).SequenceEqual(rules(expected)))
   throw new LoginUpdateException("安裝資料夾的擁有者或權限不符。請用原安裝帳號，保留資料夾並請管理員檢查權限。");
 }

 internal static string RuntimeVersion(string runtime, string executable) {
  Plain(runtime, true);
  Plain(Path.Combine(runtime, executable), false);
  var package = Path.Combine(runtime, Package);
  Plain(Path.Combine(runtime, "resources"), true);
  Plain(Path.GetDirectoryName(package), true);
  Plain(package, false);
  using (var file = File.Open(package, FileMode.Open, FileAccess.Read, FileShare.Read)) return Manifest(file);
 }

 internal sealed class Tree {
  internal readonly SortedDictionary<string, string> Entries = new SortedDictionary<string, string>(StringComparer.Ordinal);
  internal long Bytes;
  internal long Count;
 }

 internal static Tree Scan(string root, bool hash, string copyTo = null) {
  var result = new Tree();
  var pending = new Stack<string>();
  pending.Push("");
  while (pending.Count > 0) {
   string relative = pending.Pop();
   string source = Path.Combine(root, relative);
   Plain(source, true);
   result.Count++;
   if (copyTo != null) Directory.CreateDirectory(Path.Combine(copyTo, relative));
   if (hash) result.Entries.Add(relative + "\\", "");
   foreach (string item in Directory.EnumerateFileSystemEntries(source)) {
    string name = Path.Combine(relative, Path.GetFileName(item));
    if ((File.GetAttributes(item) & FileAttributes.Directory) != 0) {
     Plain(item, true);
     pending.Push(name);
     continue;
    }
    Plain(item, false);
    result.Count++;
    if (!hash) {
     result.Bytes = checked(result.Bytes + new FileInfo(item).Length);
     continue;
    }
    using (var input = File.Open(item, FileMode.Open, FileAccess.Read, FileShare.Read)) {
     result.Bytes = checked(result.Bytes + input.Length);
     if (copyTo != null) {
      using (var output = File.Open(Path.Combine(copyTo, name), FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
       input.CopyTo(output);
       output.Flush(true);
      }
      input.Position = 0;
     }
     result.Entries.Add(name, Setup.Hash(input));
    }
   }
  }
  return result;
 }

 internal sealed class Payload : IDisposable {
  readonly ZipArchive archive;
  readonly Dictionary<string, ZipArchiveEntry> files = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
  readonly List<string> directories = new List<string>();
  internal readonly long Bytes;
  internal readonly long Count;
  internal readonly string Version;

  internal Payload(Stream stream, string root) {
   archive = new ZipArchive(stream, ZipArchiveMode.Read, true);
   try {
    var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach (var entry in archive.Entries) {
     var name = entry.FullName.Replace('/', '\\');
     bool directory = name.EndsWith(@"\", StringComparison.Ordinal);
     if (name == @"Runtime\") continue;
     var target = Setup.Target(root, directory ? name.Substring(0, name.Length - 1) : name);
     var relative = target.Substring(Path.Combine(root, "Runtime").Length + 1);
     if (relative.Split('\\').Any(part => Regex.IsMatch(part, @"\A(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)))
      throw new InvalidDataException();
     if (!paths.Add(relative)) throw new InvalidDataException();
     if (directory) { directories.Add(relative); continue; }
     files.Add(relative, entry);
     Bytes = checked(Bytes + entry.Length);
    }
    var containers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "" };
    foreach (var entry in paths) {
     for (string parent = Path.GetDirectoryName(entry); !string.IsNullOrEmpty(parent); parent = Path.GetDirectoryName(parent)) {
      if (files.ContainsKey(parent)) throw new InvalidDataException();
      containers.Add(parent);
     }
    }
    containers.UnionWith(directories);
    Count = files.Count + (long)containers.Count;
    if (!files.ContainsKey(Exe) || !files.ContainsKey(Package) || files[Exe].Length == 0 || files[Package].Length > MaxManifest)
     throw new InvalidDataException();
    using (var manifest = files[Package].Open()) Version = Manifest(manifest);
   } catch {
    archive.Dispose();
    throw;
   }
  }

  internal void Extract(string stage) {
   foreach (var directory in directories) Directory.CreateDirectory(Path.Combine(stage, directory));
   foreach (var file in files) {
    string target = Path.Combine(stage, file.Key);
    Directory.CreateDirectory(Path.GetDirectoryName(target));
    using (var input = file.Value.Open())
    using (var output = File.Open(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
     input.CopyTo(output);
     if (output.Length != file.Value.Length) throw new InvalidDataException();
     output.Flush(true);
    }
    using (var source = file.Value.Open())
    using (var written = File.OpenRead(target))
     if (Setup.Hash(source) != Setup.Hash(written)) throw new InvalidDataException();
   }
   if (RuntimeVersion(stage, Exe) != Version) throw new InvalidDataException();
  }

  internal void VerifyOnlineRunner() {
   ZipArchiveEntry runner;
   if (!files.TryGetValue("LoginUpdate.exe", out runner) || runner.Length < 1 || runner.Length > 2 * 1024 * 1024) throw new InvalidDataException();
   using (var reader = new StreamReader(files[Package].Open(), new UTF8Encoding(false, true)))
   using (var executable = runner.Open()) {
    var contents = new char[MaxManifest + 1];
    int count = reader.ReadBlock(contents, 0, contents.Length);
    if (count > MaxManifest) throw new InvalidDataException();
    var json = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(new string(contents, 0, count));
    object pin;
    if (!json.TryGetValue("loginUpdateSha256", out pin) || !string.Equals(pin as string, Setup.Hash(executable).ToLowerInvariant(), StringComparison.Ordinal))
     throw new InvalidDataException();
   }
  }

  public void Dispose() { archive.Dispose(); }
 }

 const uint MoveReplace = 1, MoveWriteThrough = 8;
 [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
 static extern bool GetDiskFreeSpace(string root, out uint sectorsPerCluster, out uint bytesPerSector, out uint free, out uint total);

 internal static long AllocationUnit(string disk) {
  uint sectors, bytes, free, total;
  if (!GetDiskFreeSpace(disk, out sectors, out bytes, out free, out total))
   throw new LoginUpdateException("無法核對磁碟空間。請確認安裝磁碟可用後再試。");
  return checked((long)sectors * bytes);
 }

 [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
 static extern bool CreateDirectory(string path, IntPtr security);
 internal static void CreateDirectoryNew(string path) {
  if (!CreateDirectory(path, IntPtr.Zero))
   throw new IOException("CreateDirectory", new Win32Exception(Marshal.GetLastWin32Error()));
 }

 [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
 static extern bool MoveFileEx(string from, string to, uint flags);
 internal static void Move(string from, string to, bool replace = false) {
  // Antivirus and indexing can briefly hold freshly extracted files open.
  for (int attempt = 0; ; attempt++) {
   if (MoveFileEx(from, to, MoveWriteThrough | (replace ? MoveReplace : 0))) return;
   int code = Marshal.GetLastWin32Error();
   if (attempt == 20 || !(code == 5 || code == 32 || code == 33))
    throw new IOException("MoveFileEx", new Win32Exception(code));
   Thread.Sleep(500);
  }
 }

 // Windows keeps the image busy for a few seconds after the helper has exited.
 internal static bool StillInUse(string directory, string executable = Exe) {
  for (int attempt = 0; attempt < 20; attempt++) {
   if (!InUse(directory, executable)) return false;
   Thread.Sleep(500);
  }
  return InUse(directory, executable);
 }

 internal static bool InUse(string directory, string executable = Exe) {
  foreach (var name in new[] { executable, "cloudflared.exe" }) {
   string file = Path.Combine(directory, name);
   if (name != executable && !Exists(file)) continue;
   Plain(file, false);
   // Windows refuses write access to an executable mapped as a running image.
   // FileMode.Open does not truncate; this check never modifies the executable.
   try { using (File.Open(file, FileMode.Open, FileAccess.Write, FileShare.None)) {} }
   catch (IOException error) {
    var code = error.HResult & 0xffff;
    if (code == 32 || code == 33 || code == 1224) return true;
    throw;
   }
  }
  return false;
 }
}
