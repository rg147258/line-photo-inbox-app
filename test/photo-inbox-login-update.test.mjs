import test from 'node:test';
import assert from 'node:assert/strict';
import {closeSync,mkdirSync,mkdtempSync,openSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {connectLoginUpdate,loginUpdateLaunch} from '../photo-inbox/desktop/login-update-ready.mjs';
import {rerunAsStandardUser} from './fixtures/standard-user.mjs';

const nativeTest='LPI-60 native login update, rejection, interruption and recovery';
test(nativeTest,t=>{
 if(process.platform!=='win32')return t.skip('Needs Windows NTFS, access checks, executable images and named pipes');
 // 產品會拒絕根目錄開放一般帳號改寫的磁碟。雲端建置機的原始碼在這種 D 槽，所以夾具放系統暫存區。
 const work=mkdtempSync(path.join(realpathSync.native(tmpdir()),'lpi60-native-'));
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 function run(exe,args,timeout=120000){
  const result=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout});
  assert.equal(result.status,0,[result.error,result.stdout,result.stderr,work].filter(Boolean).join('\n'));
  return result.stdout;
 }
 const pins=path.join(work,'Pins.cs'),verify=path.join(work,'VerifyUpdate.exe'),stub=path.join(work,'FakeInbox.exe');
 writeFileSync(pins,'internal static class ModePins { internal const string Version="1.10.0", SystemFile="fixture", SystemHash="fixture", LoginHash="fixture"; }');
 run(csc,['/nologo','/codepage:65001','/target:winexe',`/out:${stub}`,path.resolve('test/fixtures/login-update-inbox.cs')]);
 run(csc,['/nologo','/codepage:65001','/platform:x64','/define:MODE_TESTS','/main:VerifyLoginUpdate',
  '/reference:System.IO.Compression.dll','/reference:System.Web.Extensions.dll',`/out:${verify}`,pins,
  ...['tools/modes/Choose.cs','tools/modes/LoginUpdate.cs','tools/modes/LoginUpdateFiles.cs','test/fixtures/login-update-verify.cs'].map(file=>path.resolve(file))]);
 if(rerunAsStandardUser(t,fileURLToPath(import.meta.url),nativeTest)){
  // 同一支更新程式用管理員身分直接執行時，必須照產品規則拒絕。
  if(!process.env.LPI_FORCE_STANDARD_USER)assert.match(run(verify,['administrator',path.join(work,'administrator')]),/PASS administrator rejected/);
  return;
 }
 const stdout=path.join(work,'native.stdout'),stderr=path.join(work,'native.stderr');
 const out=openSync(stdout,'w'),err=openSync(stderr,'w');
 let native;
 try{native=spawnSync(verify,[work,stub],{stdio:['ignore',out,err],windowsHide:true,timeout:240000});}
 finally{closeSync(out);closeSync(err);}
 const results=readFileSync(stdout,'utf8');
 assert.equal(native.status,0,[native.error,results,readFileSync(stderr,'utf8'),work].filter(Boolean).join('\n'));
 assert.match(results,/PASS cut Ready/);
 assert.match(results,/PASS fresh-install chooser and defaults/);
 t.diagnostic(results.trim());
 t.diagnostic(`Screenshots and synthetic fixture: ${work}`);
});

test('LPI-60 build script keeps its Windows PowerShell UTF-8 BOM',()=>{
 const script=readFileSync('tools/modes/build.ps1');
 assert.deepEqual([...script.subarray(0,3)],[0xef,0xbb,0xbf]);
 assert.match(readFileSync('.gitattributes','utf8'),/^\/tools\/modes\/build\.ps1 -text$/m);
});

test('LPI-60 Electron startup gate requires a committed journal after the readiness reply',{timeout:8000},async t=>{
 if(process.platform!=='win32')return t.skip('Windows named pipe');
 mkdirSync('verification',{recursive:true});
 const root=mkdtempSync(path.join(realpathSync.native('verification'),'lpi60-ready-'));
 const state=path.join(root,'login-update.state');
 const id=randomBytes(16).toString('hex'),args=['--login-update='+id];
 function record(phase){
  const text=['LPI1',id,'1.0.0','1.10.0',phase].join('\n');
  writeFileSync(state,text+'\n'+createHash('sha256').update(text).digest('hex').toUpperCase());
 }
 assert.deepEqual(loginUpdateLaunch(root,[]),{allowed:true});
 for(const commit of [false,true]){
  record('Launching');
  assert.deepEqual(loginUpdateLaunch(root,[]),{allowed:false});
  assert.deepEqual(loginUpdateLaunch(root,args),{id,allowed:true});
  assert.equal(loginUpdateLaunch(root,[args[0],args[0]]).allowed,false);
  let received,aborted=false;
  const server=createServer(socket=>socket.once('data',bytes=>{
   received=bytes.toString('ascii');
   if(commit)record('Completed');
   socket.end();
  }));
  server.listen('\\\\.\\pipe\\LINEPhotoInbox.Update.'+id);
  await once(server,'listening');
  try{
   const report=await connectLoginUpdate(root,id,()=>{aborted=true;});
   if(commit)await report('1.10.0');
   else await assert.rejects(report('1.10.0'),/LOGIN_UPDATE_UNCONFIRMED/);
   assert.equal(received,'1.10.0\n');
   assert.equal(aborted,!commit);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
 }
 assert.deepEqual(loginUpdateLaunch(root,[]),{allowed:true});
 assert.equal(loginUpdateLaunch(root,args).allowed,false);
 writeFileSync(state,'corrupt');
 assert.throws(()=>loginUpdateLaunch(root,[]),/LOGIN_UPDATE_STATE/);
});
