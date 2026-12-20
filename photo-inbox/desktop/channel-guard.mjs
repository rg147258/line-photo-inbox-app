import fs from 'node:fs';
import path from 'node:path';
import {randomInt,createHash} from 'node:crypto';
export const validId=id=>/^U[0-9a-f]{32}$/i.test(id);
export const digest=value=>createHash('sha256').update(value).digest('hex');
export function safeChild(base,target){
 const root=path.resolve(base),relative=path.relative(root,path.resolve(target));
 if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||relative.includes(':'))throw Error('OUTSIDE');
 let current=root;
 for(const part of ['',...relative.split(path.sep)]){
  current=path.join(current,part);
  let meta;
  try{meta=fs.lstatSync(current);}catch(e){if(e.code==='ENOENT'&&current!==root)break;throw e;}
  if(meta.isSymbolicLink()||(!meta.isDirectory()&&(!meta.isFile()||meta.nlink!==1))||
     path.resolve(fs.realpathSync.native(current)).toLowerCase()!==current.toLowerCase())throw Error('LINK');
 }
}

const owned=url=>/^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/webhook$/.test(url);
export function validateOriginal(value){
 if(typeof value!=='string'||value.length>4096||/[\s\\]/.test(value))throw Error('ORIGINAL_INVALID');
 const u=new URL(value);
 if(u.protocol!=='https:'||!u.hostname||u.username||u.password||u.hash)throw Error('ORIGINAL_INVALID');
 return value;
}
export async function snapshot(line){
 try{
  const result=await line.readWebhook();
  if(!result.endpoint||typeof result.active!=='boolean')throw Error('ORIGINAL_INVALID');
  return {endpoint:validateOriginal(result.endpoint),active:result.active};
 }catch(e){if(e.status===404)return {endpoint:'',active:false};throw e;}
}
export function managedLine(line,root,account,backup=null){
 const folder=path.join(root,'Data',digest(account)),ledger=path.join(folder,'webhook.json');
 if(backup&&(!validId(account)||account!==backup.account||typeof backup.active!=='boolean'))throw Error('WRONG_BACKUP');
 const original=backup?.endpoint?validateOriginal(backup.endpoint):'';
 function last(){safeChild(root,ledger);return fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')):null;}
 async function current(){
  if(backup&&(await line.botInfo()).userId!==account)throw Error('ACCOUNT');
  return (await snapshot(line)).endpoint;
 }
 function ours(url,record){return !!(record&&owned(url)&&[record.hash,record.pending].includes(digest(url)));}
 function log(record){
  safeChild(root,folder);
  fs.mkdirSync(folder,{recursive:true});
  safeChild(root,ledger);const temp=ledger+'.'+randomInt(100000,999999);
  fs.writeFileSync(temp,JSON.stringify(record),{flag:'wx',flush:true});
  fs.renameSync(temp,ledger);
 }
 async function check(){
  const url=await current(),record=last();
  if(!record&&url===original)return url;
  if(ours(url,record))return url;
  if(record?.pending&&!record.hash&&url===original)return url;
  throw Error('WEBHOOK_OCCUPIED');
 }
 return {check,readWebhook:()=>line.readWebhook(),async restore(put){
  if(!original)throw Error('NO_ORIGINAL');
  const url=await current();
  if(url!==original){
   if(!ours(url,last()))throw Error('WEBHOOK_OCCUPIED');
   await put(original);
  }
  const restored=await snapshot(line);
  if(restored.endpoint!==original)throw Error('READBACK_FAILED');
  return {active:restored.active,activeChanged:restored.active!==backup.active};
 },async updateWebhook(url){
  if(!owned(url))throw Error('WEBHOOK_INVALID');
  const previous=await check();
  log({hash:previous&&previous!==original?digest(previous):null,pending:digest(url)});
  if(await current()!==previous)throw Error('WEBHOOK_OCCUPIED');
  await line.updateWebhook(url);
  if((await snapshot(line)).endpoint!==url)throw Error('READBACK_FAILED');
  log({hash:digest(url)});
 }};
}

// New service installations never adopt an occupied account. The ledger
// survives tunnel rotations and restarts. Keep the adapter lazy for offline CI.
export function protectServiceLine(line,root){
 let bound;
 async function guard(){
  const account=(await line.botInfo()).userId;
  if(!validId(account)||bound&&bound!==account)throw Error('ACCOUNT');
  bound=account;
  return managedLine(line,root,account,{account,endpoint:'',active:false});
 }
 return {...line,async listRichMenus(){await (await guard()).check();return line.listRichMenus();},async updateWebhook(url){return (await guard()).updateWebhook(url);}};
}
