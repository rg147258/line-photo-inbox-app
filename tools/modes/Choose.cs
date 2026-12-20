using System;
using System.IO;
using System.IO.Compression;
using System.Drawing;
using System.Text;
using System.Linq;
using System.Windows.Forms;
using System.Diagnostics;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.Collections.Generic;

internal static class Setup {
 internal enum Mode { None, Login, Service }
 internal static Mode Choice(bool login,bool system) {
  if(login==system)return Mode.None;
  return login?Mode.Login:Mode.Service;
 }
 static string Hash(Stream stream){
  using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","");
 }
 internal static FileStream Verified(string file,string pin){
  var current=new FileInfo(file);
  if((current.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException();
  for(var dir=current.Directory;dir!=null;dir=dir.Parent)
   if((dir.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException();
  var s=File.Open(file,FileMode.Open,FileAccess.Read,FileShare.Read);
  try{if(Hash(s)!=pin)throw new InvalidDataException();s.Position=0;return s;}
  catch{s.Dispose();throw;}
 }
 [StructLayout(LayoutKind.Sequential)]
 struct Attr { public int size; public IntPtr descriptor; public int inherit; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
 static extern bool CreateDirectoryW(string path,ref Attr attr);
 static bool Trusted(string id){return id=="S-1-5-18"||id=="S-1-5-32-544";}
 static void CheckVolume(string disk){
  var drive=new DriveInfo(disk);
  if(drive.DriveType!=DriveType.Fixed||drive.DriveFormat!="NTFS"||drive.AvailableFreeSpace<1073741824L)throw new IOException();
  var acl=Directory.GetAccessControl(disk);
  if(!Trusted(acl.GetOwner(typeof(SecurityIdentifier)).Value))throw new IOException();
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))
   if(rule.AccessControlType==AccessControlType.Allow&&(rule.PropagationFlags&PropagationFlags.InheritOnly)==0&&
    !Trusted(rule.IdentityReference.Value)&&(((int)rule.FileSystemRights&0x100c0040)!=0))throw new IOException();
 }
 static void PrivateRoot(string root,string sid){
  CheckVolume(Path.GetPathRoot(root));
  var security=new DirectorySecurity();
  security.SetSecurityDescriptorSddlForm("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)");
  var pin=GCHandle.Alloc(security.GetSecurityDescriptorBinaryForm(),GCHandleType.Pinned);
  try{
   var a=new Attr { size=Marshal.SizeOf(typeof(Attr)),descriptor=pin.AddrOfPinnedObject() };
   if(!CreateDirectoryW(root,ref a))throw new IOException();
  }finally{pin.Free();}
  var read=Directory.GetAccessControl(root);
  if(!read.AreAccessRulesProtected||read.GetOwner(typeof(SecurityIdentifier)).Value!=sid||
   (File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)throw new IOException();
 }
 internal static string Target(string root,string name){
  var parts=name.Replace('\\','/').Split('/');
  if(parts[0]!="Runtime"||parts.Length<2||parts.Any(s=>s.Length==0||s.EndsWith(".")||s.EndsWith(" ")||s.IndexOfAny(Path.GetInvalidFileNameChars())>=0))
   throw new InvalidDataException();
  var result=Path.GetFullPath(Path.Combine(root,name));
  if(!result.StartsWith(root+@"\",StringComparison.OrdinalIgnoreCase))throw new InvalidDataException();
  return result;
 }
 internal static void Expand(Stream stream,string root){
  using(var zip=new ZipArchive(stream,ZipArchiveMode.Read,true)){
   var paths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
   foreach(var item in zip.Entries)if(item.Name.Length!=0&&!paths.Add(Target(root,item.FullName)))throw new InvalidDataException();
   if(!paths.Contains(Path.Combine(root,@"Runtime\Inbox.exe"))||!paths.Contains(Path.Combine(root,@"Runtime\resources\app\package.json")))throw new InvalidDataException();
   foreach(var item in zip.Entries){
    if(item.Name.Length==0)continue;
    var file=Target(root,item.FullName);
    Directory.CreateDirectory(Path.GetDirectoryName(file));
    using(var src=item.Open())using(var dst=File.Open(file,FileMode.CreateNew,FileAccess.Write,FileShare.None))src.CopyTo(dst);
   }
  }
 }
 static string Home(){
  var sid=WindowsIdentity.GetCurrent().User.Value;
  var id=Hash(new MemoryStream(Encoding.UTF8.GetBytes(sid))).Substring(0,16);
  return Path.Combine(Directory.Exists(@"D:\")?@"D:\":Path.GetPathRoot(Environment.SystemDirectory),"LINEPhotoInbox-User-"+id);
 }
 internal static void Run(Mode selected,bool auto){
  if(selected==Mode.None)return;
  bool login=selected==Mode.Login;
  var file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,login?"Login.zip":ModePins.SystemFile);
  using(var s=Verified(file,login?ModePins.LoginHash:ModePins.SystemHash)){
   if(!login){
    Process.Start(new ProcessStartInfo(file){Verb="runas",UseShellExecute=true});
    return;
   }
   var me=WindowsIdentity.GetCurrent();
   if(new WindowsPrincipal(me).IsInRole(WindowsBuiltInRole.Administrator))throw new UnauthorizedAccessException();
   var root=Home();
   PrivateRoot(root,me.User.Value);
   Expand(s,root);
   foreach(var name in new[]{"Data","Profile","Photos"})Directory.CreateDirectory(Path.Combine(root,name));
   var exe=Path.Combine(root,@"Runtime\Inbox.exe");
   if(auto)File.WriteAllText(Path.Combine(root,@"Data\startup-request"),"1");
   var link=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"LINE 拍照收件小幫手（登入版）.lnk");
   if(!File.Exists(link)){
    dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
    dynamic shortcut=shell.CreateShortcut(link);
    shortcut.TargetPath=exe;shortcut.WorkingDirectory=Path.GetDirectoryName(exe);shortcut.Save();
   }
   Process.Start(new ProcessStartInfo(exe){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(exe)});
  }
 }
}

internal sealed class Choose : Form {
 internal RadioButton login=new RadioButton(),service=new RadioButton();
 internal Button next=new Button();
 internal CheckBox auto=new CheckBox();
 readonly Color ink=Color.FromArgb(25,61,66),teal=Color.FromArgb(18,106,100);
 T Put<T>(Control parent,T c,string text,int x,int y,int w,int h,float size,bool bold) where T:Control {
  c.Text=text;c.SetBounds(x,y,w,h);c.ForeColor=ink;
  c.Font=new Font("Microsoft JhengHei UI",size,bold?FontStyle.Bold:FontStyle.Regular);
  parent.Controls.Add(c);return c;
 }
 internal Choose(){
  Text="LINE 拍照收件小幫手   ·   本機測試版";StartPosition=FormStartPosition.CenterScreen;
  FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;AutoScaleMode=AutoScaleMode.None;
  ClientSize=new Size(690,520);BackColor=Color.FromArgb(248,246,237);
  Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  Put(this,new Label(),"LINE  拍照收件小幫手     /     選擇收件方式",30,22,610,26,11,true).ForeColor=teal;
  Put(this,new Label(),"你希望電腦什麼時候開始收照片？",28,56,640,50,21,true);
  Put(this,login,"  登入後收件     適合個人電腦",32,115,620,34,14,true);
  Put(this,new Label(),"使用自己的 Windows 帳號，不需管理員。關視窗仍收件，登出就停。",59,154,601,28,11,false);
  Put(this,auto,"登入 Windows 後自動收件",59,184,550,29,11,false);
  Put(this,service,"  開機就收件     適合長時間開機的專用電腦",32,240,620,34,14,true);
  Put(this,new Label(),"需要管理員安裝，尚未登入也能收件。權限不符會停止安裝。",59,280,600,30,11,false);
  Put(this,new Label(),"兩種都能收群組照片、加浮水印和管理收件。請勿共用同一 LINE 帳號。\n電腦睡眠、關機或斷網時，照片可能漏收。",30,335,635,61,11,false);
  Put(this,new Label(),"免費使用，贊助隨意。",30,452,260,28,11,false).ForeColor=teal;
  var cancel=Put(this,new Button(),"取消",373,437,105,49,11,false);
  cancel.DialogResult=DialogResult.Cancel;CancelButton=cancel;
  Put(this,next,"請先選擇",487,437,171,49,12,true);next.FlatStyle=FlatStyle.Flat;next.BackColor=teal;next.ForeColor=Color.White;
  login.CheckedChanged+=UpdateChoice;service.CheckedChanged+=UpdateChoice;
  auto.Checked=true;UpdateChoice(null,null);ActiveControl=cancel;
  next.Click+=delegate{
   var choice=Setup.Choice(login.Checked,service.Checked);
   if(choice==Setup.Mode.None)return;
   var label=login.Checked?"登入版將建立個人專用資料夾（優先 D 槽），新增開始功能表捷徑。":"將開啟管理員安裝精靈。請使用沒有其他收件網址的專用帳號。";
   if(MessageBox.Show(this,label+"\n已閱讀隨包使用前須知並繼續？",Text,MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
   Enabled=false;UseWaitCursor=true;
   try{Setup.Run(choice,auto.Checked);Close();}
   catch(Exception){MessageBox.Show(this,"未完成。請確認檔案完整、資料夾未被占用、磁碟與權限符合要求。登入版請勿以管理員執行。\n保留現場資料，不會改用另一模式。",Text);Enabled=true;UseWaitCursor=false;}
  };
 }
 void UpdateChoice(object sender,EventArgs e){
  next.Enabled=login.Checked!=service.Checked;auto.Enabled=login.Checked;
  next.Text=login.Checked?"安裝登入版":service.Checked?"開啟安裝精靈":"請先選擇";
 }
 [STAThread] public static void Main(){Application.EnableVisualStyles();Application.Run(new Choose());}
}
