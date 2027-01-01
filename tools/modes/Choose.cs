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
using System.Threading.Tasks;

internal static class Setup {
 internal enum Mode { None, Login, Service }
 internal static Mode Choice(bool login,bool system) {
  if(login==system)return Mode.None;
  return login?Mode.Login:Mode.Service;
 }
 internal static string Hash(Stream stream){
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
 // Windows creates the system disk with TrustedInstaller as its owner.
 const string Installer="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
 static bool Trusted(string id){return id=="S-1-5-18"||id=="S-1-5-32-544"||id==Installer;}
 internal static void CheckVolume(string disk){
  var drive=new DriveInfo(disk);
  if(drive.DriveType!=DriveType.Fixed||drive.DriveFormat!="NTFS"||drive.AvailableFreeSpace<1073741824L)throw new IOException();
  var acl=Directory.GetAccessControl(disk);
  if(!Trusted(acl.GetOwner(typeof(SecurityIdentifier)).Value))throw new IOException();
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))
   if(rule.AccessControlType==AccessControlType.Allow&&(rule.PropagationFlags&PropagationFlags.InheritOnly)==0&&
    !Trusted(rule.IdentityReference.Value)&&(((int)rule.FileSystemRights&0x100c0040)!=0))throw new IOException();
 }
 internal static DirectorySecurity PrivateSecurity(string sid){
  var security=new DirectorySecurity();
  security.SetSecurityDescriptorSddlForm("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)");
  return security;
 }
 static void PrivateRoot(string root,string sid){
  CheckVolume(Path.GetPathRoot(root));
  var security=PrivateSecurity(sid);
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
 internal static string[] Homes(){
  string sid;
  using(var identity=WindowsIdentity.GetCurrent())sid=identity.User.Value;
  string id;
  using(var bytes=new MemoryStream(Encoding.UTF8.GetBytes(sid)))id=Hash(bytes).Substring(0,16);
  var systemDisk=Path.GetPathRoot(Environment.SystemDirectory);
  var disks=Directory.Exists(@"D:\")?new[]{@"D:\",systemDisk}:new[]{systemDisk};
  return disks.Distinct(StringComparer.OrdinalIgnoreCase).Select(disk=>Path.Combine(disk,"LINEPhotoInbox-User-"+id)).ToArray();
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
   var root=Homes()[0];
   PrivateRoot(root,me.User.Value);
   Expand(s,root);
   foreach(var name in new[]{"Data","Profile","Photos"})Directory.CreateDirectory(Path.Combine(root,name));
   var exe=Path.Combine(root,@"Runtime\Inbox.exe");
   var launcher=Path.Combine(root,"LoginLauncher.exe");
   var helper=Path.Combine(root,@"Runtime\LoginUpdate.exe");
   if(File.Exists(helper))File.Copy(helper,launcher,false);
   if(auto)File.WriteAllText(Path.Combine(root,@"Data\startup-request"),"1");
   var link=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"LINE 拍照收件小幫手（登入版）.lnk");
   if(!File.Exists(link)){
    dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
    dynamic shortcut=shell.CreateShortcut(link);
    shortcut.TargetPath=File.Exists(launcher)?launcher:exe;
    shortcut.WorkingDirectory=Path.GetDirectoryName((string)shortcut.TargetPath);shortcut.Save();
   }
   Process.Start(new ProcessStartInfo(exe){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(exe)});
  }
 }
}

internal sealed class Choose : Form {
 internal RadioButton login=new RadioButton(),service=new RadioButton();
 internal Button next=new Button();
 internal CheckBox auto=new CheckBox();
 readonly Label loginDetails;
 LoginUpdate updater;
 bool installed;
 string setupError;
 readonly Color ink=Color.FromArgb(25,61,66),teal=Color.FromArgb(18,106,100);
 T Put<T>(Control parent,T c,string text,int x,int y,int w,int h,float size,bool bold) where T:Control {
  c.Text=text;c.SetBounds(x,y,w,h);c.ForeColor=ink;
  c.Font=new Font("Microsoft JhengHei UI",size,bold?FontStyle.Bold:FontStyle.Regular);
  parent.Controls.Add(c);return c;
 }
 internal Choose(LoginUpdate initialUpdater,bool detect=false){
  updater=initialUpdater;
  Text="LINE 拍照收件小幫手 v"+ModePins.Version+" 正式版";StartPosition=FormStartPosition.CenterScreen;
  FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;AutoScaleMode=AutoScaleMode.None;
  ClientSize=new Size(690,520);BackColor=Color.FromArgb(248,246,237);
  Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  Put(this,new Label(),"LINE  拍照收件小幫手     /     選擇收件方式",30,22,610,26,11,true).ForeColor=teal;
  Put(this,new Label(),"你希望電腦什麼時候開始收照片？",28,56,640,50,21,true);
  Put(this,login,"  登入後收件     適合個人電腦",32,115,620,34,14,true);
  loginDetails=Put(this,new Label(),"使用自己的 Windows 帳號，不需管理員。關視窗仍收件，登出就停。",59,154,601,28,11,false);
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
  if(updater!=null||detect)Shown+=async delegate{
   Enabled=false;UseWaitCursor=true;
   try{
    if(detect)this.updater=LoginUpdate.Detect();
    installed=updater.Installed;
    if(installed){
     var recovered=await Task.Run(()=>updater.Recover());
     if(recovered!=null)ShowResult(recovered);
     RefreshVersion();
    }
   }catch(Exception error){
    installed=true;
    setupError=Explain(error);
    loginDetails.Text="無法確認登入版的更新狀態。";
    MessageBox.Show(this,setupError,Text,MessageBoxButtons.OK,MessageBoxIcon.Warning);
   }finally{Enabled=true;UseWaitCursor=false;UpdateChoice(null,null);}
  };
  next.Click+=async delegate{
   var choice=Setup.Choice(login.Checked,service.Checked);
   if(choice==Setup.Mode.None)return;
   if(choice==Setup.Mode.Login&&installed){
    if(setupError!=null){MessageBox.Show(this,setupError,Text);return;}
    if(MessageBox.Show(this,"更新期間會暫停收件。照片與設定不動，舊版會保留。\n請先從右下角通知區結束小幫手。\n\n確定要更新登入版？",Text,
     MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
    Enabled=false;UseWaitCursor=true;
    loginDetails.Text="更新中，可能需要幾分鐘。請勿關機，完成後會自動開啟後台。";
    try{
     var result=await Task.Run(()=>updater.Install(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Login.zip"),ModePins.LoginHash,ModePins.Version));
     ShowResult(result);
     RefreshVersion();
    }catch(Exception error){
     MessageBox.Show(this,Explain(error),Text,MessageBoxButtons.OK,MessageBoxIcon.Warning);
     try{RefreshVersion();}catch(Exception){loginDetails.Text="請重新開啟 Choose.exe 檢查更新狀態。";}
    }
    finally{Enabled=true;UseWaitCursor=false;UpdateChoice(null,null);}
    return;
   }
   var label=login.Checked?"登入版將建立個人專用資料夾（優先 D 槽），新增開始功能表捷徑。":"將開啟管理員安裝精靈。請使用沒有其他收件網址的專用帳號。";
   if(MessageBox.Show(this,label+"\n已閱讀隨包使用前須知並繼續？",Text,MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
   Enabled=false;UseWaitCursor=true;
   try{Setup.Run(choice,auto.Checked);Close();}
   catch(Exception){MessageBox.Show(this,"未完成。請確認檔案完整、資料夾未被占用、磁碟與權限符合要求。登入版請勿以管理員執行。\n保留現場資料，不會改用另一模式。",Text);Enabled=true;UseWaitCursor=false;}
  };
 }
 static string Explain(Exception error){
  return error is LoginUpdateException?error.Message:
   "無法讀取或處理登入版資料夾。請使用原安裝帳號，結束通知區的小幫手，並檢查磁碟空間與權限。仍無法更新時，請保留資料夾並聯絡管理員。";
 }
 void RefreshVersion(){
  var version=updater.CurrentVersion();
  loginDetails.Text=LoginUpdateFiles.Compare(ModePins.Version,version)>0?
   "目前 "+version+" → 可更新到 "+ModePins.Version:
   "目前 "+version+"　｜　此更新包版本 "+ModePins.Version+"，請使用更新的版本。";
 }
 void ShowResult(LoginUpdate.Result result){
  if(result.Success){using(var completion=new UpdateCompletion(result))completion.ShowDialog(this);return;}
  MessageBox.Show(this,"更新失敗，已換回 "+result.Version+"。\n"+result.Reason+
   (result.Backup==null?"\n尚未建立設定備份。":"\n設定備份位置（若在備份時中斷，副本可能不完整）\n"+result.Backup),
   Text,MessageBoxButtons.OK,MessageBoxIcon.Warning);
 }
 void UpdateChoice(object sender,EventArgs e){
  next.Enabled=login.Checked!=service.Checked;auto.Enabled=login.Checked&&!installed;auto.Visible=!installed;
  next.Text=login.Checked?(installed?"更新登入版":"安裝登入版"):service.Checked?"開啟安裝精靈":"請先選擇";
 }
 [STAThread] public static void Main(){Application.EnableVisualStyles();Application.Run(new Choose(null,true));}
}

internal sealed class UpdateCompletion : Form {
 internal UpdateCompletion(LoginUpdate.Result result){
  Text="登入版更新完成";StartPosition=FormStartPosition.CenterParent;
  FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;MinimizeBox=false;ShowInTaskbar=false;
  ClientSize=new Size(690,355);BackColor=Color.FromArgb(248,246,237);
  Font=new Font("Microsoft JhengHei UI",11);
  var content=new TableLayoutPanel{Dock=DockStyle.Fill,Padding=new Padding(22),ColumnCount=1,RowCount=5};
  content.RowStyles.Add(new RowStyle(SizeType.Absolute,58));
  content.RowStyles.Add(new RowStyle(SizeType.Absolute,30));
  content.RowStyles.Add(new RowStyle(SizeType.Percent,50));
  content.RowStyles.Add(new RowStyle(SizeType.Percent,50));
  content.RowStyles.Add(new RowStyle(SizeType.Absolute,42));
  content.Controls.Add(new Label{Text="更新完成，後台已開啟\n目前版本 "+result.Version,AutoSize=true,Font=new Font(Font,FontStyle.Bold)},0,0);
  content.Controls.Add(new Label{Text="照片與設定保留，可回後台繼續使用。",AutoSize=true},0,1);
  content.Controls.Add(Folder("保留的舊版（"+result.OldBytes.ToString("N0")+" 位元組）",result.OldFolder),0,2);
  content.Controls.Add(Folder("設定備份",result.Backup),0,3);
  var close=new Button{Text="關閉",AutoSize=true,Anchor=AnchorStyles.Right,DialogResult=DialogResult.OK};
  content.Controls.Add(close,0,4);AcceptButton=close;CancelButton=close;Controls.Add(content);ActiveControl=close;
 }
 static GroupBox Folder(string label,string path){
  var box=new GroupBox{Text=label,Dock=DockStyle.Fill,Padding=new Padding(8,5,8,8)};
  box.Controls.Add(new TextBox{Text=path,ReadOnly=true,Multiline=true,Dock=DockStyle.Fill});
  return box;
 }
}
