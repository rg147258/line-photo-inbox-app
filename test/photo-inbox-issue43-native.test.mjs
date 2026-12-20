import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'..');
const native=path.join(repo,'photo-inbox','installer','native.cs');
const fixture=path.join(here,'fixtures','photo-inbox-issue43-native.test.cs');
const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];
const run=(exe,args)=>new Promise((resolve,reject)=>{const child=spawn(exe,args,{windowsHide:true,timeout:30000,shell:false});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.once('error',reject);child.once('exit',code=>resolve({code,stdout,stderr}));});

test('Issue 43 C# 專用目錄權限、安全候選位置與目錄身分', {skip:process.platform!=='win32'}, async()=>{
 const output=await mkdtemp(path.join(os.tmpdir(),'line-photo-inbox-issue43-'));
 const executable=path.join(output,'issue43-native-tests.exe');
 const compile=await run(csc,['/nologo','/platform:x64','/target:exe','/main:Issue43NativeTests',`/out:${executable}`,...refs.map(ref=>`/reference:${ref}`),native,fixture]);
 assert.equal(compile.code,0,compile.stdout+compile.stderr);
 const result=await run(executable,[]);
 assert.equal(result.code,0,result.stdout+result.stderr);
 assert.match(result.stdout,/PASS issue43 checks=19/);
 assert.match(result.stdout,/PASS root proof checks=18\b/);
});

test('固定資料與程式位置在寫入前驗證，精靈不再建立明文金鑰暫存檔',async()=>{
 const source=await readFile(native,'utf8');
 assert.match(source,/Save\(recordFile,record\);RecordedThisRun=RequestedInstall/);
 assert.match(source,/PinnedProgram \{get\{return replaceRetained\|\|RecordedThisRun!=null/);
 assert.match(source,/if\(RecordedThisRun!=null&&!registered\)throw/);
 assert.doesNotMatch(source,/\.wizard-input\.json|Directory\.CreateDirectory\(Install\)|Directory\.CreateDirectory\(Root\)/);
 assert.match(source,/if\(!CreateDirectoryW\(path,ref attributes\)\)[\s\S]*?DirectPath\(path\);AssertRestricted\(path\);/);
 assert.match(source,/if\(!CheckData\(\)\)return false;\s*string file=Path.Combine\(Root,"install-location.json"\)/);
 assert.match(source,/CheckBeforeCommit\(\);Save\(pending,[^\n]*\s*Mark\("CREDENTIALS_PROTECTING"\)/);
 for(const stage of ['PAYLOAD_ACTIVATING','SCM_CREATING'])assert.ok(source.includes('CheckBeforeCommit();Mark("'+stage+'")'));
 assert.match(source,/CheckData\(\);\s*return FirstSafeCandidate/);
 assert.match(source,/if\(dialog.ShowDialog\(this\)==DialogResult.OK\)\{\s*installLocation.Text=candidate;step=0;Render/);
 assert.match(source,/if\(!registered&&!PendingCleanupOnly\(full\)\)throw/);
 assert.match(source,/ValidateOwnedTree\(Install\);[\s\S]*?new DirectoryInfo\(Install\).SetAccessControl/);
});
