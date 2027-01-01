import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createPublicKey} from 'node:crypto';
import {createReleaseUpdates} from '../../photo-inbox/desktop/release-updates.mjs';
import {createReleaseCheckerInternal,releaseAssetUrl} from '../../photo-inbox/installer/release-check-internal.mjs';
import {verifyReleaseManifest} from '../../photo-inbox/installer/client.mjs';
import {createReleaseDownload} from '../../photo-inbox/installer/release-download.mjs';
import {createLoginReleaseInstall} from '../../photo-inbox/installer/login-release-install.mjs';

if(process.argv[2])await backend(process.argv[2]);

async function backend(fixture){
 const {root,zip,manifest,key,hang,swap}=JSON.parse(await readFile(fixture,'utf8'));
 const currentVersion='1.0.0',kind='login',publicKey=createPublicKey(key);
 const {version,filename}=JSON.parse(manifest),tag='v'+version;
 const request=async url=>{
  if(url==='https://api.github.com/repos/rg147258/line-photo-inbox-app/releases/latest')
   return Response.json({draft:false,prerelease:false,tag_name:tag,assets:[{name:filename},{name:'login-release-manifest.json'}]});
  if(url===releaseAssetUrl(tag,'login-release-manifest.json',kind))return new Response(manifest);
  if(url===releaseAssetUrl(tag,filename,kind))return new Response(await readFile(zip));
  throw Error('UNEXPECTED_URL');
 };
 const checker=createReleaseCheckerInternal({root,currentVersion,kind,request,
  verify:value=>verifyReleaseManifest(value,currentVersion,publicKey,kind)});
 const install=createLoginReleaseInstall({root,currentVersion,publicKey,
  prepareStop:async()=>{
   await writeFile(path.join(root,'old-drained'),'收件已暫停，佇列已處理');
   return {resume(){void writeFile(path.join(root,'old-resumed'),'收件已恢復');}};
  },quit:()=>{if(!hang)setImmediate(()=>process.exit(0));}});
 const download=createReleaseDownload({kind,root,currentVersion,publicKey,request,...install,
  ...(swap?{install:async(file,update,info)=>{
   const bytes=await readFile(file);bytes[0]^=1;await writeFile(file,bytes);
   return install.install(file,update,info);
  }}:{})});
 const phases=[];
 const updates=createReleaseUpdates({checker,download,publish:value=>phases.push(value),onInstallError:error=>error.message});
 if((await updates.check()).status!=='available')throw Error('NO_OFFER');
 const result=await updates.start(version);
 if(swap){
  if(!phases.at(-1)?.progress?.message?.includes('SHA-256'))throw Error('SWAP_ACCEPTED');
 }else if(!result?.handedOff)throw Error(phases.at(-1)?.progress?.message??'NO_HANDOFF');
 if(hang)await new Promise(resolve=>setTimeout(resolve,3200));
}
