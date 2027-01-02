import {lstat,readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {LOGIN_RELEASE_REPOSITORY} from '../photo-inbox/installer/release-check-internal.mjs';

function check(condition,message){
 if(!condition)throw Object.assign(new Error(message),{code:'SOURCE_NOTICE'});
}

const versionPattern=/^[0-9]+(?:\.[0-9]+){2,3}(?:[-+][A-Za-z0-9.+-]+)?$/;

async function packagesIn(root){
 const packages=new Map();
 async function visitModules(directory){
  for(const entry of await readdir(directory,{withFileTypes:true})){
   check(entry.isDirectory(),'隨附套件目錄含有非套件項目。');
   if(entry.name.startsWith('@')){
    const scope=path.join(directory,entry.name);
    for(const name of await readdir(scope))await visitPackage(scope,entry.name+'/'+name,name);
   }else await visitPackage(directory,entry.name,entry.name);
  }
 }
 async function visitPackage(directory,name,leaf){
  const folder=path.join(directory,leaf);
  const manifest=path.join(folder,'package.json');
  check((await lstat(folder)).isDirectory()&&(await lstat(manifest)).isFile(),'無法辨識隨附套件 '+name+'。');
  const info=JSON.parse(await readFile(manifest,'utf8'));
  check(info.name===name&&typeof info.version==='string'&&versionPattern.test(info.version),
   '隨附套件名稱或版號無法辨識 '+name+'。');
  if(packages.has(name))check(packages.get(name)===info.version,'隨附套件含有多個版號 '+name+'。');
  packages.set(name,info.version);
  const nested=path.join(folder,'node_modules');
  const nestedState=await lstat(nested).catch(error=>{
   if(error.code!=='ENOENT')throw error;
  });
  if(nestedState){
   check(nestedState.isDirectory(),'隨附套件目錄類型不符 '+name+'。');
   await visitModules(nested);
  }
 }
 await visitModules(path.join(root,'node_modules'));
 check(packages.size>0,'找不到 Windows 執行套件。');
 return packages;
}

function matchEntries(declared,actual,label){
 for(const [name,version] of actual){
  check(declared.has(name),label+'缺少 '+name+'。');
  check(declared.get(name)===version,label+'版號不符 '+name+'（實際 '+version+'）。');
 }
 for(const name of declared.keys())check(actual.has(name),label+'有多餘項目 '+name+'。');
}

export async function readPackagedVersions(modes,run){
 const base=path.join(modes,'base'),runtime=path.join(modes,'stage','Runtime');
 const probe=(folder,file,args,extraEnv)=>
  run(path.join(folder,file),args,'無法從隨附的 '+file+' 取得版號。',{extraEnv,timeout:30_000}).trim();
 const electronVersions=(folder,file)=>JSON.parse(probe(folder,file,
  ['-p','JSON.stringify(process.versions)'],{ELECTRON_RUN_AS_NODE:'1'}));
 const electron=electronVersions(runtime,'Inbox.exe');
 const serviceElectron=electronVersions(path.join(base,'electron'),'electron.exe');
 for(const field of ['electron','chrome','node']){
  check(electron[field]===serviceElectron[field],'服務版與登入版的 Electron 執行檔版本不同 '+field+'。');
 }
 const node=probe(base,'node.exe',['--version']).match(/^v(\S+)$/)?.[1];
 const cloudVersion=folder=>probe(folder,'cloudflared.exe',['--version']).match(/^cloudflared version (\S+)(?: |$)/)?.[1];
 const cloud=cloudVersion(runtime);
 check(cloud===cloudVersion(base),'服務版與登入版的 cloudflared 版號不同。');
 const components=new Map([
  ['Electron',electron.electron],['Chromium',electron.chrome],['Electron 內含 Node.js',electron.node],
  ['Node.js',node],['cloudflared',cloud],
 ]);
 for(const [name,version] of components){
  check(typeof version==='string'&&versionPattern.test(version),'無法辨識隨附元件版號 '+name+'。');
 }
 const packages=await packagesIn(path.join(runtime,'resources','app'));
 matchEntries(packages,await packagesIn(path.join(base,'app')),'登入版 Windows 執行套件');
 return {components,packages};
}

export function verifySourceNotice(bytes,version,{components,packages}){
 const notice=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n');
 const headings=notice.split(/^## /m);
 const source='- [本版原始碼](https://github.com/'+LOGIN_RELEASE_REPOSITORY+'/tree/v'+version+')';
 check(headings[0].split('\n')[0]==='# '+version+' · 程式來源與隨附授權'&&headings[0].split('\n').includes(source),
  '標題版號或本版原始碼標籤不符。');
 check(headings.length===3,'元件及 Windows 執行套件章節清單不符。');

 function rows(section,heading){
  const [title,...lines]=section.trimEnd().split('\n');
  check(title===heading,'缺少 '+heading+' 章節。');
  return lines.filter(line=>line.trim()!=='');
 }
 function versions(lines,ffmpegRequired){
  const entries=new Map();
  let ffmpeg=false;
  for(const line of lines){
   if(ffmpegRequired&&line.startsWith('- [FFmpeg 原始碼]')){
    check(!ffmpeg&&/^\- \[FFmpeg 原始碼\]\(https:\/\/chromium\.googlesource\.com\/chromium\/third_party\/ffmpeg\/\+\/[a-f0-9]{40}\/\)/.test(line),
     'FFmpeg 原始碼提交連結格式不符或重複。');
    ffmpeg=true;
    continue;
   }
   const row=line.match(/^- \[([^\[\]]+) (\S+)\]\(https:\/\/[^\s)]+\)(?: · \[[^\[\]]+\]\(https:\/\/[^\s)]+\))*$/);
   check(row&&versionPattern.test(row[2]),'有無法辨識的版本項目。');
   const [,name,version]=row;
   check(!entries.has(name),'版本項目重複 '+name+'。');
   entries.set(name,version);
  }
  check(!ffmpegRequired||ffmpeg,'缺少 FFmpeg 原始碼提交。');
  return entries;
 }
 matchEntries(versions(rows(headings[1],'隨附元件'),true),components,'隨附元件');
 matchEntries(versions(rows(headings[2],'Windows x64 執行套件'),false),packages,'Windows 執行套件');
}
