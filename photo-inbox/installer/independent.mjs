import path from 'node:path';
import {lstatSync,statSync,readFileSync,realpathSync} from 'node:fs';

export const D_LAYOUT='independent-d-v1';
export const D_HOME='D:\\LINEPhotoInbox';
const join=path.win32.join;
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const blocked=()=>{throw Error('INSTALL_D_CONTEXT');};
const destinationError=()=>{throw Error('存檔位置不得與 D 槽獨立安裝目錄或系統入口重疊，也不能使用無法核對的連結');};

// Only the packaged manifest selects this mode. No renderer option, environment
// variable or editable channel configuration can set a different data directory.
export function packageLayout(file=new URL('../../package.json',import.meta.url)){
 const value=JSON.parse(readFileSync(file,'utf8')).photoInboxLayout;
 if(value!==undefined&&value!==D_LAYOUT)blocked();
 return value;
}

export function executionPaths({layout,version,root,executable,desktop=false}){
 const data=join(D_HOME,'Data');
 if(!layout){
  if(same(root,data)||/\\LINEPhotoInbox\.Volume\\Disk\\/i.test(executable))blocked();
  return null;
 }
 if(layout!==D_LAYOUT||!same(root,data)||!/^\d+\.\d+\.\d+$/.test(version)||typeof executable!=='string')blocked();
 const parts=/^([A-CE-Z]:\\[^\\]+\\LINEPhotoInbox\.Volume)\\Disk\\/i.exec(executable);
 if(!parts||path.win32.normalize(executable)!==executable)blocked();
 const anchor=parts[1],volume=join(anchor,'Disk'),alias=join(volume,'LINEPhotoInbox');
 const app=join(alias,'App'),payload=join(app,'versions',version);
 const relative=desktop?'electron\\electron.exe':'node.exe';
 if(!same(executable,join(payload,relative)))blocked();
 return {home:D_HOME,data,profiles:join(D_HOME,'Profiles'),app,alias,anchor,volume,payload,
  host:join(app,'ServiceHost.exe'),protectedRoots:[D_HOME,anchor]};
}

export function profilePath(value,profiles=join(D_HOME,'Profiles')){
 if(typeof value!=='string'||!same(path.win32.dirname(value),profiles)||
    !/^user-[a-f0-9]{64}$/.test(path.win32.basename(value))||path.win32.normalize(value)!==value)blocked();
 return value;
}

// Call synchronously on startup. Never let Chromium create a session in the
// caller's default AppData while the native identity is being established.
export function bindProfile(app,profile){
 for(const key of ['userData','sessionData','crashDumps']){
  app.setPath(key,profile);
  if(!same(path.normalize(app.getPath(key)),path.normalize(profile)))blocked();
 }
 app.setAppLogsPath(path.join(profile,'logs'));
}

function identity(file,follow=false){
 const info=(follow?statSync:lstatSync)(file,{bigint:true});
 if(!info.isDirectory()||info.isSymbolicLink()||info.ino===0n)blocked();
 return [info.dev,info.ino,info.birthtimeNs].join('/');
}

// The native host checks HKLM, ownership, directory IDs and the mounted volume.
// These synchronous checks also cover intervals between native probes and keep
// a lost connection failed until a new, verified process is launched.
export function storageGuard(context,profile,inspect=identity){
 const pairs=[[context.anchor],[context.volume,null,true]];
 for(const leaf of ['','App','Data','Profiles']){
  pairs.push([path.join(context.home,leaf),path.join(context.alias,leaf)]);
 }
 if(profile)pairs.push([profile,path.join(context.alias,'Profiles',path.basename(profile))]);
 let previous=null,lost=false;
 return function verify(){
  if(lost)blocked();
  try{
   const ids=pairs.map(([left,right,follow])=>{
    const id=inspect(left,follow);
    if(!id||(right&&id!==inspect(right,false)))blocked();
    return id;
   });
   if(previous&&ids.some((id,index)=>id!==previous[index]))blocked();
   previous=ids;
   return true;
  }catch{lost=true;blocked();}
 };
}

export function activeContext({root,version,desktop=false}){
 const context=executionPaths({layout:packageLayout(),root,version,desktop,executable:process.execPath});
 if(!context)return null;
 const verify=storageGuard(context);
 verify();
 return {...context,verify};
}

// Compare both directions. A missing suffix is below its nearest *real*
// ancestor. Do not treat a dangling link like a missing ordinary directory.
export function protectStorage(context,target){
 context.verify();
 const within=(a,b)=>{
  const rel=path.relative(a,b);
  return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));
 };
 const overlap=(a,b)=>within(a,b)||within(b,a);
 if(typeof target!=='string'||!path.isAbsolute(target)||target.includes('\0'))destinationError();
 if(process.platform==='win32'&&(!/^(?:[a-z]:[\\/]|[\\/]{2}[^?.\\/][^\\/]*[\\/][^\\/]+)/i.test(target)||
    target.slice(2).includes(':')||target.split(/[\\/]/).some(p=>/[. ]$/.test(p)&&p!=='.'&&p!=='..')))destinationError();
 const full=path.resolve(target);
 const protectedRoots=context.protectedRoots;
 if(protectedRoots.some(dir=>overlap(dir,full)))destinationError();
 const normalized=protectedRoots.map(dir=>realpathSync.native(dir));
 let current=full;
 const suffix=[];
 for(;;){
  let entry;
  try{entry=lstatSync(current);}catch(error){
   if(error.code!=='ENOENT'||current===path.dirname(current))destinationError();
   suffix.unshift(path.basename(current));current=path.dirname(current);continue;
  }
  if(!entry.isDirectory()&&!entry.isSymbolicLink()&&(suffix.length||entry.nlink!==1))destinationError();
  let resolved;
  try{resolved=realpathSync.native(current);}catch{destinationError();}
  const physical=path.join(resolved,...suffix);
  if(normalized.some(dir=>overlap(dir,physical)))destinationError();
  // Also compare object identities, including other shares or short names
  // where spelling alone may not match a protected directory.
  const key=file=>{const s=statSync(file,{bigint:true});return [s.dev,s.ino].join('/');};
  const ids=new Set([...normalized,...['App','Data','Profiles'].map(leaf=>path.join(context.home,leaf))].map(key));
  for(let dir=resolved;;dir=path.dirname(dir)){
   if(ids.has(key(dir)))destinationError();
   if(dir===path.dirname(dir))break;
  }
  context.verify();
  return target;
 }
}
