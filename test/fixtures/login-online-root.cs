using System;
using System.IO;
using System.IO.Compression;
using System.Security.Principal;

internal static class OnlineFixture {
 static int Main(string[] args) {
  if (args.Length == 3 && args[0] == "root") {
   string root = args[1];
   Directory.CreateDirectory(root, Setup.PrivateSecurity(WindowsIdentity.GetCurrent().User.Value));
   foreach (var name in new[] { "Data", "Photos", "Profile" }) {
    string folder = Path.Combine(root, name);
    Directory.CreateDirectory(folder);
    File.WriteAllText(Path.Combine(folder, "fixture"), name);
   }
   Directory.CreateDirectory(Path.Combine(root, @"Runtime\resources\app"));
   File.WriteAllText(Path.Combine(root, "online-fixture"), "LPI60");
   File.Copy(args[2], Path.Combine(root, @"Runtime\Inbox.exe"));
   return 0;
  }
  if (args.Length == 4 && args[0] == "zip") {
   string file = args[1];
   string helperPin;
   using (var helper = File.OpenRead(args[3])) helperPin = Setup.Hash(helper).ToLowerInvariant();
   using (var zip = new ZipArchive(File.Create(file), ZipArchiveMode.Create)) {
    var contents = new [] { "{\"photoInboxLogin\":true,\"version\":\"1.10.0\",\"loginUpdateSha256\":\"" + helperPin + "\"}", Path.GetFileName(file).Contains("wrong") ? "wrong" : "good" };
    var names = new [] { "Runtime/resources/app/package.json", "Runtime/fixture-mode" };
    for (int i = 0; i < names.Length; i++) {
     using (var entry = zip.CreateEntry(names[i]).Open())
     using (var writer = new StreamWriter(entry)) writer.Write(contents[i]);
    }
    using (var entry = zip.CreateEntry("Runtime/Inbox.exe").Open())
    using (var source = File.OpenRead(args[2])) source.CopyTo(entry);
    using (var entry = zip.CreateEntry("Runtime/LoginUpdate.exe").Open())
    using (var source = File.OpenRead(args[3])) source.CopyTo(entry);
    Console.WriteLine(new FileInfo(args[2]).Length + new FileInfo(args[3]).Length + contents[0].Length + contents[1].Length);
   }
   return 0;
  }
  return 1;
 }
}
