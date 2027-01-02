using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

// Test helper only. Runs a command under the same account with a filtered token,
// so cases for the per-user edition also work on an elevated build machine.
internal static class StandardUser {
 const uint TokenAccess = 0x0001 | 0x0002 | 0x0008 | 0x0080;
 const uint FilterPrivileges = 1, StandardToken = 4;
 const int TokenOwner = 4, TokenDefaultDacl = 6, TokenIntegrityLevel = 25;

 [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
 struct Startup {
  public int size; public string reserved, desktop, title;
  public int x, y, width, height, columns, rows, fill, flags;
  public short show, extra; public IntPtr extraData, input, output, error;
 }
 [StructLayout(LayoutKind.Sequential)]
 struct Child { public IntPtr process, thread; public int processId, threadId; }
 [StructLayout(LayoutKind.Sequential)]
 struct Label { public IntPtr sid; public uint attributes; }

 [DllImport("advapi32.dll", SetLastError = true)]
 static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
 [DllImport("advapi32.dll", SetLastError = true)]
 static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disable, IntPtr sids, uint delete, IntPtr privileges, uint restrict, IntPtr restricting, out IntPtr result);
 [DllImport("advapi32.dll", SetLastError = true)]
 static extern bool SetTokenInformation(IntPtr token, int kind, IntPtr value, int length);
 [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
 static extern bool CreateProcessAsUser(IntPtr token, string application, StringBuilder command, IntPtr process, IntPtr thread, bool inherit, uint flags, IntPtr environment, string directory, ref Startup startup, out Child child);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
 [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint time);
 [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out int code);

 static void Check(bool passed) { if (!passed) throw new Win32Exception(Marshal.GetLastWin32Error()); }

 static IntPtr Native(byte[] bytes) {
  var memory = Marshal.AllocHGlobal(bytes.Length);
  Marshal.Copy(bytes, 0, memory, bytes.Length);
  return memory;
 }

 static IntPtr Native(SecurityIdentifier sid) {
  var bytes = new byte[sid.BinaryLength];
  sid.GetBinaryForm(bytes, 0);
  return Native(bytes);
 }

 static void SetPointer(IntPtr token, int kind, IntPtr value) {
  var memory = Marshal.AllocHGlobal(IntPtr.Size);
  Marshal.WriteIntPtr(memory, value);
  Check(SetTokenInformation(token, kind, memory, IntPtr.Size));
 }

 static string Quote(string value) {
  var text = new StringBuilder("\"");
  int slashes = 0;
  foreach (char letter in value) {
   if (letter == '\\') { slashes++; continue; }
   text.Append('\\', letter == '"' ? slashes * 2 + 1 : slashes).Append(letter);
   slashes = 0;
  }
  return text.Append('\\', slashes * 2).Append('"').ToString();
 }

 static int Main(string[] args) {
  SecurityIdentifier user;
  using (var identity = WindowsIdentity.GetCurrent()) {
   user = identity.User;
   if (args.Length == 0) Console.Write(user.Value);
   if (args.Length == 0) return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ? 3 : 0;
  }
  IntPtr full, token;
  Check(OpenProcessToken(Process.GetCurrentProcess().Handle, TokenAccess, out full));
  Check(CreateRestrictedToken(full, FilterPrivileges | StandardToken, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out token));
  // An elevated token defaults to Administrators as owner; a normal sign-in uses the account itself.
  SetPointer(token, TokenOwner, Native(user));
  var access = new DiscretionaryAcl(false, false, 2);
  foreach (var sid in new[] { user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
   access.AddAccess(AccessControlType.Allow, sid, 0x10000000, InheritanceFlags.None, PropagationFlags.None);
  var rules = new byte[access.BinaryLength];
  access.GetBinaryForm(rules, 0);
  SetPointer(token, TokenDefaultDacl, Native(rules));
  var label = new Label { sid = Native(new SecurityIdentifier("S-1-16-8192")), attributes = 0x20 };
  int size = Marshal.SizeOf(typeof(Label));
  var memory = Marshal.AllocHGlobal(size);
  Marshal.StructureToPtr(label, memory, false);
  Check(SetTokenInformation(token, TokenIntegrityLevel, memory, size));

  var startup = new Startup { size = Marshal.SizeOf(typeof(Startup)), flags = 0x100,
   input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12) };
  Child child;
  Check(CreateProcessAsUser(token, args[0], new StringBuilder(string.Join(" ", args.Select(Quote))), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, null, ref startup, out child));
  Check(WaitForSingleObject(child.process, 0xffffffff) == 0);
  int code;
  Check(GetExitCodeProcess(child.process, out code));
  return code;
 }
}
