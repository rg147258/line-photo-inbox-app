using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;

internal static class FakeInbox {
 static void Main(string[] args) {
  if (args.Length == 0) { Thread.Sleep(1800); return; }
  if (args[0] == "hold") { Thread.Sleep(120000); return; }
  if (!args[0].StartsWith("--login-update=", StringComparison.Ordinal)) return;
  string mode = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "fixture-mode"));
  if (mode == "timeout") { Thread.Sleep(4000); return; }
  try {
   using (var pipe = new NamedPipeClientStream(".", "LINEPhotoInbox.Update." + args[0].Substring("--login-update=".Length), PipeDirection.InOut)) {
    pipe.Connect(3500);
    var message = Encoding.ASCII.GetBytes(mode == "wrong" ? "9.9.9\n" : "1.10.0\n");
    pipe.Write(message, 0, message.Length);
    pipe.ReadByte();
   }
   string progress = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "login-update.state");
   if (File.ReadAllText(progress).Split('\n')[4] == "Completed") Thread.Sleep(1800);
  } catch (IOException) {}
  catch (TimeoutException) {}
 }
}
