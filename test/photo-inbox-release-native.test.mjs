import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {cleanReleaseDownload} from '../photo-inbox/installer/release-download.mjs';

const run=promisify(execFile);
const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];

async function until(check){
 for(let i=0;i<250;i++){
  if(await check())return;
  await delay(20);
 }
 throw Error('等待合成安裝流程逾時');
}

test('工作單 #18-3 C# 拒絕降版、保留同版與升級；後台退出後獨立程序仍清理失敗的安裝包', {skip:process.platform!=='win32'}, async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"release-native-含 空格'"));
 const directory=path.join(root,'release-download');
 await mkdir(directory);
 const executable=path.join(directory,'LINEPhotoInbox-0.5.10-Setup.exe');
 const host=path.join(root,'fixture-worker.exe');
 await run(csc,['/nologo','/platform:x64','/target:exe','/main:ReleaseNativeTests',`/out:${host}`,
  ...refs.map(ref=>`/reference:${ref}`),
  fileURLToPath(new URL('../photo-inbox/installer/native.cs',import.meta.url)),
  fileURLToPath(new URL('./fixtures/photo-inbox-release-native.test.cs',import.meta.url))]);
 assert.match((await run(host,[])).stdout,/PASS assertions=7/);
 await copyFile(host,executable);
 const sha256=createHash('sha256').update(await readFile(executable)).digest('hex');
 // 即使呼叫原生元件時檔案已換掉，也會在啟動 Setup 前擋下。
 const wrong=await run(host,['--release-setup',path.basename(executable),'0'.repeat(64)]).catch(error=>error);
 assert.equal(wrong.code,17);
 assert.match(wrong.stderr,/RELEASE_SETUP_HASH_MISMATCH/);
 await assert.rejects(stat(path.join(root,'setup-started')),{code:'ENOENT'});
 await assert.rejects(stat(directory),{code:'ENOENT'});
 await mkdir(directory);
 await copyFile(host,executable);

 const code=`
 const {launchReleaseSetup}=await import(process.argv[1]);
 const {stat}=await import('node:fs/promises');
 const {setTimeout:delay}=await import('node:timers/promises');
 void launchReleaseSetup(process.argv[2],process.argv[3],process.argv[4]).catch(()=>process.exit(18));
 for(let i=0;i<250;i++){
  if(await stat(process.argv[5]).catch(()=>null))process.exit(31);
  await delay(20);
 }
 process.exit(20);
 `;
 const child=spawn(process.execPath,['--input-type=module','-e',code,
  new URL('../photo-inbox/installer/release-install.mjs',import.meta.url).href,host,executable,sha256,path.join(root,'setup-started')],
  {windowsHide:true,stdio:'ignore'});
 assert.equal((await once(child,'exit'))[0],31);
 // Setup 鎖定時，下一次後台不能把它當成殘檔清掉。
 await assert.rejects(cleanReleaseDownload(root),{code:/^(EBUSY|EPERM|EACCES)$/});
 assert.ok((await stat(executable)).isFile());
 await writeFile(path.join(root,'setup-continue'),'繼續合成失敗情境');
 await until(async()=>!(await stat(directory).catch(error=>{if(error.code!=='ENOENT')throw error;})));
});
