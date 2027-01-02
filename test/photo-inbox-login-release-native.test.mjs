import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,realpath,copyFile,readFile,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {rerunAsStandardUser} from './fixtures/standard-user.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const phaseOf=async root=>(await readFile(path.join(root,'login-update.state'),'utf8').catch(()=>'' )).split('\n')[4];
const exists=async file=>access(file).then(()=>true,()=>false);

const nativeTest='登入版離線網路夾具走真正的 Windows 更新程式、就緒回報與每個中斷點';
test(nativeTest,{timeout:480000},async t=>{
 if(process.platform!=='win32')return t.skip('需要 Windows 執行檔、命名管線與 NTFS rename');
 if(rerunAsStandardUser(t,fileURLToPath(import.meta.url),nativeTest,420000))return;
 const work=await realpath(await mkdtemp(path.join(await realpath(tmpdir()),'lpi60-online-native-')));
 t.diagnostic(`登入版更新小視窗截圖目錄 ${work}`);
 const exitScript=path.join(work,'exit-idle-fixture.mjs');
 await writeFile(exitScript,'if (process.argv.length===1) process.exit(0);');
 const env={...process.env,NODE_OPTIONS:'--import='+pathToFileURL(exitScript).href};
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const pins=path.join(work,'Pins.cs'),stub=path.join(work,'NewInbox.exe'),helper=path.join(work,'LoginUpdate.exe'),fixture=path.join(work,'Fixture.exe');
 const common=['/nologo','/utf8output','/codepage:65001','/platform:x64','/reference:System.IO.Compression.dll','/reference:System.Web.Extensions.dll'];
 const sources=['Choose.cs','LoginUpdate.cs','LoginUpdateFiles.cs'].map(file=>path.resolve('tools/modes',file));
 function run(exe,args){
  const result=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout:25000});
  assert.equal(result.status,0,[result.error,result.stdout,result.stderr].filter(Boolean).join('\n'));
  return result.stdout;
 }
 await writeFile(pins,'internal static class ModePins { internal const string Version="1.10.0", SystemFile="fixture", SystemHash="fixture", LoginHash="fixture"; }');
 run(csc,[...common,'/target:winexe',`/out:${stub}`,path.resolve('test/fixtures/login-update-inbox.cs')]);
 run(csc,[...common,'/define:MODE_TESTS','/target:winexe','/main:LoginOnlineUpdate',`/out:${helper}`,pins,...sources,path.resolve('tools/modes/LoginOnlineUpdate.cs')]);
 run(csc,[...common,'/target:exe','/main:OnlineFixture',`/out:${fixture}`,pins,...sources,path.resolve('test/fixtures/login-online-root.cs')]);
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const assets=new Map();
 for(const mode of ['good','wrong']){
  const zip=path.join(work,mode+'.zip');
  const expandedBytes=Number(run(fixture,['zip',zip,stub,helper]).trim());
  const bytes=await readFile(zip);
  const fields={kind:'login',version:'1.10.0',filename:'LINEPhotoInbox-1.10.0-Login.zip',size:bytes.length,
   sha256:hash(bytes),notes:'合成夾具，用於確認升級。',expandedBytes,entries:7};
  const manifest=JSON.stringify({...fields,signature:sign(null,Buffer.from(JSON.stringify(fields)),privateKey).toString('base64')});
  assets.set(mode,{zip,manifest});
 }
 const helperHash=hash(await readFile(helper));
 async function waitFor(check,description){
  for(let attempt=0;attempt<180;attempt++){if(await check())return;await sleep(50);}
  assert.fail(description);
 }
 async function scenario({name,checkpoint,mode='good',hang=false,swap=false}){
  const root=path.join(work,name);
  run(fixture,['root',root,process.execPath]);
  await copyFile(helper,path.join(root,'Runtime','LoginUpdate.exe'));
  const metadata=path.join(root,'Runtime','resources','app','package.json');
  await writeFile(metadata,JSON.stringify({photoInboxLogin:true,version:'1.0.0',loginUpdateSha256:helperHash}));
  if(checkpoint)await writeFile(path.join(root,'online-cut'),checkpoint);
  const configuration=path.join(root,'synthetic.json');
  await writeFile(configuration,JSON.stringify({root,...assets.get(mode),hang,swap,key:publicKey.export({format:'pem',type:'spki'})}));
  const app=spawn(path.join(root,'Runtime','Inbox.exe'),[path.resolve('test/fixtures/login-online-backend.mjs'),configuration],{env,stdio:['ignore','ignore','pipe'],windowsHide:true,timeout:20000});
  let errors='';app.stderr.setEncoding('utf8');app.stderr.on('data',chunk=>{errors+=chunk;});
  const [code]=await once(app,'close');
  assert.equal(code,0,errors);
  if(checkpoint){
   // The launcher is outside Runtime and uses the same startup path after a cold restart.
   await waitFor(async()=>{
    const launch=spawnSync(path.join(root,'LoginLauncher.exe'),[],{env,windowsHide:true,timeout:2500});
    return launch.status===0;
   },`登入復原沒有完成 ${checkpoint}`);
  }else if(!swap){
   const shot=mode==='good'&&!hang?'online-complete.png':'online-failed.png';
   await waitFor(async()=>await exists(path.join(root,shot))||(shot==='online-complete.png'&&await exists(path.join(root,'online-failed.png'))),`沒有產生更新結果視窗 ${name}`);
   assert.ok(await exists(path.join(root,shot)),`預期的更新視窗未出現 ${name}，實際畫面見 ${root}`);
  }
  const expected=checkpoint?(checkpoint==='Completed'?'Completed':'RolledBack'):mode==='wrong'?'RolledBack':hang||swap?undefined:'Completed';
  assert.equal(await phaseOf(root),expected,name);
  assert.equal(JSON.parse(await readFile(metadata,'utf8')).version,expected==='Completed'?'1.10.0':'1.0.0');
  for(const name of ['Data','Photos','Profile'])assert.equal(await readFile(path.join(root,name,'fixture'),'utf8'),name);
  if(!swap)assert.equal(await readFile(path.join(root,'old-drained'),'utf8'),'收件已暫停，佇列已處理');
  if(hang)assert.equal(await readFile(path.join(root,'old-resumed'),'utf8'),'收件已恢復');
  await waitFor(async()=>!await exists(path.join(root,'login-online-update')),`更新暫存未清除 ${name}`);
  t.diagnostic(`${name} → ${expected??'維持原版'}`);
 }
 await scenario({name:'success'});
 await scenario({name:'wrong-readiness',mode:'wrong'});
 await scenario({name:'shutdown-timeout',hang:true});
 await scenario({name:'before-execution-swap',swap:true});
 for(const checkpoint of ['Prepared','Staged','BackedUp','Parked','OldMoved','OldSaved','StageMoved','NewPlaced','Launching','Started','Ready','Completed'])
  await scenario({name:`cut-${checkpoint}`,checkpoint});
 // The fixture inbox deliberately stays alive briefly after sending readiness.
 await sleep(1900);
});
