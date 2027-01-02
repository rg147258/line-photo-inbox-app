import {closeSync,openSync,readSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createConnection} from 'node:net';
import path from 'node:path';
import {safeChild} from './channel-guard.mjs';

function readProgress(root) {
 const file=path.join(root,'login-update.state');
 safeChild(root,file);
 let descriptor;
 try{descriptor=openSync(file,'r');}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
 const bytes=Buffer.alloc(513);
 let count;
 try{count=readSync(descriptor,bytes,0,bytes.length,null);}finally{closeSync(descriptor);}
 if(count===bytes.length)throw Error('LOGIN_UPDATE_STATE');
 const text=bytes.toString('utf8',0,count);
 const [tag,id,from,to,phase,digest,...extra]=text.split('\n');
 const hash=createHash('sha256').update([tag,id,from,to,phase].join('\n')).digest('hex').toUpperCase();
 if(extra.length||tag!=='LPI1'||!(/^[0-9a-f]{32}$/).test(id)||hash!==digest)throw Error('LOGIN_UPDATE_STATE');
 return {id,phase};
}

export function loginUpdateLaunch(root,argv) {
 const switches=argv.filter(value=>value.startsWith('--login-update='));
 const progress=readProgress(root);
 if(!switches.length)return {allowed:!progress||['Completed','Restored','RolledBack'].includes(progress.phase)};
 const id=switches[0].slice('--login-update='.length);
 return {id,allowed:switches.length===1&&progress?.id===id&&['Launching','Started'].includes(progress.phase)};
}

export async function connectLoginUpdate(root,id,abort) {
 const pipe=createConnection('\\\\.\\pipe\\LINEPhotoInbox.Update.'+id);
 let finish,connected=false,reported=false;
 const finished=new Promise(resolve=>{finish=resolve;});
 function end() {
  let committed=false;
  if(reported)try{
   const progress=readProgress(root);
   committed=progress?.id===id&&progress.phase==='Completed';
  }catch{/* A missing or damaged record cannot confirm the update. */}
  finish(committed);
  if(connected&&!committed)abort();
 }
 pipe.once('close',end);
 await new Promise((resolve,reject)=>{
  pipe.on('error',error=>{if(!connected)reject(error);});
  pipe.once('connect',()=>{connected=true;resolve();});
 });
 return async version=>{
  reported=true;
  pipe.write(version+'\n','ascii');
  if(!await finished)throw Error('LOGIN_UPDATE_UNCONFIRMED');
 };
}
