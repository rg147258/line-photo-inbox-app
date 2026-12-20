import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const nativeFile=path.resolve('photo-inbox/installer/native.cs');

async function compileFilter(t){
 if(process.platform!=='win32'){t.skip('.NET Framework REG_MULTI_SZ 純函式測試只在 Windows 執行');return null;}
 const source=await readFile(nativeFile,'utf8');
 const normalize=source.match(/ internal static string NormalizePendingPath\(string path\)\{.*\}/)?.[0];
 const filter=source.match(/ internal static string\[\] FilterPendingDeletes\(string\[\] entries,string installRoot\)\{.*\}/)?.[0];
 assert.ok(normalize,'找不到 NormalizePendingPath');assert.ok(filter,'找不到 FilterPendingDeletes');
 const workspace=await mkdtemp(path.join(os.tmpdir(),'issue36-filter-')),helper=path.join(workspace,'filter.cs'),exe=path.join(workspace,'filter.exe');
 const program=`using System;\nusing System.IO;\nusing System.Linq;\nusing System.Text;\nusing System.Collections.Generic;\nclass Check {\n${normalize.replace(' internal static',' static')}\n${filter.replace(' internal static',' static')}\n static int Main(string[] args){string root=Encoding.UTF8.GetString(Convert.FromBase64String(args[0]));var entries=args.Skip(1).Select(value=>Encoding.UTF8.GetString(Convert.FromBase64String(value))).ToArray();var filtered=FilterPendingDeletes(entries,root);Console.Write(String.Join("\\n",filtered.Select(value=>Convert.ToBase64String(Encoding.UTF8.GetBytes(value)))));return 0;}\n}`;
 await writeFile(helper,program,'utf8');
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),built=spawnSync(csc,['/nologo','/target:exe',`/out:${exe}`,helper],{encoding:'utf8',windowsHide:true});
 assert.equal(built.status,0,built.stderr||built.stdout);
 return (entries,root='C:\\Program Files\\LINEPhotoInbox')=>{const encode=value=>Buffer.from(value,'utf8').toString('base64'),result=spawnSync(exe,[encode(root),...entries.map(encode)],{encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr||result.stdout);return result.stdout===''?[]:result.stdout.split(/\r?\n/).map(value=>Buffer.from(value,'base64').toString('utf8'));};
}

test('Issue 36：純函式只移除本程式的待刪配對',async t=>{const run=await compileFilter(t);if(!run)return;assert.deepEqual(run(['\\??\\C:\\Program Files\\LINEPhotoInbox\\Uninstall.exe','']),[]);});
test('Issue 36：純函式原樣保留其他程式的待刪配對',async t=>{const run=await compileFilter(t);if(!run)return;const entries=['\\??\\C:\\Program Files\\OtherApp\\old.exe',''];assert.deepEqual(run(entries),entries);});
test('Issue 36：純函式原樣保留重新命名配對',async t=>{const run=await compileFilter(t);if(!run)return;const entries=['\\??\\C:\\Program Files\\LINEPhotoInbox\\old.exe','\\??\\C:\\Program Files\\LINEPhotoInbox\\new.exe'];assert.deepEqual(run(entries),entries);});
test('Issue 36：路徑前綴相似不會誤判',async t=>{const run=await compileFilter(t);if(!run)return;const entries=['\\??\\C:\\Program Files\\LINEPhotoInbox2\\Uninstall.exe',''];assert.deepEqual(run(entries),entries);});
test('Issue 36：純函式接受空陣列',async t=>{const run=await compileFilter(t);if(!run)return;assert.deepEqual(run([]),[]);});
test('Issue 36：大小寫與安裝根目錄結尾斜線不影響判斷',async t=>{const run=await compileFilter(t);if(!run)return;assert.deepEqual(run(['\\??\\c:\\program files\\linephotoinbox\\Uninstall.exe',''],'C:\\PROGRAM FILES\\LINEPHOTOINBOX\\'),[]);});

test('Issue 36：安裝、重裝與同版修復都共用待刪清理',async()=>{
 const source=await readFile(nativeFile,'utf8');
 const writer=source.match(/ internal static void WriteUninstallerAndRegistration\(string payload\)\{.*\}/)?.[0];
 const repair=source.match(/ internal static void RepairInstalledVersion\(.*\)\{.*\}/)?.[0];
 assert.ok(writer);assert.ok(repair);assert.match(writer,/UNINSTALLER_HASH_MISMATCH/);assert.match(writer,/ClearPendingInstallDeletes\(\)/);
 assert.match(repair,/WriteUninstallerAndRegistration\(payload\)/);assert.match(source,/internal static void InstallPayload\(string input\)\{TransactionLock\(\(\)=>InstallPayloadUnlocked\(input\)\);\}/);assert.match(source,/internal static void ReinstallPayload[\s\S]*?InstallPayloadUnlocked\(null\)/);
 assert.equal((source.match(/WriteUninstallerAndRegistration\(payload\)/g)||[]).length,2,'完整安裝切換與同版修復都必須寫回並清理 Uninstall.exe');
 assert.match(source,/repair=beforeVersion==Version&&!File\.Exists\(Path\.Combine\(Install,"Uninstall\.exe"\)\)/);
});
