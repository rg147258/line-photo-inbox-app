import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,createPrivateKey,createPublicKey} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {verifySignedUpdate} from '../photo-inbox/installer/client.mjs';
import {copyReleaseTools} from './fixtures/release-tools.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const version='1.10.0',current='1.0.0',filename=`LINEPhotoInbox-${version}-Login.zip`;
const privateName='login-release-private.pem',publicName='login-release-public.pem',manifest='login-release-manifest.json';
const ask=(...values)=>async(_label,secret)=>secret?Buffer.from(values.shift(),'utf8'):values.shift();

async function fixture(){
 const location=await mkdtemp(path.join(tmpdir(),'lpi60-keys-'));
 const project=path.join(location,'project');
 const command=await copyReleaseTools(project,{extra:['tools/release-key.mjs']});
 const legacy=await import(pathToFileURL(path.join(project,'tools','release-key.mjs')).href);
 const folder=path.join(location,'attachments');
 await mkdir(folder);
 const file=path.join(folder,filename),bytes=Buffer.from('signed synthetic fixture');
 await writeFile(file,bytes);
 await writeFile(path.join(folder,`login-build-${version}.json`),JSON.stringify({kind:'login',version,filename,size:bytes.length,sha256:digest(bytes),expandedBytes:123,entries:7}));
 await writeFile(path.join(folder,'release-notes.txt'),'保留設定與照片。\n');
 return {location,folder,file,project,command,legacy};
}

test('中文金鑰工具隱藏密碼、加密私鑰、同名不覆蓋、拒絕專案內和錯誤檔案',async()=>{
 const h=await fixture();
 const {generateLoginKey,signLoginKey}=h.legacy;
 const password='TEST_ONLY_密語_3931',output=[];
 const report=value=>output.push(value);
 await assert.rejects(generateLoginKey({ask:ask(h.project),output:report}),/專案外/);
 await assert.rejects(generateLoginKey({ask:ask(h.location,password,'TEST_ONLY_另一組密語'),output:report}),/不同/);
 await generateLoginKey({ask:ask(h.location,password,password),output:report});
 const secret=path.join(h.location,privateName),publicFile=path.join(h.location,publicName);
 const encrypted=await readFile(secret,'utf8');
 assert.match(encrypted,/^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
 assert.throws(()=>createPrivateKey({key:encrypted,passphrase:'錯密碼'}));
 const key=createPublicKey(await readFile(publicFile));
 assert.ok(createPublicKey(createPrivateKey({key:encrypted,passphrase:password})).equals(key));
 assert.match(output.join('\n'),new RegExp(digest(key.export({format:'der',type:'spki'}))));
 await assert.rejects(generateLoginKey({ask:ask(h.location),output:report}),/不|保留/);
 assert.equal(await readFile(secret,'utf8'),encrypted);
 await assert.rejects(signLoginKey({ask:ask(publicFile),output:report}),/私鑰檔/);
 await assert.rejects(signLoginKey({ask:ask(secret,h.folder,current,'錯密碼'),output:report}),/密碼不正確/);
 await assert.rejects(signLoginKey({ask:ask(secret,h.folder,current,password,'取消'),output:report}),/已取消/);
 assert.ok(!(await readdir(h.folder)).includes(manifest));
 await signLoginKey({ask:ask(secret,h.folder,current,password,'確認'),output:report});
 const signed=await readFile(path.join(h.folder,manifest),'utf8');
 assert.equal((await verifySignedUpdate(h.file,signed,current,key,'login')).available,true);
 const log=output.join('\n');
 assert.match(log,/1\.10\.0[\s\S]*Login\.zip[\s\S]*大小[\s\S]*SHA-256[\s\S]*保留設定與照片/);
 assert.doesNotMatch(log,/TEST_ONLY|BEGIN|PRIVATE KEY/);
 assert.ok(!log.includes(encrypted.split('\n')[1]));
});

test('release.mjs 的 prepare、sign、verify 支援獨立的登入版資訊檔',async()=>{
 const h=await fixture();
 const {generateLoginKey}=h.legacy;
 const password='TEST_ONLY_本機密碼_0123';
 await generateLoginKey({ask:ask(h.location,password,password),output:()=>{}});
 const publicFile=path.join(h.location,publicName);
 const common=['--kind=login',`--dir=${h.folder}`,`--current=${current}`,`--version=${version}`];
 const keyArg=`--public-key=${publicFile}`;
 const run=(command,args,input)=>{
  const result=spawnSync(process.execPath,[h.command,command,...common,...args],{input,encoding:'utf8',timeout:12000,windowsHide:true});
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,/BEGIN|PRIVATE KEY|TEST_ONLY/);
 };
 run('prepare',[]);
 const review=digest(await readFile(path.join(h.folder,'login-release-review.json')));
 const key=createPrivateKey({key:await readFile(path.join(h.location,privateName)),passphrase:password});
 const input=key.export({type:'pkcs8',format:'der'});
 const pem=Buffer.from('-----BEGIN PRIVATE KEY-----\n'+input.toString('base64')+'\n-----END PRIVATE KEY-----\n');
 try{run('sign',[keyArg,`--review=${review}`],pem);}
 finally{pem.fill(0);input.fill(0);}
 run('verify',[keyArg]);
 assert.deepEqual((await readdir(h.folder)).filter(name=>name.endsWith('manifest.json')),[manifest]);
});
