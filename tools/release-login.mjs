import {spawnSync} from 'node:child_process';
import {createHash,createPublicKey} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {appendFile,copyFile,lstat,mkdir,mkdtemp,open,readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isReleaseVersion,RELEASE_PUBLIC_KEY,releaseFilename,versionBlockReason} from '../photo-inbox/installer/client.mjs';
import {LOGIN_MANIFEST_NAME,LOGIN_RELEASE_REPOSITORY,MANIFEST_BYTES} from '../photo-inbox/installer/release-check-internal.mjs';
import {prepareFields,releaseJob} from './release.mjs';
import {gh,githubApi,githubPages} from './release-github.mjs';

const project=path.resolve(import.meta.dirname,'..');
const releaseTool=path.join(project,'tools','release.mjs');
const notesName='release-notes.txt';
const reviewName='login-release-review.json';
const sumsName='SHA256SUMS.txt';
const bundledGuide='LINE拍照收件小幫手_教學.pdf';
const assetLimit=2*1024**3;
const secretName='LOGIN_RELEASE_PRIVATE_KEY';
const hex256=value=>typeof value==='string'&&value.length===64&&/^[a-f0-9]+$/.test(value);
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
class WorkflowError extends Error{}
function requireThat(condition,message){
 if(!condition)throw new WorkflowError(message);
}

export function releaseInputs(env){
 const {RELEASE_VERSION:version,RELEASE_CURRENT:current,RELEASE_MODE:mode,GITHUB_SHA:sha}=env;
 const validVersion=value=>isReleaseVersion(value)&&value.length<=96&&!/[^0-9.]/.test(value);
 requireThat(validVersion(version)&&validVersion(current)&&!versionBlockReason(version,current),'版號格式錯誤，或新版號未高於前一個正式版。');
 requireThat(mode==='trial'||mode==='official','發行模式錯誤。');
 requireThat(typeof sha==='string'&&sha.length===40&&/^[a-f0-9]+$/.test(sha),'提交 SHA 格式錯誤。');
 return {version,current,mode,sha,filename:releaseFilename(version,'login'),receipt:'login-build-'+version+'.json'};
}

function run(executable,args,message,{input,timeout=15*60_000,extraEnv}={}){
 const env={...process.env,...extraEnv};
 delete env[secretName];
 delete env.GH_TOKEN;
 const result=spawnSync(executable,args,{
  cwd:project,input,env,timeout,maxBuffer:8*1024*1024,encoding:'utf8',windowsHide:true,
  stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],
 });
 requireThat(result.status===0&&!result.error,message);
 return result.stdout;
}

function releaseCommand(command,config,options,args=[]){
 run(process.execPath,[releaseTool,command,'--kind=login','--dir='+config.dir,
  '--current='+config.current,'--version='+config.version,...args],
  'release.mjs '+command+' 失敗。',options);
}

async function smallFile(dir,name,limit){
 const file=await open(path.join(dir,name),'r');
 try{
  const before=await file.stat();
  requireThat(before.isFile()&&before.size>0&&before.size<=limit,'發行產出檔案大小或類型不符。');
  const content=Buffer.alloc(before.size+1);
  let length=0;
  while(length<content.length){
   const {bytesRead}=await file.read(content,length,content.length-length);
   if(bytesRead===0)break;
   length+=bytesRead;
  }
  requireThat(length===before.size,'讀取期間發行產出大小改變。');
  return content.subarray(0,length);
 }finally{await file.close();}
}

function buildAssetNames(config){
 return [config.filename,'LINEPhotoInbox-'+config.version+'-Windows-x64.zip',
  'Guide-'+config.version+'-zh-TW.pdf','Source-Notice-'+config.version+'.md'];
}

function checkFileList(job,config,signed){
 const names=[...buildAssetNames(config),sumsName,config.receipt,notesName,reviewName];
 if(signed)names.push(LOGIN_MANIFEST_NAME);
 for(const name of names)requireThat(job.entries.includes(name),'發行產出清單缺少 '+name+'。');
 requireThat(job.entries.length===names.length,'發行產出清單含有多餘檔案，或已存在簽章檔。');
 return names;
}

async function fileDigest(dir,name){
 const file=path.join(dir,name);
 const before=await lstat(file);
 requireThat(before.isFile()&&before.size>0&&before.size<assetLimit,'附件大小或類型不符 '+name+'。');
 const hash=createHash('sha256');
 let size=0;
 for await(const chunk of createReadStream(file)){
  size+=chunk.length;
  requireThat(size<=before.size,'核對期間附件大小改變 '+name+'。');
  hash.update(chunk);
 }
 requireThat(size===before.size,'核對期間附件大小改變 '+name+'。');
 return {size,digest:hash.digest('hex')};
}

async function inspect(config,signed,expectedSums){
 const job=await releaseJob({...config,kind:'login'});
 const names=checkFileList(job,config,signed);
 for(const name of names){
  requireThat((await lstat(path.join(job.dir,name))).isFile(),'發行產出必須是普通檔案。');
 }
 const zip=await open(job.installer,'r');
 try{
  const magic=Buffer.alloc(4);
  const {bytesRead}=await zip.read(magic,0,4,0);
  requireThat(bytesRead===4&&magic.readUInt32LE()===0x04034b50,'登入版更新包必須是 ZIP。');
 }finally{await zip.close();}
 const fields=await prepareFields(job).catch(()=>{throw new WorkflowError('更新包、建置紀錄或更新說明未通過核對。');});
 const review=await smallFile(job.dir,reviewName,MANIFEST_BYTES);
 requireThat(review.equals(Buffer.from(JSON.stringify(fields,null,2)+'\n')),'登入版審閱檔內容不符。');
 const sums=await smallFile(job.dir,sumsName,16*1024);
 const sumsDigest=sha256(sums);
 if(expectedSums!==undefined){
  requireThat(hex256(expectedSums)&&expectedSums===sumsDigest,'建置輸出核對失敗 SHA256SUMS.txt。');
 }
 const [login,windows,guide,notice]=buildAssetNames(config);
 const assets={[login]:fields.sha256};
 let fullSize;
 for(const name of [windows,guide,notice]){
  const file=await fileDigest(job.dir,name);
  assets[name]=file.digest;
  if(name===windows)fullSize=file.size;
 }
 const lines=sums.toString('utf8').split('\n');
 const expectedLines=checksumText(assets).split('\n');
 for(const [index,name] of buildAssetNames(config).entries()){
  requireThat(lines[index]===expectedLines[index],'附件 SHA-256 或清單項目不符 '+name+'。');
 }
 requireThat(sums.equals(Buffer.from(expectedLines.join('\n'))),'SHA256SUMS.txt 格式或項目數不符。');
 const notes=await smallFile(job.dir,notesName,MANIFEST_BYTES);
 const metadata={
  sha:config.sha,size:String(fields.size),package_sha256:fields.sha256,review_sha256:sha256(review),
  receipt_sha256:sha256(await smallFile(job.dir,config.receipt,64*1024)),
  notes_sha256:sha256(notes),sums_sha256:sumsDigest,
 };
 assets[sumsName]=sumsDigest;
 if(signed){
  metadata.manifest_sha256=sha256(await smallFile(job.dir,LOGIN_MANIFEST_NAME,MANIFEST_BYTES));
  assets[LOGIN_MANIFEST_NAME]=metadata.manifest_sha256;
 }
 return {metadata,assets,fullSize,notes};
}

function checksumText(assets){
 return Object.entries(assets).map(([name,digest])=>digest+'  '+name+'\n').join('');
}

const handoffFields=['sha','size','package_sha256','review_sha256','receipt_sha256','notes_sha256','sums_sha256'];
function matchBuild(config,env,metadata){
 requireThat(env.BUILD_SHA===config.sha,'建置與目前工作的提交不同。');
 for(const field of handoffFields){
  requireThat(metadata[field]===env['BUILD_'+field.toUpperCase()],'建置輸出核對失敗 '+field+'。');
 }
}

async function publicKeyFile(temp){
 requireThat(RELEASE_PUBLIC_KEY,'程式內建發行公鑰為空。');
 const key=createPublicKey(RELEASE_PUBLIC_KEY);
 requireThat(key.asymmetricKeyType==='ed25519','程式內建發行公鑰格式錯誤。');
 const folder=await mkdtemp(path.join(temp,'login-public-'));
 const file=path.join(folder,'public.pem');
 await writeFile(file,key.export({type:'spki',format:'pem'}),{flag:'wx'});
 return '--public-key='+file;
}

async function outputs(env,metadata){
 await appendFile(env.GITHUB_OUTPUT,Object.entries(metadata).map(([name,value])=>name+'='+value+'\n').join(''));
}

function testTotals(tap){
 const counts={};
 for(const field of ['tests','pass','fail','cancelled','skipped','todo']){
  const matches=[...tap.matchAll(new RegExp('^# '+field+' ([0-9]+)\\r?$','gm'))];
  requireThat(matches.length===1,'測試摘要不完整。');
  counts[field]=Number(matches[0][1]);
 }
 requireThat(counts.tests>0&&counts.pass===counts.tests&&
  [counts.fail,counts.cancelled,counts.skipped,counts.todo].every(value=>value===0),'測試未全數通過。');
 console.log('Node 測試全數通過 '+counts.pass+' 項。');
}

async function build(config,env){
 const sourceNotes=path.join(project,'docs','photo-inbox','release-notes',config.version+'.txt');
 requireThat((await lstat(sourceNotes).catch(()=>null))?.isFile(),'缺少此版的更新說明。');
 const noticeDir=path.join(project,'docs','photo-inbox','source-notice');
 const sourceNotice=config.version+'.md';
 requireThat((await lstat(path.join(noticeDir,sourceNotice)).catch(()=>null))?.isFile(),'缺少此版的 Source-Notice。');
 const notice=await smallFile(noticeDir,sourceNotice,64*1024);
 const work=await mkdtemp(path.join(env.RUNNER_TEMP,'login-build-'));
 const bundle=path.join(work,'bundle');
 const modes=path.join(work,'modes');
 const serviceOutput=path.join(work,'service');
 const payload=path.join(work,'payload.zip');
 const setup=path.join(serviceOutput,releaseFilename(config.version));
 const [loginName,windowsName,guideName,noticeName]=buildAssetNames(config);
 const windowsZip=path.join(work,windowsName);
 run('cmd.exe',['/d','/c','npm.cmd','ci','--ignore-scripts','--no-audit','--no-fund'],'安裝建置相依套件失敗。');
 testTotals(run('cmd.exe',['/d','/c','npm.cmd','test','--','--test-reporter=tap'],'Node 測試失敗。'));
 run(process.execPath,['node_modules/electron/install.js'],'準備 Electron 失敗。');
 run(process.execPath,['photo-inbox/installer/build.mjs','--version='+config.version,
  '--output='+serviceOutput,'--payload-output='+payload],'建置標準安裝包失敗。');
 run('pwsh',['-NoProfile','-NonInteractive','-File','tools/modes/build.ps1',
  '-Work',modes,'-Service',setup,'-Payload',payload,'-Bundle',bundle,'-WindowsZip',windowsZip],'打包或複驗登入版與完整包失敗。');
 const {readPackagedVersions,verifySourceNotice}=await import('./release-source-notice.mjs');
 try{
  const actual=await readPackagedVersions(modes,run);
  verifySourceNotice(notice,config.version,actual);
 }catch(error){
  if(error instanceof WorkflowError)throw error;
  throw new WorkflowError('Source-Notice 核對失敗。'+(error.code==='SOURCE_NOTICE'?error.message:'無法辨識隨附元件或套件。'));
 }
 await mkdir(config.dir);
 for(const name of [loginName,config.receipt])await copyFile(path.join(bundle,name),path.join(config.dir,name));
 await copyFile(windowsZip,path.join(config.dir,windowsName));
 await copyFile(path.join(bundle,bundledGuide),path.join(config.dir,guideName));
 await writeFile(path.join(config.dir,noticeName),notice,{flag:'wx'});
 const assets={};
 for(const name of buildAssetNames(config))assets[name]=(await fileDigest(config.dir,name)).digest;
 await writeFile(path.join(config.dir,sumsName),checksumText(assets),{flag:'wx'});
 await copyFile(sourceNotes,path.join(config.dir,notesName));
 await prepare(config,env);
}

async function prepare(config,env){
 releaseCommand('prepare',config);
 const {metadata,assets,fullSize}=await inspect(config,false);
 await outputs(env,metadata);
 const summary=[
  '## 登入版發行審閱','',
  '版本 '+config.current+' → '+config.version+'，模式 '+config.mode,
  '提交 '+metadata.sha,
  '更新包位元組 '+metadata.size,
  '更新包 SHA-256 '+metadata.package_sha256,
  '完整包位元組 '+fullSize,
  '完整包 SHA-256 '+assets[buildAssetNames(config)[1]],
  'SHA256SUMS.txt 摘要 '+metadata.sums_sha256,
  '審閱檔 SHA-256 '+metadata.review_sha256,'',
 ].join('\n');
 console.log(summary);
 if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,summary);
}

async function publishRelease({config,assets,notes,temp,runGh}){
 const repo=LOGIN_RELEASE_REPOSITORY;
 const root='repos/'+repo;
 const tag='v'+config.version;
 const ref='refs/tags/'+tag;
 for(const name of [tag,config.version]){
  const refs=githubApi(runGh,root+'/git/matching-refs/tags/'+name);
  requireThat(Array.isArray(refs)&&!refs.some(item=>item.ref==='refs/tags/'+name),'此版標籤已存在，或標籤清單無法核對。');
 }
 const releases=()=>githubPages(runGh,root+'/releases?per_page=100').flatMap(page=>{
  requireThat(Array.isArray(page),'發行清單無法核對。');
  return page.filter(item=>item.tag_name===tag||item.tag_name===config.version);
 });
 requireThat(releases().length===0,'此版發行已存在，包含草稿。');

 const [,windowsName]=buildAssetNames(config);
 const notesFolder=await mkdtemp(path.join(temp,'login-page-'));
 const notesFile=path.join(notesFolder,notesName);
 const guidance=[
  '### 下載指引','',
  '首次安裝或從 1.0.0 更新，請下載 `'+windowsName+'`，完整解壓縮後，用一般帳號開啟 `Choose.exe`。',
  '從 1.0.0 更新時，請選「登入後收件」→「更新登入版」。',
  '`'+config.filename+'` 是後台線上更新用，不用自己下載。','',
  '完整包 SHA-256　`'+assets[windowsName]+'`','',
 ].join('\n');
 await writeFile(notesFile,Buffer.concat([notes,Buffer.from('\n\n'+guidance)]),{flag:'wx'});
 const files=Object.keys(assets);
 try{
  runGh(['release','create',tag,'--repo','github.com/'+repo,'--draft','--target',config.sha,
   '--title',tag,'--notes-file',notesFile,...files.map(file=>path.join(config.dir,file))]);
  const drafts=releases();
  const [draft]=drafts;
  requireThat(drafts.length===1&&draft.tag_name===tag&&draft.draft===true&&draft.target_commitish===config.sha&&
   Number.isSafeInteger(draft.id)&&draft.id>0,'草稿狀態或目標提交不符。');
  requireThat(Array.isArray(draft.assets)&&draft.assets.length===files.length,'GitHub 草稿附件清單不符。');
  for(const name of files){
   const matches=draft.assets.filter(asset=>asset.name===name);
   requireThat(matches.length===1&&matches[0].state==='uploaded'&&matches[0].digest==='sha256:'+assets[name],
    'GitHub 草稿附件名稱、上傳狀態或 SHA-256 不符 '+name+'。');
  }
  if(config.mode==='trial')return;
  // The create-ref endpoint rejects an existing tag atomically.
  const created=githubApi(runGh,root+'/git/refs','--method','POST','-f','ref='+ref,'-f','sha='+config.sha);
  requireThat(created.ref===ref&&created.object?.type==='commit'&&created.object.sha===config.sha,'標籤目標提交不符。');
  const published=githubApi(runGh,root+'/releases/'+draft.id,'--method','PATCH','-F','draft=false','-f','make_latest=true');
  requireThat(published.id===draft.id&&published.tag_name===tag&&published.draft===false,'無法確認正式發行狀態。');
 }catch(error){
  const reason=error instanceof WorkflowError?error.message:'GitHub 寫入步驟失敗。';
  throw new WorkflowError(reason+' 請先核對 GitHub 草稿、附件和標籤，再決定是否重跑。');
 }
}

export async function runLoginRelease(phase,env,{runGh=gh}={}){
 const input=phase==='sign'?Buffer.from(env[secretName]??'','utf8'):undefined;
 delete env[secretName];
 try{
  requireThat(['build','prepare','sign','verify','publish'].includes(phase),'發行步驟錯誤。');
  const config=releaseInputs(env);
  requireThat(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REPOSITORY===LOGIN_RELEASE_REPOSITORY,'發行來源不符。');
  const buildPhase=phase==='build'||phase==='prepare';
  requireThat(buildPhase||env.GITHUB_REF==='refs/heads/main','簽章與發行限定 main。');
  requireThat(buildPhase||env.BUILD_SHA===config.sha,'建置與目前工作的提交不同。');
  const head=run('git',['rev-parse','--verify','HEAD'],'無法確認工作提交。').trim();
  requireThat(head===config.sha,'工作提交與觸發時的 SHA 不符。');
  requireThat(path.isAbsolute(env.RUNNER_TEMP??''),'缺少暫存資料夾。');
  config.dir=path.join(env.RUNNER_TEMP,'login-release');
  if(phase==='build')return await build(config,env);
  if(phase==='prepare')return await prepare(config,env);

  const {metadata,assets,notes}=await inspect(config,phase!=='sign',env.BUILD_SUMS_SHA256??null);
  matchBuild(config,env,metadata);
  const keyArg=await publicKeyFile(env.RUNNER_TEMP);
  if(phase==='sign'){
   requireThat(input.length>0&&input.length<=4096,'簽章密鑰為空或長度錯誤。');
   releaseCommand('sign',config,{input},[keyArg,'--review='+metadata.review_sha256]);
   console.log('簽章完成。');
   return;
  }
  releaseCommand('verify',config,undefined,[keyArg]);
  console.log('登入版簽章與更新包複驗通過。');
  if(phase==='verify')await outputs(env,{manifest_sha256:metadata.manifest_sha256});
  else{
   requireThat(hex256(env.SIGNED_MANIFEST_SHA256)&&metadata.manifest_sha256===env.SIGNED_MANIFEST_SHA256,
    '已簽章的資訊檔摘要不符。');
   await publishRelease({config,assets,notes,temp:env.RUNNER_TEMP,runGh});
   console.log(config.mode==='trial'?'已建立試跑草稿。':'正式版已公開。');
  }
 }finally{input?.fill(0);}
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{
 await runLoginRelease(process.argv[2],process.env);
}catch(error){
 console.error(error instanceof WorkflowError?error.message:'發行步驟失敗，請核對輸入檔案格式及 GitHub 作業狀態。');
 process.exitCode=1;
}
