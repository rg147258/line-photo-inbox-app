import {REPORT_FIXTURE_URL,REPORT_URL_LIMIT} from './report-issue.mjs';
import path from 'node:path';

// Ask the existing desktop Explorer to launch the default handler. Never fall
// back to ShellExecute in the elevated Electron process. No installer changes.
export function browserScript(url){
 return `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ReportDesktop {
 [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
 [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
 [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int cls, out int value, int size, out int needed);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 public static bool IsSafe() {
  var shell=GetShellWindow(); if(shell==IntPtr.Zero)return false;
  uint pid; GetWindowThreadProcessId(shell,out pid);
  var p=OpenProcess(0x1000,false,pid); if(p==IntPtr.Zero)return false;
  IntPtr token=IntPtr.Zero;
  try { if(!OpenProcessToken(p,8,out token))return false;
   int elevated,needed; return GetTokenInformation(token,20,out elevated,4,out needed)&&elevated==0;
  } finally { if(token!=IntPtr.Zero)CloseHandle(token); CloseHandle(p); }
 }
}
'@
if(-not [ReportDesktop]::IsSafe()){throw 'Desktop is unavailable or elevated'}
$shell=New-Object -ComObject Shell.Application
$handle=0
$desktop=$shell.Windows().FindWindowSW(0,0,8,[ref]$handle,1)
if($null -eq $desktop){throw 'Desktop automation unavailable'}
$url=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(url).toString('base64')}'))
$desktop.Document.Application.ShellExecute($url,'','','open',1)
`;
}
// A test double can inspect the command. This version has no browser process launcher.
export async function openReportBrowser(url,{run,platform=process.platform,systemRoot=process.env.SystemRoot}={}){
 if(typeof run!=='function')throw Error('問題回報未啟用');
 if(typeof url!=='string'||url.length>REPORT_URL_LIMIT||!url.startsWith(REPORT_FIXTURE_URL+'?'))throw Error('不允許的回報網址');
 const u=new URL(url),q=u.searchParams;
 const fields=['template','version','windows','errors'],keys=[...q.keys()];
 if(url!==REPORT_FIXTURE_URL+'?'+q.toString()||u.username||u.password||u.hash||
    keys.length!==fields.length||fields.some((name,i)=>keys[i]!==name)||q.get('template')!=='feedback.yml'||
    q.get('version').length>64||!/^(?:未載|\d+\.\d+\.\d+(?:[-.][a-zA-Z0-9]+)*)(?![\s\S])/.test(q.get('version'))||
    q.get('windows').length>32||!/^(?:未載|\d+\.\d+\.\d+(?:\.\d+)?)(?![\s\S])/.test(q.get('windows'))||
    !/^(?:無|[A-Z][A-Z0-9_]{1,63} ×[1-9]\d*(?:\n[A-Z][A-Z0-9_]{1,63} ×[1-9]\d*){0,4})(?![\s\S])/.test(q.get('errors')))throw Error('不允許的回報網址');
 if(platform!=='win32'||!systemRoot||!path.win32.isAbsolute(systemRoot))throw Error('無法確認一般使用者瀏覽器環境');
 await run(path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(browserScript(url),'utf16le').toString('base64')],{windowsHide:true,timeout:15000,maxBuffer:65536});
}
