// 只供作者使用。此工具位於安裝包收錄範圍外，不得匯入後台。
import {createHash,createPrivateKey,createPublicKey,randomUUID,sign} from 'node:crypto';
import {link,lstat,open,readdir,realpath,unlink} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {
 isReleaseVersion,MAX_UPDATE_BYTES,RELEASE_PUBLIC_KEY,UpdateVerificationError,versionBlockReason,verifySignedUpdate,
 releaseFilename,releaseFields,MAX_LOGIN_EXPANDED_BYTES,MAX_LOGIN_ENTRIES,
} from '../photo-inbox/installer/client.mjs';
import {LOGIN_MANIFEST_NAME,MANIFEST_BYTES,MANIFEST_NAME,NOTES_LENGTH} from '../photo-inbox/installer/release-check-internal.mjs';

const reviewFile='release-review.json';
const notesFile='release-notes.txt';
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const pretty=value=>JSON.stringify(value,null,2)+'\n';
const maxKeyBytes=4096;
const usage='用法請見 docs/photo-inbox/RELEASE-CHECK.md。只接受 prepare、sign 或 verify 和指定選項。登入版加 --kind=login。';
export class ReleaseError extends Error{}
function requireThat(condition,message){
 if(!condition)throw new ReleaseError(message);
}

function argumentsFor([command,...args]){
 requireThat(['prepare','sign','verify'].includes(command),usage);
 const names=['dir','current','version'];
 if(command!=='prepare')names.push('public-key');
 if(command==='sign')names.push('review');
 const options=Object.fromEntries([...names,'kind'].map(name=>[name,{type:'string'}]));
 let values;
 try{({values}=parseArgs({args,options,strict:true}));}
 catch{throw new ReleaseError(usage);}
 if(values.kind!==undefined)names.push('kind');
 requireThat(args.length===names.length&&names.every(name=>values[name]&&args.includes('--'+name+'='+values[name]))&&
  [undefined,'service','login'].includes(values.kind),usage);
 const {current,version,dir,review}=values;
 requireThat(isReleaseVersion(current)&&isReleaseVersion(version),'請填前一個正式版號與這次的三段正式版號。');
 requireThat(!versionBlockReason(version,current),'新版必須高於前一個正式版號。');
 if(command==='sign')requireThat(/^[a-f0-9]{64}$/.test(review),'請提供已審閱的清單摘要。');
 return {command,current,version,dir,review,publicFile:values['public-key'],kind:values.kind??'service'};
}

async function regularFile(filename,limit){
 const info=await lstat(filename);
 requireThat(info.isFile()&&info.size>0&&info.size<=limit,'檔案為空、過大或不是一般檔案。');
 const file=await open(filename,'r');
 try{
  const actual=await file.stat();
  requireThat(actual.isFile()&&info.dev===actual.dev&&info.ino===actual.ino&&info.size===actual.size,'檔案已變更。');
  return {file,size:info.size};
 }catch(error){await file.close();throw error;}
}

async function readText(filename,limit){
 const {file,size}=await regularFile(filename,limit);
 try{
  const bytes=Buffer.alloc(size+1);
  let n=0;
  while(n<bytes.length){
   const {bytesRead}=await file.read(bytes,n,bytes.length-n);
   if(!bytesRead)break;
   n+=bytesRead;
  }
  requireThat(n===size,'讀取時檔案大小改變。');
  // 保留 BOM 供逐位元組比對，只有更新說明可在產生清單前去掉首尾空白。
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,size));
 }finally{await file.close();}
}

async function hashSetup(installer){
 // 後台上限 2 GiB，GitHub 的單一附件須嚴格小於 2 GiB。
 const {file,size}=await regularFile(installer,MAX_UPDATE_BYTES-1);
 try{
  const hash=createHash('sha256');
  let bytes=0;
  for await(const chunk of file.createReadStream({autoClose:false})){
   bytes+=chunk.length;
   requireThat(bytes<=size,'安裝檔讀取期間變大。');
   hash.update(chunk);
  }
  requireThat(bytes===size,'安裝檔讀取不完整。');
  return {size,sha256:hash.digest('hex')};
 }finally{await file.close();}
}

function validateNotes(notes){
 requireThat(notes.trim()&&Array.from(notes).length<=NOTES_LENGTH&&notes.isWellFormed()&&
  !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(notes),
  '請用 UTF-8 填寫 1 到 2,000 字的白話更新說明。');
 requireThat(!/-----BEGIN |github_pat_|gh[pousr]_|(?:access[_ -]?token|channel[_ -]?secret|password|authorization|私鑰|密碼)\s*[:=：]/iu.test(notes),
  '更新說明可能含有憑證，請停止並檢查。');
}

export async function prepareFields({dir,version,filename,installer,entries,kind}){
 const login=kind==='login';
 const buildName=(login?'login-build-':'build-')+version+'.json';
 requireThat(entries.includes(buildName)&&entries.includes(notesFile),'缺少同版本建置紀錄或更新說明。');
 const text=await readText(path.join(dir,buildName),64*1024);
 const build=JSON.parse(text);
 // 只讀 build.mjs 寫出的 JSON，拒絕重複欄位被 JSON.parse 靜默取代。
 const normalized=text.replaceAll('\r\n','\n').trim();
 requireThat(normalized===JSON.stringify(build,null,2)||normalized===JSON.stringify(build),'建置紀錄不是原始輸出格式。');
 const data=login?{...build,file:build?.filename,bytes:build?.size,limitBytes:MAX_UPDATE_BYTES}:build?.installer;
 requireThat(build?.version===version&&data?.file===filename&&data.limitBytes===MAX_UPDATE_BYTES,'建置版號、安裝檔名或大小上限不符。');
 if(login)requireThat(Object.keys(build).length===7&&build.kind==='login'&&version.length<=96&&
  Number.isSafeInteger(build.expandedBytes)&&build.expandedBytes>=1&&build.expandedBytes<=MAX_LOGIN_EXPANDED_BYTES&&
  Number.isSafeInteger(build.entries)&&build.entries>=1&&build.entries<=MAX_LOGIN_ENTRIES,'登入版建置紀錄或解壓空間不符。');
 // #44 獨立版不走一般通道，改檔名也不能簽。
 requireThat(![build,data].some(item=>Object.hasOwn(item,'layout')||Object.hasOwn(item,'driveSource')),
  'D 槽獨立版或未知安裝模式不可使用一般發行通道。');
 requireThat(Number.isSafeInteger(data.bytes)&&data.bytes>0&&data.bytes<MAX_UPDATE_BYTES,
  '一般版附件必須大於零且小於 2 GiB。');
 const notes=(await readText(path.join(dir,notesFile),MANIFEST_BYTES)).replaceAll('\r\n','\n').trim();
 validateNotes(notes);
 const {size,sha256}=await hashSetup(installer);
 requireThat(data.bytes===size&&data.sha256===sha256,'安裝檔大小或 SHA-256 與建置紀錄不符。');
 return releaseFields({version,filename,size,sha256,notes,expandedBytes:build.expandedBytes,entries:build.entries},kind);
}

function isInside(root,filename){
 const relative=path.relative(root,filename);
 return relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
}

export function localPath(value){
 const file=path.resolve(value);
 requireThat(!/^[/\\]{2}/.test(file)&&!file.slice(path.parse(file).root.length).includes(':'),'請使用本機一般路徑。');
 return file;
}

export async function outsideProject(value){
 const file=localPath(value);
 const project=await realpath(path.resolve(import.meta.dirname,'..'));
 const resolved=await realpath(file);
 requireThat(!isInside(project,resolved),'請在專案外的獨立資料夾操作。');
 return resolved;
}

async function trustedKey({publicFile,dir}){
 const file=localPath(publicFile);
 requireThat(!isInside(dir,await realpath(file)),'請另外提供可信任的公開金鑰，不能取自附件目錄。');
 const pem=await readText(file,maxKeyBytes);
 requireThat(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(pem),
  '請提供獨立的 SPKI 公開金鑰檔。');
 const key=createPublicKey(pem);
 requireThat(key.asymmetricKeyType==='ed25519','發行公鑰須使用 Ed25519。');
 requireEmbeddedKey(key);
 return key;
}
export function requireEmbeddedKey(key){
 if(RELEASE_PUBLIC_KEY)requireThat(key.equals(createPublicKey(RELEASE_PUBLIC_KEY)),'選到的金鑰與程式內建的發行公鑰不符。');
}

// 只在輸入與覆核都通過後讀取一次。本機管線不經命令列、環境變數或日誌。
async function signingKey(publicKey){
 requireThat(!process.stdin.isTTY,'禁止在終端機輸入私鑰。請使用本機安全管線。');
 const bytes=Buffer.alloc(maxKeyBytes);
 let length=0;
 try{
  for await(const chunk of process.stdin){
   try{
    requireThat(length+chunk.length<=maxKeyBytes,'簽章輸入過長。');
    length+=chunk.copy(bytes,length);
   }finally{chunk.fill(0);}
  }
  const pem=bytes.subarray(0,length);
  const label='PRIVATE KEY';
  const begin='-----BEGIN '+label+'-----',end='-----END '+label+'-----';
  const trailer=pem.subarray(pem.indexOf(end)+end.length);
  requireThat(pem.indexOf(begin)===0&&pem.lastIndexOf(begin)===0&&pem.includes(end)&&
   (!trailer.length||trailer.equals(Buffer.from('\n'))||trailer.equals(Buffer.from('\r\n'))),
   '請檢查簽章輸入格式。');
  const key=createPrivateKey({key:pem,format:'pem'});
  requireThat(key.asymmetricKeyType==='ed25519'&&createPublicKey(key).equals(publicKey),'簽章金鑰與信任的公鑰不符。');
  return key;
 }finally{bytes.fill(0);}
}

// 先完整寫入同一目錄的專用暫存檔。link 不會取代現有名稱，競爭建立也只允許一份成功。
export async function publishFile(dir,name,content){
 const temp=path.join(dir,'.release-'+randomUUID()+'.tmp');
 const file=await open(temp,'wx',0o600);
 try{
  try{await file.writeFile(content,'utf8');await file.sync();}
  finally{await file.close();}
  await link(temp,path.join(dir,name));
 }finally{await unlink(temp);}
}

async function verifyPair({installer,current,version,kind},body,key){
 requireThat(Buffer.byteLength(body)<=MANIFEST_BYTES,'更新資訊檔超過 32 KiB。');
 let checked;
 try{checked=await verifySignedUpdate(installer,body,current,key,kind);}
 catch(error){
  if(!(error instanceof UpdateVerificationError))throw error;
  // 後台訊息的結尾描述收件狀態，離線工具只能證明這兩個檔案的情形。
  throw new ReleaseError(error.message.split('，目前仍是')[0]+'。請停止發行。');
 }
 requireThat(checked.available&&checked.version===version&&checked.size<MAX_UPDATE_BYTES,'附件版號或大小不符合正式發行規則。');
 validateNotes(checked.notes);
 return checked;
}

export async function releaseJob(options){
 const {version,kind}=options;
 requireThat(isReleaseVersion(version)&&isReleaseVersion(options.current)&&!versionBlockReason(version,options.current),'請填正確的正式版號，新版必須高於前一版。');
 const folder=localPath(options.dir);
 requireThat((await lstat(folder)).isDirectory(),'請使用本機專用資料夾。');
 const dir=await outsideProject(folder);
 const filename=releaseFilename(version,kind);
 const entries=await readdir(dir);
 requireThat(entries.includes(filename),kind==='login'?'找不到檔名完全相符的登入版更新包。':'找不到檔名完全相符的一般版安裝檔。');
 const manifestName=kind==='login'?LOGIN_MANIFEST_NAME:MANIFEST_NAME;
 return {...options,dir,entries,filename,installer:path.join(dir,filename),manifestName};
}

export async function signReviewed(job,fields,key,secret){
 const latest=await prepareFields(job);
 requireThat(pretty(latest)===pretty(fields),'審閱後內容變更，請重新核對。');
 const signature=sign(null,Buffer.from(JSON.stringify(fields),'utf8'),secret).toString('base64');
 const body=pretty({...fields,signature});
 await verifyPair(job,body,key);
 await publishFile(job.dir,job.manifestName,body);
}

async function run(){
 const job=await releaseJob(argumentsFor(process.argv.slice(2)));
 const {dir,entries,filename,manifestName,kind,command}=job;
 const reviewName=kind==='login'?'login-'+reviewFile:reviewFile;
 const manifest=path.join(dir,manifestName);
 if(command==='verify'){
  requireThat(entries.includes(manifestName),'缺少正式更新資訊檔。');
  const body=await readText(manifest,MANIFEST_BYTES);
  const verified=await verifyPair(job,body,await trustedKey(job));
  console.log('附件核對通過',verified.filename,verified.size,verified.sha256);
  return;
 }
 requireThat(!entries.includes(manifestName),'已有更新資訊檔。請改用新的資料夾。');
 const fields=await prepareFields(job);
 const review=pretty(fields);
 const digest=sha256(review);
 if(command==='prepare'){
  await publishFile(dir,reviewName,review);
  console.log('請核對',reviewName,'與原始建置結果。清單 SHA-256',digest);
  return;
 }
 requireThat(entries.includes(reviewName)&&digest===job.review&&
  await readText(path.join(dir,reviewName),MANIFEST_BYTES)===review,'審閱後內容變更，請重新核對。');
 const key=await trustedKey(job);
 const secret=await signingKey(key);
 await signReviewed(job,fields,key,secret);
 console.log('已離線簽署並核對',manifestName,filename);
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{await run();}
catch(error){
 // 不轉印例外、參數、更新文字、檔案路徑或 OpenSSL 診斷。
 const fileError={EEXIST:'已有同名檔案，請保留原檔並使用新的資料夾。',ENOENT:'找不到指定的檔案或資料夾。',
  ENOSPC:'磁碟空間不足。',EACCES:'無法存取檔案，請檢查來源與輸出位置。'}[error.code];
 console.error(error instanceof ReleaseError?error.message:fileError??'未完成。請核對檔案、UTF-8 編碼、簽章與輸出位置，不要發布。');
 process.exitCode=1;
}
