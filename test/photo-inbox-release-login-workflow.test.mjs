import assert from 'node:assert/strict';
import {fork,spawnSync} from 'node:child_process';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {crc32} from 'node:zlib';
import {LOGIN_RELEASE_REPOSITORY as repo} from '../photo-inbox/installer/release-check-internal.mjs';
import {releaseInputs} from '../tools/release-login.mjs';
import {copyReleaseTools} from './fixtures/release-tools.mjs';

const current='1.0.0',version='1.10.0',tag='v'+version;
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const filename='LINEPhotoInbox-'+version+'-Login.zip',receipt='login-build-'+version+'.json';
const review='login-release-review.json',notes='release-notes.txt',manifest='login-release-manifest.json';
const secret='LOGIN_RELEASE_PRIVATE_KEY';
const git=spawnSync('git',['rev-parse','--verify','HEAD'],{encoding:'utf8',timeout:15000,windowsHide:true});
assert.equal(git.status,0);
const sha=git.stdout.trim();
const trackedNotes='合成更新說明。';

function fixtureZip(){
 const name=Buffer.from('Runtime/Inbox.exe'),content=Buffer.from('synthetic executable');
 const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);
 local.writeUInt32LE(crc32(content),14);local.writeUInt32LE(content.length,18);local.writeUInt32LE(content.length,22);
 local.writeUInt16LE(name.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
 central.writeUInt32LE(crc32(content),16);central.writeUInt32LE(content.length,20);central.writeUInt32LE(content.length,24);
 central.writeUInt16LE(name.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
 end.writeUInt32LE(central.length+name.length,12);end.writeUInt32LE(local.length+name.length+content.length,16);
 return Buffer.concat([local,name,content,central,name,end]);
}

async function pack(dir,kind='login',bytes){
 await mkdir(dir,{recursive:true});
 const login=kind==='login';
 const name=login?filename:'LINEPhotoInbox-'+version+'-Setup.exe';
 const installer=bytes??(login?fixtureZip():Buffer.from('MZ synthetic service'));
 const size=installer.length,sha256sum=sha256(installer);
 const build=login?{kind,version,filename:name,size,sha256:sha256sum,expandedBytes:20,entries:2}:
  {version,installer:{file:name,bytes:size,sha256:sha256sum,limitBytes:2*1024**3}};
 await writeFile(path.join(dir,name),installer);
 await writeFile(path.join(dir,login?receipt:'build-'+version+'.json'),JSON.stringify(build));
 await writeFile(path.join(dir,notes),trackedNotes+'\n');
 return installer;
}

async function fixture(t,{pin=true}={}){
 const base=path.resolve('verification','release-login-tests');
 await mkdir(base,{recursive:true});
 const root=await mkdtemp(path.join(base,'run-'));
 const project=path.join(root,'project');
 const temp=path.join(root,'runner');
 const dir=path.join(temp,'login-release');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const publicPem=publicKey.export({format:'pem',type:'spki'});
 const privatePem=Buffer.from(privateKey.export({format:'pem',type:'pkcs8'}));
 t.after(()=>privatePem.fill(0));
 const canary=privatePem.toString('ascii').split('\n')[1];
 const command=await copyReleaseTools(project,{publicKey:pin?publicPem:null,extra:['tools/release-login.mjs','tools/release-github.mjs']});
 const helper=path.join(project,'tools','release-login.mjs');
 const imported=await import(pathToFileURL(helper).href);
 const output=path.join(temp,'outputs');
 const summary=path.join(temp,'summary');
 const env={
  ...process.env,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',
  GITHUB_SHA:sha,RELEASE_VERSION:version,RELEASE_CURRENT:current,RELEASE_MODE:'trial',
  RUNNER_TEMP:temp,GITHUB_OUTPUT:output,GITHUB_STEP_SUMMARY:summary,
 };
 delete env[secret];
 const secretFree=value=>{
  assert.ok(!value.includes(canary)&&!value.includes('PRIVATE KEY'),'輸出含有測試私鑰');
 };
 const safeLog=value=>{
  secretFree(value);
  assert.doesNotMatch(value,/at file:|合成更新說明/,'紀錄含有更新說明全文或內部例外');
 };
 const log=[];
 const execute=(script,args,options={})=>{
  const result=spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:20000,windowsHide:true,...options});
  const message=(result.stdout??'')+(result.stderr??'');
  safeLog(message);
  log.push(message);
  assert.ifError(result.error);
  return {code:result.status,message};
 };
 const stage=(phase,fields={})=>execute(helper,[phase],{env:{...env,...fields}});
 const readOutputs=async()=>Object.fromEntries((await readFile(output,'utf8')).trim().split('\n').map(line=>line.split('=')));
 function ok(result){assert.equal(result.code,0,result.message);}
 async function prepare(){
  ok(stage('prepare'));
  for(const [name,value] of Object.entries(await readOutputs()))env['BUILD_'+name.toUpperCase()]=value;
 }
 async function signed(){
  await prepare();
  ok(stage('sign',{[secret]:privatePem.toString('utf8')}));
  ok(stage('verify'));
  env.SIGNED_MANIFEST_SHA256=(await readOutputs()).manifest_sha256;
 }
 async function scan(){
  for(const entry of await readdir(root,{recursive:true,withFileTypes:true})){
   if(entry.isDirectory())continue;
   const file=path.join(entry.parentPath,entry.name);
   if(path.relative(project,file).split(path.sep)[0]!=='..')continue;
   const contents=await readFile(file,'utf8');
   secretFree(contents);
   if(entry.name==='summary'||entry.name==='outputs')safeLog(contents);
  }
  log.forEach(safeLog);
 }
 return {root,dir,env,command,publicPem,privatePem,stage,prepare,signed,scan,ok,
  direct:(args,input)=>execute(command,args,{input}),
  publish:runGh=>imported.runLoginRelease('publish',{...env},{runGh}),
  async noManifest(){assert.ok(!(await readdir(dir)).some(item=>item===manifest||item.endsWith('.tmp')));}
 };
}

function fakeRelease(h,{existingTag=null,existingRelease=null,uploadFails=false,racingTag=false}={}){
 const writes=[];
 const root='repos/'+repo;
 const ref='refs/tags/'+tag;
 const state={draft:null,published:false,ref:null};
 function run(args,input){
  assert.equal(input,undefined);
  assert.ok(!args.some(arg=>arg.includes('PRIVATE KEY')));
  if(args[0]==='release'){
   assert.deepEqual(args,['release','create',tag,'--repo','github.com/'+repo,'--draft','--target',sha,'--title',tag,
    '--notes-file',path.join(h.dir,notes),path.join(h.dir,filename),path.join(h.dir,manifest)]);
   writes.push('draft');
   state.draft={draft:true,tag_name:tag,id:2,target_commitish:sha,assets:[
    {name:filename,state:'uploaded',digest:'sha256:'+h.env.BUILD_PACKAGE_SHA256},
    {name:manifest,state:'uploaded',digest:'sha256:'+h.env.SIGNED_MANIFEST_SHA256},
   ]};
   if(uploadFails){
    state.draft.assets.pop();
    throw Error('測試替身的附件上傳錯誤');
   }
   return '';
  }
  const [,hostname,host,endpoint,...options]=args;
  assert.equal(hostname,'--hostname');
  assert.equal(host,'github.com');
  if(endpoint.startsWith(root+'/git/matching-refs/tags/')){
   const match=endpoint.endsWith('/'+existingTag);
   return JSON.stringify(match?[{ref:'refs/tags/'+existingTag}]:[]);
  }
  if(endpoint===root+'/releases?per_page=100'){
   const releases=state.draft?[state.draft]:existingRelease?[{tag_name:existingRelease}]:[];
   return JSON.stringify([releases]);
  }
  if(endpoint===root+'/git/refs'){
   assert.deepEqual(options,['--method','POST','-f','ref='+ref,'-f','sha='+sha]);
   if(racingTag)throw Error('標籤已被另一位操作者建立');
   writes.push('tag');
   state.ref=sha;
   return JSON.stringify({ref,object:{type:'commit',sha}});
  }
  assert.equal(endpoint,root+'/releases/2');
  assert.deepEqual(options,['--method','PATCH','-F','draft=false','-f','make_latest=true']);
  assert.equal(state.ref,sha);
  writes.push('publish');
  state.published=true;
  return JSON.stringify({...state.draft,draft:false});
 }
 return {run,writes,state};
}

test('本機試跑：小型 ZIP → prepare → stdin sign → verify → 假發行草稿',async t=>{
 const h=await fixture(t);
 const bytes=await pack(h.dir);
 await h.signed();
 assert.equal(h.env.BUILD_SIZE,String(bytes.length));
 assert.equal(h.env.BUILD_PACKAGE_SHA256,sha256(bytes));
 assert.equal(h.env.BUILD_REVIEW_SHA256,sha256(await readFile(path.join(h.dir,review))));
 const fake=fakeRelease(h);
 await h.publish(fake.run);
 assert.deepEqual(fake.writes,['draft']);
 assert.equal(fake.state.published,false);
 assert.ok(!fake.state.ref);
 await assert.rejects(h.publish(fake.run),/已存在/);
 assert.deepEqual(fake.writes,['draft']);
 assert.equal(h.stage('sign',{[secret]:h.privatePem.toString('utf8')}).code,1);
 await h.scan();
});

test('正式版一次核准後的假發行使用當次 SHA，兩個附件完整才標記及公開',async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.signed();
 h.env.RELEASE_MODE='official';
 const fake=fakeRelease(h);
 await h.publish(fake.run);
 assert.deepEqual(fake.writes,['draft','tag','publish']);
 assert.equal(fake.state.ref,sha);
 assert.equal(fake.state.published,true);
 await h.scan();
});

test('已存在標籤或發行就停止，缺附件或競速佔用標籤時不公開',async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.signed();
 h.env.RELEASE_MODE='official';
 for(const scenario of [{existingTag:tag},{existingTag:version},{existingRelease:tag},{existingRelease:version}]){
  const fake=fakeRelease(h,scenario);
  await assert.rejects(h.publish(fake.run),/已存在/);
  assert.deepEqual(fake.writes,[]);
 }
 for(const scenario of [{uploadFails:true},{racingTag:true}]){
  const fake=fakeRelease(h,scenario);
  await assert.rejects(h.publish(fake.run),/核對 GitHub 草稿/);
  assert.deepEqual(fake.writes,['draft']);
  assert.equal(fake.state.published,false);
 }
 await h.scan();
});

for(const file of [filename,receipt,review,notes]){
 test('簽章前調包：'+file+'，停在建置輸出核對',async t=>{
  const h=await fixture(t);
  await pack(h.dir);
  await h.prepare();
  const target=path.join(h.dir,file),bytes=await readFile(target);
  // Keep notes/receipt semantically identical. Only a raw digest detects this.
  if(file===filename)bytes[bytes.length-1]^=1;
  await writeFile(target,file===filename?bytes:Buffer.concat([bytes,Buffer.from('\n')]));
  const result=h.stage('sign',{[secret]:h.privatePem.toString('utf8')});
  assert.equal(result.code,1);
  assert.doesNotMatch(result.message,/release\.mjs sign/);
  assert.match(result.message,file===filename?/未通過核對/:/輸出核對失敗|審閱檔內容不符/);
  await h.noManifest();
  await h.scan();
 });
}

test('提交不同、其他分支、拉取請求、空或壞密鑰與不成對密鑰全部停止',async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.prepare();
 const valid=h.privatePem.toString('utf8');
 const mismatched=Buffer.from(generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}));
 t.after(()=>mismatched.fill(0));
 const other=mismatched.toString('utf8').split('\n')[1];
 for(const [fields,error] of [
  [{BUILD_SHA:'0'.repeat(40)},/提交不同/],
  [{BUILD_SHA:'0'.repeat(40),GITHUB_SHA:'0'.repeat(40)},/觸發時的 SHA 不符/],
  [{GITHUB_REF:'refs/heads/test'},/限定 main/],
  [{GITHUB_EVENT_NAME:'pull_request'},/發行來源不符/],
  [{[secret]:''},/密鑰為空/],
  [{[secret]:'broken key input'},/release\.mjs sign 失敗/],
  [{[secret]:mismatched.toString('utf8')},/release\.mjs sign 失敗/],
 ]){
  const result=h.stage('sign',{[secret]:valid,...fields});
  assert.equal(result.code,1);
  assert.ok(!result.message.includes(other),'輸出含有額外測試私鑰');
  assert.match(result.message,error);
  await h.noManifest();
 }
 await h.scan();
});

test('內建公鑰為空即停止，改名服務版即使有自洽紀錄仍卡在 ZIP 檢查',async t=>{
 const h=await fixture(t,{pin:false});
 await pack(h.dir);
 await h.prepare();
 const result=h.stage('sign',{[secret]:h.privatePem.toString('utf8')});
 assert.equal(result.code,1);
 assert.match(result.message,/公鑰為空/);
 await h.noManifest();

 const mixed=await fixture(t);
 await pack(mixed.dir,'login',Buffer.from('MZ synthetic service'));
 const build=mixed.stage('prepare');
 assert.equal(build.code,1);
 assert.match(build.message,/必須是 ZIP/);
 await mixed.noManifest();
 await h.scan();
 await mixed.scan();
});

test('發布前再次下載後的複驗擋下被換的簽章檔，未呼叫發行',async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.signed();
 const file=path.join(h.dir,manifest),original=await readFile(file);
 await writeFile(file,Buffer.concat([original,Buffer.from('\n')]));
 const fake=fakeRelease(h);
 await assert.rejects(h.publish(fake.run),/摘要不符/);
 await writeFile(file,original.toString().replace(/"signature": "./,'"signature": "💥'));
 await assert.rejects(h.publish(fake.run),/verify 失敗/);
 assert.deepEqual(fake.writes,[]);
 await h.scan();
});

test('簽章等待 stdin 時取消，沒有簽章檔且同一建置可再簽', {timeout:15000},async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.prepare();
 const publicFile=path.join(h.root,'trusted-public.pem');
 await writeFile(publicFile,h.publicPem);
 const notifyWhenReading=encodeURIComponent(
  'const input=process.stdin;const iterator=input[Symbol.asyncIterator];'+
  'input[Symbol.asyncIterator]=function(){process.send("reading-key");return iterator.call(this);};');
 const processToCancel=fork(h.command,['sign','--kind=login','--dir='+h.dir,
  '--version='+version,'--current='+current,'--public-key='+publicFile,'--review='+h.env.BUILD_REVIEW_SHA256],
 {execArgv:['--import','data:text/javascript,'+notifyWhenReading],stdio:['pipe','ignore','ignore','ipc'],windowsHide:true});
 const closed=once(processToCancel,'close');
 t.after(()=>processToCancel.kill());
 const [status]=await Promise.race([once(processToCancel,'message'),closed]);
 assert.equal(status,'reading-key','簽章程序必須已開始讀取標準輸入');
 processToCancel.stdin.on('error',()=>{});
 await new Promise(resolve=>processToCancel.stdin.write(Buffer.from('-----BEGIN PRIVATE KEY-----\n'),resolve));
 // Keep the pipe open and stop before EOF could release the signer.
 assert.equal(processToCancel.kill(),true);
 await closed;
 await h.noManifest();
 h.ok(h.stage('sign',{[secret]:h.privatePem.toString('utf8')}));
 h.ok(h.stage('verify'));
 await h.scan();
});

test('版號一律拒絕空白、換行、引號、指令字元及不合法正規版本',()=>{
 const valid={RELEASE_VERSION:version,RELEASE_CURRENT:current,RELEASE_MODE:'trial',GITHUB_SHA:sha};
 for(const field of ['RELEASE_VERSION','RELEASE_CURRENT']){
  for(const invalid of [' 1.2.3','1.2.3 ','1.2.3\n','1.2.3\r\n','1.2.3\t','"1.2.3"',"1.2.3'",
   '1.2.3;whoami','1.2.3&&dir','1.2.3$(id)','1.2.3|cmd','v1.2.3','01.2.3','1.2.3-rc','1'.repeat(96)+'.2.3']){
   assert.throws(()=>releaseInputs({...valid,[field]:invalid}),/版號格式錯誤/);
  }
 }
 assert.throws(()=>releaseInputs({...valid,RELEASE_MODE:'official\n'}),/模式錯誤/);
});

test('服務版與登入版各三組舊 CLI 對照，審閱、簽章位元組與複驗結果相符',async t=>{
 const h=await fixture(t);
 await pack(h.dir);
 await h.signed();
 const pub=path.join(h.root,'public.pem');
 await writeFile(pub,h.publicPem);
 for(const kind of ['service','login']){
  const login=kind==='login';
  const dirs=[path.join(h.root,kind+'-old'),path.join(h.root,kind+'-new')];
  if(login)dirs[1]=h.dir;
  const reviewName=login?review:'release-review.json',manifestName=login?manifest:'release-manifest.json';
  for(const [index,dir] of dirs.entries()){
   if(login&&index===1)continue;
   await pack(dir,kind);
   const args=['--dir='+dir,'--current='+current,'--version='+version];
   if(login||index===1)args.push('--kind='+kind);
   const invoke=(phase,options=[],input)=>h.ok(h.direct([phase,...args,...options],input));
   invoke('prepare');
   const digest=sha256(await readFile(path.join(dir,reviewName)));
   invoke('sign',['--public-key='+pub,'--review='+digest],h.privatePem);
   invoke('verify',['--public-key='+pub]);
  }
  for(const name of [reviewName,manifestName]){
   assert.deepEqual(await readFile(path.join(dirs[0],name)),await readFile(path.join(dirs[1],name)));
  }
 }
 await h.scan();
});
