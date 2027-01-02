import path from 'node:path';
import {desktopImages} from '../desktop/desktop-request.mjs';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {mkdir,readFile,writeFile,cp,readdir,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {writePayloadPackage} from './payload-version.mjs';
import {copyVerifiedLicenses,verifyPdfiumDistribution} from './verify-licenses.mjs';
import {includeProductFile,verifyExpandedPayload,pdfiumPayloadFiles,richMenuPayloadFiles} from './verify-payload.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const repo=path.resolve(here,'../..');
const argument=name=>process.argv.find(x=>x.startsWith(`--${name}=`))?.slice(name.length+3);
const version=argument('version')||JSON.parse(await readFile(path.join(repo,'package.json'),'utf8')).version;
if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('VERSION_INVALID');
const independent=process.argv.includes('--d-drive');
if(independent&&argument('native-source'))throw Error('D_PACKAGE_REQUIRES_CURRENT_SOURCE');
const layout=independent?'independent-d-v1':undefined;
const payloadPackageOutput=argument('payload-package-output');
if(payloadPackageOutput){
 const destination=path.resolve(payloadPackageOutput);await mkdir(path.dirname(destination),{recursive:true});
 await writePayloadPackage({source:path.join(repo,'package.json'),destination,version,layout});
 console.log(`BUILT_PAYLOAD_PACKAGE ${destination}`);process.exit(0);
}
if(process.platform!=='win32'||process.arch!=='x64')throw Error('WINDOWS_X64_REQUIRED');
const output=path.resolve(argument('output')||path.join(repo,'verification','installer-build'));
const nativeSource=path.resolve(argument('native-source')||path.join(here,'native.cs'));
const tutorialName='LINE拍照收件小幫手_教學.pdf';
const tutorialPdf=path.join(repo,'docs','photo-inbox','tutorial',tutorialName);
const maxInstallerBytes=2*1024**3;
await mkdir(output,{recursive:true});
const workspace=await import('node:fs/promises').then(fs=>fs.mkdtemp(path.join(os.tmpdir(),'lpi-build-')));
const payload=path.join(workspace,'payload');await mkdir(payload);
const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const nativeText=await readFile(nativeSource,'utf8');
const source=path.join(workspace,'native.cs');await writeFile(source,nativeText.replaceAll('@VERSION@',version));
const driveSource=path.join(here,'independent.cs');
const compile=independent?[source,driveSource,'/define:D_DRIVE']:[source];
const icon=path.join(repo,'photo-inbox','assets','app.ico');
const baseResources=[`/win32icon:${icon}`,`/resource:${icon},app.ico`];
let tutorialResource=tutorialPdf,tutorialAlias='line-tutorial.pdf';
if(nativeText.includes('line-tutorial-pending.txt')){tutorialResource=path.join(workspace,'legacy-line-tutorial.txt');tutorialAlias='line-tutorial-pending.txt';await writeFile(tutorialResource,'歷史基準版教學佔位資源；僅供舊版安裝流程回歸驗證。','utf8');}
const installerResources=[...baseResources,`/resource:${path.join(here,'使用前須知.txt')},before-use.txt`,`/resource:${tutorialResource},${tutorialAlias}`];
// 僅新版精靈內嵌 PNG。舊版回歸、ServiceHost 和壓縮工具不需這些資源。
if(nativeText.includes('flower.png')){
 const {watercolorResources}=await import('./watercolor.mjs');
 await watercolorResources(repo,workspace,installerResources);
}
const refs=['System.dll','System.Core.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Security.dll','System.ServiceProcess.dll','System.Web.Extensions.dll','System.IO.Compression.dll','System.IO.Compression.FileSystem.dll','Microsoft.CSharp.dll'];
function run(executable,args){return new Promise((resolve,reject)=>{const p=spawn(executable,args,{windowsHide:true,stdio:'inherit',shell:false});p.once('error',reject);p.once('exit',c=>c===0?resolve():reject(Error(`BUILD_CHILD_FAILED_${c}`)));});}
const helper=path.join(payload,'ServiceHost.exe');
const base=['/nologo','/platform:x64',...refs.map(r=>`/reference:${r}`)];
// The build helper has no elevation manifest. It is only used for ZIP IO during build.
const zipper=path.join(workspace,'zipper.exe');await run(csc,[...base,...baseResources,'/target:exe',`/out:${zipper}`,source]);
await run(csc,[...base,...baseResources,'/target:winexe',`/win32manifest:${path.join(here,'administrator.manifest')}`,`/out:${helper}`,...compile]);
const cache=path.join(os.tmpdir(),'line-photo-inbox-download-cache');await mkdir(cache,{recursive:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function download(url,file,sha){
 let bytes;try{bytes=await readFile(file);}catch{}
 if(!bytes||hash(bytes)!==sha){const response=await fetch(url);if(!response.ok)throw Error('OFFICIAL_DOWNLOAD_FAILED');bytes=Buffer.from(await response.arrayBuffer());if(hash(bytes)!==sha)throw Error('OFFICIAL_DOWNLOAD_HASH_MISMATCH');await writeFile(file,bytes);}
 return bytes;
}
const nodeVersion='24.21.0',nodeName=`node-v${nodeVersion}-win-x64.zip`,nodeBase=`https://nodejs.org/dist/v${nodeVersion}/`;
const sumsResponse=await fetch(nodeBase+'SHASUMS256.txt');if(!sumsResponse.ok)throw Error('NODE_MANIFEST_UNAVAILABLE');
const sums=await sumsResponse.text(),nodeSha=sums.split(/\r?\n/).find(l=>l.trim().endsWith(' '+nodeName))?.split(/\s+/)[0];
if(!/^[a-f0-9]{64}$/.test(nodeSha||''))throw Error('NODE_DIGEST_MISSING');
const nodeZip=path.join(cache,nodeName);await download(nodeBase+nodeName,nodeZip,nodeSha);
const unpack=path.join(workspace,'node');await run(zipper,['--unzip',nodeZip,unpack]);await cp(path.join(unpack,`node-v${nodeVersion}-win-x64`,'node.exe'),path.join(payload,'node.exe'));
// Pinned official Cloudflare release digest from the GitHub release asset metadata.
const cloudVersion='2026.11.2',cloudSha='555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113';
const cloudUrl=`https://github.com/cloudflare/cloudflared/releases/download/${cloudVersion}/cloudflared-windows-amd64.exe`;
const cloudFile=path.join(cache,`cloudflared-${cloudVersion}.exe`);await download(cloudUrl,cloudFile,cloudSha);await cp(cloudFile,path.join(payload,'cloudflared.exe'));
await cp(path.join(repo,'node_modules','electron','dist'),path.join(payload,'electron'),{recursive:true});
const app=path.join(payload,'app');await mkdir(app);
const sourceRoot=path.join(repo,'photo-inbox');
await cp(path.join(repo,'photo-inbox'),path.join(app,'photo-inbox'),{
 recursive:true,filter:file=>includeProductFile(path.relative(sourceRoot,file))
});
await writePayloadPackage({source:path.join(repo,'package.json'),destination:path.join(app,'package.json'),version,layout});
const lock=JSON.parse(await readFile(path.join(repo,'package-lock.json'),'utf8'));
// 以安裝包實際寫入的產品資訊核對授權，保留各安裝模式的版本欄位。
const product=JSON.parse(await readFile(path.join(app,'package.json'),'utf8'));
await copyVerifiedLicenses({repo,payload,product,lock,nodeVersion,cloudVersion});
await verifyPdfiumDistribution({app:repo,product,lock});
await cp(path.join(repo,'THIRD-PARTY.md'),path.join(payload,'THIRD-PARTY.md'));
for(const [relative,meta] of Object.entries(lock.packages)){
 if(!relative.startsWith('node_modules/')||meta.dev)continue;
 const src=path.join(repo,relative);try{await stat(src);}catch{if(meta.optional)continue;throw Error('DEPENDENCY_MISSING');}
 await cp(src,path.join(app,relative),{recursive:true});
}
await cp(path.join(here,'使用前須知.txt'),path.join(payload,'使用前須知.txt'));
await cp(tutorialPdf,path.join(payload,tutorialName));
const provenance={version,nativeSource:{file:path.basename(nativeSource),sha256:hash(await readFile(nativeSource))},node:{version:nodeVersion,url:nodeBase+nodeName,sha256:nodeSha},cloudflared:{version:cloudVersion,url:cloudUrl,sha256:cloudSha},electron:{version:JSON.parse(await readFile(path.join(repo,'node_modules','electron','package.json'),'utf8')).version,source:'npm package-lock.json integrity + installed Electron distribution'}};
if(independent)Object.assign(provenance,{layout,driveSource:{file:'independent.cs',sha256:hash(await readFile(driveSource))}});
await writeFile(path.join(payload,'build-provenance.json'),JSON.stringify(provenance,null,2));
const manifest={};async function walk(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())await walk(full);else manifest[path.relative(payload,full)]=hash(await readFile(full));}}await walk(payload);
// 圖片由上方遞迴複製，封裝前核對雜湊清單。
for(const name of desktopImages){
 const asset=path.join('app','photo-inbox','assets',name);
 if(!manifest[asset])throw Error('缺少介面素材 '+asset);
}
await writeFile(path.join(payload,'payload-sha256.json'),JSON.stringify(manifest));
const archive=path.join(workspace,'payload.zip');await run(zipper,['--zip',payload,archive]);
// Verify the exact ZIP to embed, before compiling either installer.
const expanded=path.join(workspace,'expanded');
await run(zipper,['--unzip',archive,expanded]);
const verified=await verifyExpandedPayload({source:sourceRoot,expanded,manifest,required:[
 'ServiceHost.exe','node.exe','cloudflared.exe','electron/electron.exe','electron/LICENSE','electron/LICENSES.chromium.html',
 'LICENSE','LICENSE-SCOPE.md','third-party/node-v'+nodeVersion+'-LICENSE.txt','third-party/cloudflared-'+cloudVersion+'-LICENSE.txt',
 'app/package.json','build-provenance.json','THIRD-PARTY.md','使用前須知.txt',tutorialName,...pdfiumPayloadFiles,...richMenuPayloadFiles,
 ...['core.mjs','service.mjs','version.mjs','naming.mjs','watermark.mjs','desktop/main.mjs','desktop/ui.js',
     'installer/runtime.mjs','installer/independent.mjs','installer/client.mjs','installer/release-check.mjs',
     'installer/release-download.mjs','installer/release-install.mjs'].map(name=>'app/photo-inbox/'+name)
]});
await verifyPdfiumDistribution({app:path.join(expanded,'app'),product,lock});
console.log('VERIFIED_PAYLOAD',verified);
const buildVersion=independent?version+'-D':version;
const exe=path.join(output,`LINEPhotoInbox-${buildVersion}-Setup.exe`);
await run(csc,[...base,...installerResources,'/target:winexe',`/win32manifest:${path.join(here,'administrator.manifest')}`,`/resource:${archive},payload.zip`,`/out:${exe}`,...compile]);
const installerBytes=(await stat(exe)).size;if(installerBytes>maxInstallerBytes)throw Error(`INSTALLER_SIZE_LIMIT_EXCEEDED_${installerBytes}`);
await writeFile(path.join(output,`build-${buildVersion}.json`),JSON.stringify({...provenance,tutorial:{file:tutorialName,sha256:hash(await readFile(tutorialPdf)),bytes:(await stat(tutorialPdf)).size},installer:{file:path.basename(exe),sha256:hash(await readFile(exe)),bytes:installerBytes,limitBytes:maxInstallerBytes}},null,2));
const payloadOutput=argument('payload-output');
if(payloadOutput)await cp(archive,path.resolve(payloadOutput),{force:false,errorOnExist:true});
console.log(`BUILT ${path.basename(exe)}`);
