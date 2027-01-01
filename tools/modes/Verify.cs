using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;

internal static class ModeTests {
 static void Check(bool b){if(!b)throw new InvalidDataException("check failed");}
 static void Reject(Action a){try{a();}catch(IOException){return;}catch(InvalidDataException){return;}throw new Exception("unexpected success");}
 [STAThread] static void Main(string[] args){
  Application.EnableVisualStyles();
  var folder=Path.GetFullPath(args[0]);
  using(var form=new Choose(null)){
   Check(!form.next.Enabled&&!form.login.Checked&&!form.service.Checked);
   Check(Setup.Choice(true,true)==Setup.Mode.None);
   Check(Setup.Choice(false,false)==Setup.Mode.None);
   Setup.Run(Setup.Mode.None,true);
   form.login.Checked=true;
   Check(form.auto.Enabled&&form.next.Enabled&&Setup.Choice(form.login.Checked,form.service.Checked)==Setup.Mode.Login);
   form.StartPosition=FormStartPosition.Manual;
   form.Location=new Point(-5000,-5000);form.ShowInTaskbar=false;form.Show();form.Refresh();
   using(var picture=new Bitmap(form.Width,form.Height)){
    form.DrawToBitmap(picture,new Rectangle(Point.Empty,form.Size));
    picture.Save(Path.Combine(folder,"chooser.png"));
   }
   form.service.Checked=true;
   Check(!form.auto.Enabled&&form.next.Enabled&&Setup.Choice(form.login.Checked,form.service.Checked)==Setup.Mode.Service);
   Console.WriteLine("pass: cancel, explicit choice, both exclusive routes, auto-start scope");
  }
  foreach(var path in new[]{@"Runtime\..\x",@"Runtime\a:stream","Data/a","Runtime/./a","Runtime/ /x","/Runtime/b"})
   Reject(()=>Setup.Target(folder,path));
  string bad=Path.Combine(folder,"broken.txt");
  File.WriteAllText(bad,"fixture");
  Reject(()=>{using(Setup.Verified(bad,ModePins.SystemHash)){}});
  Reject(()=>{using(Setup.Verified(bad,ModePins.LoginHash)){}});
  Console.WriteLine("pass: traversal, alternate stream, invalid scope, digest mismatch");
  if(args.Length>1){
   var bundle=Path.GetFullPath(args[1]);
   using(Setup.Verified(Path.Combine(bundle,ModePins.SystemFile),ModePins.SystemHash)){}
   string root=Path.Combine(folder,"expanded");
   using(var zip=Setup.Verified(Path.Combine(bundle,"Login.zip"),ModePins.LoginHash))Setup.Expand(zip,root);
   Check(File.Exists(Path.Combine(root,@"Runtime\Inbox.exe")));
   Console.WriteLine("pass: pinned service, pinned login, login expansion in scratch");
  }
 }
}
