import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {verifyReleaseManifest,verifySignedUpdate} from '../photo-inbox/installer/client.mjs';
import {createReleaseChecker} from '../photo-inbox/installer/release-check.mjs';
import {currentVersion,nextVersion,filename,setupBytes,fakeReleaseSite} from './fixtures/release-download-harness.mjs';
import {copyReleaseTools} from './fixtures/release-tools.mjs';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const info='release-manifest.json',draft='release-review.json';
const notes='修正照片重複存檔。\n保留原有設定與照片。';
const pair=()=>generateKeyPairSync('ed25519');
const publicPem=key=>key.export({format:'pem',type:'spki'});

function cli(command,args,secret){
 const input=secret?Buffer.from(secret.export({format:'pem',type:'pkcs8'})):Buffer.alloc(0);
 try{
  const result=spawnSync(process.execPath,[command,...args],{input,encoding:'utf8',windowsHide:true,timeout:20_000});
  assert.ifError(result.error);
  const output=result.stdout+result.stderr;
  // 失敗時也不能把輸入或路徑帶進測試報告。
  assert.ok(!/-----BEGIN|-----END|PRIVATE KEY|OpenSSL|CLI_CANARY|TEST_ONLY|at file:/.test(output),'洩露輸入或內部例外');
  if(secret)assert.ok(!output.includes(input.toString().split('\n')[1]),'洩露簽章輸入');
  return {code:result.status,output};
 }finally{input.fill(0);}
}

function success(result){
 assert.equal(result.code,0,result.output);
 return result.output;
}
function blocked(result,why){
 assert.equal(result.code,1,'應拒絕發行');
 if(why)assert.match(result.output,why);
}

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'lpi-release-author-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');
 const command=await copyReleaseTools(project);
 const folder=path.join(root,'待核對 一般版');
 await mkdir(folder);
 const file=name=>path.join(folder,name);
 const build='build-'+nextVersion+'.json',notesFile='release-notes.txt';
 const {publicKey,privateKey}=pair();
 const publicFile=path.join(root,'trusted-public.pem');
 const installer={file:filename,bytes:setupBytes.length,sha256:sha256(setupBytes),limitBytes:2*1024**3};
 const saveBuild=(changes={},data={})=>writeFile(file(build),JSON.stringify({
  version:nextVersion,installer:{...installer,...data},...changes,
 },null,2));
 await Promise.all([writeFile(publicFile,publicPem(publicKey)),writeFile(file(filename),setupBytes),
  writeFile(file(notesFile),'\uFEFF'+notes.replace('\n','\r\n')+'\r\n'),saveBuild()]);
 const args=(mode,{dir=folder,current=currentVersion,version=nextVersion,review,key=publicFile}={})=>[
  mode,'--dir='+dir,'--current='+current,'--version='+version,
  ...mode==='prepare'?[]:['--public-key='+key],...mode==='sign'?['--review='+review]:[],
 ];
 const prepare=options=>cli(command,args('prepare',options));
 const review=async()=>{
  const result=success(prepare());
  const digest=sha256(await readFile(file(draft)));
  assert.ok(result.endsWith(digest+'\n')||result.endsWith(digest+'\r\n'));
  return digest;
 };
 const sign=(digest,secret=privateKey,options={})=>cli(command,args('sign',{review:digest,...options}),secret);
 const verify=options=>cli(command,args('verify',options));
 const finish=async()=>{
  success(sign(await review()));
  success(verify());
  return readFile(file(info),'utf8');
 };
 return {root,folder,file,build,saveBuild,notesFile,publicKey,publicFile,args,prepare,review,sign,verify,finish,
  cli:(args,secret)=>cli(command,args,secret),
  client:()=>import(pathToFileURL(path.join(project,'photo-inbox','installer','client.mjs')).href),
  async noManifest(){
   assert.ok(!(await readdir(folder)).some(entry=>entry===info||entry.endsWith('.tmp')));
  }};
}

test('作者端｜建置紀錄與 UTF-8 說明 → 離線簽署 → 僅靠兩個附件及獨立公鑰複驗',async t=>{
 const h=await fixture(t);
 const body=await h.finish();
 const fields={version:nextVersion,filename,size:setupBytes.length,sha256:sha256(setupBytes),notes};
 assert.deepEqual(JSON.parse(await readFile(h.file(draft),'utf8')),fields);
 const signed=JSON.parse(body);
 assert.deepEqual(Object.keys(signed),[...Object.keys(fields),'signature']);
 assert.equal(Buffer.from(signed.signature,'base64').length,64);
 assert.deepEqual(await verifySignedUpdate(h.file(filename),body,currentVersion,h.publicKey),{available:true,...fields});
 const unpinned=await h.client();
 assert.equal(unpinned.RELEASE_PUBLIC_KEY,null);
 assert.equal((await createReleaseChecker({root:h.root,currentVersion}).check()).status,'disabled');
 assert.equal((await unpinned.verifySignedUpdate(h.file(filename),body,currentVersion)).available,false);
 const dir=path.join(h.root,'只含兩個附件');
 await mkdir(dir);
 for(const name of [filename,info])await copyFile(h.file(name),path.join(dir,name));
 success(h.verify({dir}));
 blocked(h.verify({dir,current:nextVersion}));
 blocked(h.verify({dir,version:'0.5.11'}));
 await writeFile(h.publicFile,publicPem(pair().publicKey));
 blocked(h.verify({dir}),/發行簽章核對失敗/);
});

test('作者端｜同一份清單經本機假站查詢、下載及核對，只交給測試替身',async t=>{
 const h=await fixture(t);
 const site=await fakeReleaseSite(h.root);
 t.after(()=>site.close());
 site.manifestBody=await h.finish();
 const checker=site.checker({verify:body=>verifyReleaseManifest(body,currentVersion,h.publicKey)});
 const download=site.downloader({publicKey:h.publicKey});
 const offer=await checker.check();
 assert.deepEqual(offer,{status:'available',message:'有新版',version:nextVersion,notes});
 assert.deepEqual(site.handed,[]);
 assert.deepEqual(site.paths,['/latest','/manifest']);
 const candidate=checker.candidate(offer.version);
 const phases=new Set();
 assert.deepEqual(await download.start(candidate,state=>phases.add(state.phase)),{version:nextVersion,completed:true});
 assert.deepEqual([...phases],['preparing','downloading','verifying','installing']);
 assert.deepEqual(site.paths,['/latest','/manifest','/setup']);
 assert.deepEqual(site.handed,[nextVersion]);
 assert.ok(!(await readdir(h.root)).includes('release-download'));
});

test('作者端｜假站改說明、改一個位元組都不交付，舊的暫存會清理',async t=>{
 const h=await fixture(t);
 const site=await fakeReleaseSite(h.root);
 t.after(()=>site.close());
 const body=await h.finish();
 const verify=manifest=>verifyReleaseManifest(manifest,currentVersion,h.publicKey);
 site.manifestBody=JSON.stringify({...JSON.parse(body),notes:'篡改'});
 const invalid=site.checker({verify});
 assert.equal((await invalid.check()).status,'unavailable');
 assert.equal(invalid.candidate(nextVersion),null);
 assert.deepEqual(site.paths,['/latest','/manifest']);
 const clean=path.join(h.root,'new-client');
 await mkdir(clean);
 site.manifestBody=body;
 const checker=site.checker({root:clean,verify});
 assert.equal((await checker.check()).status,'available');
 const download=site.downloader({root:clean,publicKey:h.publicKey});
 const bad=Buffer.from(setupBytes);
 bad[0]^=1;
 site.respond=(_req,res)=>res.end(bad);
 await assert.rejects(download.start(checker.candidate(nextVersion),()=>{}),/SHA-256 不符/);
 assert.deepEqual(site.handed,[]);
 assert.ok(!(await readdir(clean)).includes('release-download'));
});

test('作者端｜只收較新正式版，拒絕 D 專用包、改名的一般包與不符的建置紀錄',async t=>{
 const h=await fixture(t);
 for(const version of ['0.5.8',currentVersion,'v0.5.10','0.05.10','0.5.10-rc','0.5.10-D','../0.5.10']){
  blocked(h.prepare({version}),/正式版號/);
 }
 blocked(h.prepare({current:'0.5.100'}),/高於/);
 for(const record of [{layout:'independent-d-v1'},{driveSource:{file:'independent.cs'}},{driveSource:null},{layout:'unknown'}]){
  await h.saveBuild(record);
  blocked(h.prepare(),/不可使用一般發行通道/);
 }
 await h.saveBuild({version:currentVersion});
 blocked(h.prepare(),/建置版號/);
 for(const change of [{file:filename.replace('-Setup','-D-Setup')},{file:'../'+filename},{sha256:'0'.repeat(64)},
  {bytes:setupBytes.length-1},{limitBytes:2**31+1},{layout:'independent-d-v1'}]){
  await h.saveBuild({},change);
  blocked(h.prepare());
 }
 for(const bytes of [0,2**31,2**31+1]){
  await h.saveBuild({},{bytes});
  blocked(h.prepare(),/小於 2 GiB/);
 }
 await h.saveBuild();
 const raw=await readFile(h.file(h.build),'utf8');
 await writeFile(h.file(h.build),raw.replace('{','{"version":"0.0.0",'));
 blocked(h.prepare(),/建置紀錄/);
 await h.saveBuild();
 await writeFile(h.file(filename),'');
 blocked(h.prepare(),/檔案/);
 await rename(h.file(filename),h.file(filename.replace('-Setup','-D-Setup')));
 blocked(h.prepare(),/檔名完全相符/);
 assert.ok(!(await readdir(h.folder)).includes(draft));
 await h.noManifest();
});

test('作者端｜拒絕損壞文字與疑似機密，兩千個 Unicode 碼位完整傳給驗證器',async t=>{
 const h=await fixture(t);
 for(const value of [' ','字'.repeat(2001),'TEST_ONLY\u0000','TEST_ONLY\u202e','密碼：TEST_ONLY',
  'channel secret=TEST_ONLY','-----BEGIN TEST_ONLY',Buffer.from([0xc3,0x28]),Buffer.alloc(32769)]){
  await writeFile(h.file(h.notesFile),value);
  blocked(h.prepare());
 }
 const full='📸'.repeat(2000);
 await writeFile(h.file(h.notesFile),full);
 assert.equal(JSON.parse(await h.finish()).notes,full);
 await writeFile(h.file(info),' '.repeat(32769));
 blocked(h.verify());
});

test('作者端｜覆核後換說明、換檔連同建置紀錄、改清單均在輸出前停止',async t=>{
 const h=await fixture(t);
 const digest=await h.review();
 await writeFile(h.file(h.notesFile),'換掉說明');
 blocked(h.sign(digest),/審閱後/);
 await writeFile(h.file(h.notesFile),notes);
 const other=Buffer.from(setupBytes);
 other[1]^=1;
 await writeFile(h.file(filename),other);
 await h.saveBuild({},{sha256:sha256(other)});
 blocked(h.sign(digest),/審閱後/);
 await writeFile(h.file(filename),setupBytes);
 await h.saveBuild();
 blocked(h.sign('0'.repeat(64)),/審閱後/);
 await writeFile(h.file(draft),'\uFEFF'+await readFile(h.file(draft),'utf8'));
 blocked(h.sign(digest),/審閱後/);
 await writeFile(h.file(draft),'{}');
 blocked(h.sign(digest),/審閱後/);
 await h.noManifest();
});

test('作者端｜拒絕不符的金鑰、缺少管線、附件內公鑰與任意命令列選項，錯誤不回顯輸入',async t=>{
 const h=await fixture(t);
 const digest=await h.review();
 const args=h.args('sign',{review:digest});
 blocked(h.sign(digest,pair().privateKey),/不符/);
 blocked(h.sign(digest,null),/輸入格式/);
 blocked(h.cli([...args,'--private-key=CLI_CANARY']),/用法/);
 blocked(h.cli([...args,'--upload=CLI_CANARY']),/用法/);
 blocked(h.cli([...args,'--version=0.5.10']),/用法/);
 await copyFile(h.publicFile,h.file('untrusted.pem'));
 blocked(h.sign(digest,undefined,{key:h.file('untrusted.pem')}),/附件目錄/);
 await writeFile(h.publicFile,publicPem(generateKeyPairSync('ec',{namedCurve:'P-256'}).publicKey));
 blocked(h.sign(digest),/Ed25519/);
 await writeFile(h.publicFile,'TEST_ONLY');
 blocked(h.sign(digest),/SPKI/);
 await h.noManifest();
});

test('作者端｜輸出不覆蓋舊檔，已簽附件在獨立複驗時仍要防換檔和重複欄位',async t=>{
 const h=await fixture(t);
 const digest=await h.review();
 const original=await readFile(h.file(draft));
 blocked(h.prepare());
 assert.deepEqual(await readFile(h.file(draft)),original);
 success(h.sign(digest));
 const manifest=await readFile(h.file(info),'utf8');
 blocked(h.sign(digest),/已有/);
 assert.equal(await readFile(h.file(info),'utf8'),manifest);
 await writeFile(h.file(info),manifest.replace('{','{"notes":"replacement",'));
 blocked(h.verify(),/格式不正確/);
 await writeFile(h.file(info),manifest);
 const changed=Buffer.from(setupBytes);
 changed[1]^=1;
 await writeFile(h.file(filename),changed);
 blocked(h.verify(),/SHA-256 不符/);
 assert.ok(!(await readdir(h.folder)).some(name=>name.endsWith('.tmp')));
});
