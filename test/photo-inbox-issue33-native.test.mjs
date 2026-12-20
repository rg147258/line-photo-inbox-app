import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'..');
const native=path.join(repo,'photo-inbox','installer','native.cs');
const fixture=path.join(here,'fixtures','photo-inbox-issue33-native.test.cs');
const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];
const run=(exe,args)=>new Promise((resolve,reject)=>{const child=spawn(exe,args,{windowsHide:true,shell:false});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.once('error',reject);child.once('exit',code=>resolve({code,stdout,stderr}));});

test('Issue 33 C# 排程不存在、讀取降級與移除略過', {skip:process.platform!=='win32'}, async()=>{
 const output=path.join(os.tmpdir(),'line-photo-inbox-issue33-tests');
 await mkdir(output,{recursive:true});
 const executable=path.join(output,'issue33-native-tests.exe');
 const compile=await run(csc,['/nologo','/platform:x64','/target:exe','/main:Issue33NativeTests',`/out:${executable}`,...refs.map(ref=>`/reference:${ref}`),native,fixture]);
 assert.equal(compile.code,0,compile.stdout+compile.stderr);
 const result=await run(executable,[]);
 assert.equal(result.code,0,result.stdout+result.stderr);
 assert.match(result.stdout,/PASS assertions=14/);
 assert.deepEqual(result.stderr.trim().split(/\r?\n/),['AUTO_START_STATUS_FAILED','AUTO_START_ENABLE_FAILED','AUTO_START_DISABLE_FAILED']);
});
