import {spawnSync} from 'node:child_process';
import {createHash,createPublicKey} from 'node:crypto';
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

function run(executable,args,message,{input}={}){
 const env={...process.env};
 delete env[secretName];
 delete env.GH_TOKEN;
 const result=spawnSync(executable,args,{
  cwd:project,input,env,timeout:15*60_000,maxBuffer:8*1024*1024,encoding:'utf8',windowsHide:true,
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

async function inspect(config,signed){
 const job=await releaseJob({...config,kind:'login'});
 const names=[config.filename,config.receipt,notesName,reviewName];
 if(signed)names.push(LOGIN_MANIFEST_NAME);
 requireThat(job.entries.length===names.length&&names.every(name=>job.entries.includes(name)),
  '發行產出清單不符，或已存在簽章檔。');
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
 const metadata={
  sha:config.sha,size:String(fields.size),package_sha256:fields.sha256,review_sha256:sha256(review),
  receipt_sha256:sha256(await smallFile(job.dir,config.receipt,64*1024)),
  notes_sha256:sha256(await smallFile(job.dir,notesName,MANIFEST_BYTES)),
 };
 if(signed)metadata.manifest_sha256=sha256(await smallFile(job.dir,LOGIN_MANIFEST_NAME,MANIFEST_BYTES));
 return metadata;
}

const handoffFields=['sha','size','package_sha256','review_sha256','receipt_sha256','notes_sha256'];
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
 const work=await mkdtemp(path.join(env.RUNNER_TEMP,'login-build-'));
 const bundle=path.join(work,'bundle');
 const serviceOutput=path.join(work,'service');
 const payload=path.join(work,'payload.zip');
 const setup=path.join(serviceOutput,releaseFilename(config.version));
 run('cmd.exe',['/d','/c','npm.cmd','ci','--ignore-scripts','--no-audit','--no-fund'],'安裝建置相依套件失敗。');
 testTotals(run('cmd.exe',['/d','/c','npm.cmd','test','--','--test-reporter=tap'],'Node 測試失敗。'));
 run(process.execPath,['node_modules/electron/install.js'],'準備 Electron 失敗。');
 run(process.execPath,['photo-inbox/installer/build.mjs','--version='+config.version,
  '--output='+serviceOutput,'--payload-output='+payload],'建置標準安裝包失敗。');
 run('pwsh',['-NoProfile','-NonInteractive','-File','tools/modes/build.ps1',
  '-Work',path.join(work,'modes'),'-Service',setup,'-Payload',payload,'-Bundle',bundle],'打包登入版失敗。');
 await mkdir(config.dir);
 for(const name of [config.filename,config.receipt])await copyFile(path.join(bundle,name),path.join(config.dir,name));
 await copyFile(sourceNotes,path.join(config.dir,notesName));
 await prepare(config,env);
}

async function prepare(config,env){
 releaseCommand('prepare',config);
 const metadata=await inspect(config,false);
 await outputs(env,metadata);
 const summary=[
  '## 登入版發行審閱','',
  '版本 '+config.current+' → '+config.version+'，模式 '+config.mode,
  '提交 '+metadata.sha,
  '更新包位元組 '+metadata.size,
  '更新包 SHA-256 '+metadata.package_sha256,
  '審閱檔 SHA-256 '+metadata.review_sha256,'',
 ].join('\n');
 console.log(summary);
 if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,summary);
}

function publishRelease({config,metadata,runGh}){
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

 const files=[config.filename,LOGIN_MANIFEST_NAME];
 try{
  runGh(['release','create',tag,'--repo','github.com/'+repo,'--draft','--target',config.sha,
   '--title',tag,'--notes-file',path.join(config.dir,notesName),...files.map(file=>path.join(config.dir,file))]);
  const drafts=releases();
  const [draft]=drafts;
  requireThat(drafts.length===1&&draft.tag_name===tag&&draft.draft===true&&draft.target_commitish===config.sha&&
   Number.isSafeInteger(draft.id)&&draft.id>0,'草稿狀態或目標提交不符。');
  requireThat(draft.assets?.length===files.length&&files.every((name,index)=>draft.assets.some(asset=>
   asset.name===name&&asset.state==='uploaded'&&
   asset.digest==='sha256:'+(index===0?metadata.package_sha256:metadata.manifest_sha256))),
  'GitHub 草稿附件未上傳完成，或 SHA-256 不符。');
  if(config.mode==='trial')return;
  // The create-ref endpoint rejects an existing tag atomically. Create it only after both uploads.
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

  const metadata=await inspect(config,phase!=='sign');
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
   publishRelease({config,metadata,runGh});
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
