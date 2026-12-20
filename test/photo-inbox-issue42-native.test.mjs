import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'..');
const native=path.join(repo,'photo-inbox','installer','native.cs');
const fixture=path.join(here,'fixtures','photo-inbox-issue42-native.test.cs');
const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];
const run=(exe,args)=>new Promise((resolve,reject)=>{const child=spawn(exe,args,{windowsHide:true,timeout:30000,shell:false});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.once('error',reject);child.once('exit',code=>resolve({code,stdout,stderr}));});

test('Issue 42 C# 睡眠選擇與父目錄預檢', {skip:process.platform!=='win32'}, async()=>{
 const output=await mkdtemp(path.join(os.tmpdir(),'line-photo-inbox-issue42-'));
 const executable=path.join(output,'issue42-native-tests.exe');
 const compile=await run(csc,['/nologo','/platform:x64','/target:exe','/main:Issue42NativeTests',`/out:${executable}`,...refs.map(ref=>`/reference:${ref}`),native,fixture]);
 assert.equal(compile.code,0,compile.stdout+compile.stderr);
 const configs=[];
 for(const disableSleep of [true,false]){
  const file=path.join(output,'legacy-'+disableSleep+'.json');
  await writeFile(file,JSON.stringify({disableSleep}));
  configs.push(file);
 }
 const result=await run(executable,configs);
 assert.equal(result.code,0,result.stdout+result.stderr);
 assert.match(result.stdout,/PASS issue42/);
});

test('只有本次精靈授權可觸發電源寫入，父目錄檢查涵蓋第一頁及實際安裝',async()=>{
 const source=await readFile(native,'utf8');
 assert.doesNotMatch(source,/Flag\([^)]*"disableSleep"|SLEEP_MUST_BE_DISABLED|SLEEP_RECHECKING|SleepOff\(/);
 assert.match(source,/bool disableSleepNow=sleep\.Checked;.*InstallWizard\(config,replaceRetained,disableSleepNow\)/);
 assert.match(source,/InstallPayloadUnlocked\(null,disableSleepNow,configuration\)/);
 assert.match(source,/InstallPayloadUnlocked\(string input,bool disableSleepNow=false,Dictionary<string,object> wizard=null\)/);
 assert.equal(source.match(/ApplySleepChoice\(/g).length,2);
 assert.match(source,/if\(initial\)\{Mark\("CONFIG_VALIDATING"\)[\s\S]*?ApplySleepChoice\(disableSleepNow,[\s\S]*?CONFIG_SAVED/);
 assert.match(source,/step==0\|\|step==3\|\|step==8\).*?!CheckProgramLocation/);
 assert.match(source,/CheckProgram\(installLocation.Text,destination.Text,PinnedProgram\)/);
 assert.match(source,/CheckPhysicalParents\(ResolvedLocation\(location\)/);
 assert.match(source,/Install=ResolvedLocation\(selected\);AssertInstallAncestors\(Install\)/);
 assert.match(source,/AssertInstallPermissions\(\);AssertInstallAncestors\(Install\)/);
});
