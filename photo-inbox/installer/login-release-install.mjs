import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {copyFile,lstat,readFile,readdir,statfs} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {safeChild} from '../desktop/channel-guard.mjs';
import {UpdateVerificationError,verifySignedUpdate} from './client.mjs';
import {LOGIN_RUNNER,LOGIN_WORK} from './release-download.mjs';

const GiB=1024n**3n;
const exists=async file=>lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});

async function checkFile(file,digest){
 const info=await lstat(file);
 if(!info.isFile()||info.size<1||info.size>2*1024**2)throw Error('LOGIN_RUNNER');
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(file))hash.update(chunk);
 if(hash.digest('hex')!==digest)throw Error('LOGIN_RUNNER');
}

export function createLoginReleaseInstall({root,currentVersion,publicKey,prepareStop,quit,onShutdownTimeout=()=>{},
 launch=spawn,verifyPackage=verifySignedUpdate,connect=startHandoff}){
 const failure=reason=>new UpdateVerificationError(`${reason}，目前版本 ${currentVersion}。請在首頁核對收件狀態。`);
 const child=(...names)=>{
  const file=path.join(root,...names);
  safeChild(root,file);
  return file;
 };
 async function checkSettings(){
  if(await exists(child('Data','startup-request')))throw failure('有設定未完成，請先重新開啟後台完成登入啟動設定');
 }

 return {
  async requiredSpace(update){
   await checkSettings();
   try{
    const data=child('Data');
    const {bsize}=await statfs(root,{bigint:true});
    // NTFS allocation units can be larger than the reported block size.
    const allocation=bsize>65536n?bsize:65536n;
    let bytes=0n,count=0n;
    const pending=[data];
    while(pending.length){
     const folder=pending.pop();
     count++;
     for(const entry of await readdir(folder,{withFileTypes:true})){
      const file=path.join(folder,entry.name);
      const info=await lstat(file,{bigint:true});
      if(info.isDirectory())pending.push(file);
      else if(info.isFile()){bytes+=info.size;count++;}
      else throw Error('LOGIN_SPACE');
     }
    }
    return GiB+BigInt(update.size)+BigInt(update.expandedBytes)+bytes+(BigInt(update.entries)+count+4n)*allocation+2n*1024n**2n;
   }catch{throw failure('無法估算設定備份的空間，請檢查資料夾權限或連結');}
  },
  async install(file,update,manifest){
   await checkSettings();
   const source=child('Runtime',LOGIN_RUNNER);
   const staged=child(LOGIN_WORK,LOGIN_RUNNER);
   let digest;
   try{
    const metadata=JSON.parse(await readFile(child('Runtime','resources','app','package.json'),'utf8'));
    digest=metadata.loginUpdateSha256;
    if(metadata.photoInboxLogin!==true||metadata.version!==currentVersion||!/^[a-f0-9]{64}$/.test(digest??''))throw Error();
    await checkFile(source,digest);
    await copyFile(source,staged,constants.COPYFILE_EXCL);
    await checkFile(staged,digest);
   }catch{throw failure('更新程式缺少或雜湊不符。請取得完整且已核對的登入版');}

   let handoff,stop;
   try{
    // Re-read the original signed metadata and the file after staging the executable.
    const checked=await verifyPackage(file,manifest,currentVersion,publicKey,'login');
    if(!checked.available||checked.sha256!==update.sha256)throw failure('執行前更新包核對失敗');
    await checkFile(staged,digest);
    handoff=await connect({root,source,digest,launch,update:checked,currentVersion});
    stop=await prepareStop();
    await handoff.commit(()=>{
     stop.resume();
     onShutdownTimeout(`後台未在時限內關閉，目前仍是 ${currentVersion}。已要求恢復收件，請核對首頁的收件狀態。`);
    });
    quit();
    return {handedOff:true,version:update.version};
   }catch(error){
    handoff?.abort();
    stop?.resume();
    if(error instanceof UpdateVerificationError)throw error;
    throw failure({busy:'已有更新程式在執行，請等它結束',settings:'有設定未完成，請重新開啟後台',
     changed:'執行前更新包的大小、雜湊或內容不符',runner:'更新程式執行前核對失敗，請取得完整登入版',
     LOGIN_RUNNER:'更新程式執行前的雜湊不符，請取得完整登入版',
     recovery:'無法設定斷電後的復原入口，請檢查開始功能表捷徑與 Windows 登入設定',
     drain:'收件佇列未在時限內關閉，請稍後再試'}[error.message]??'無法交接給更新程式，請稍後再試');
   }
  },
 };
}

async function startHandoff({root,source,digest,launch,update,currentVersion}){
 const id=randomUUID().replaceAll('-','');
 const endpoint='\\\\.\\pipe\\LINEPhotoInbox.Online.'+id;
 const server=createServer();
 let socket,lines;
 const waitLine=(timeout=12000)=>new Promise((resolve,reject)=>{
  const finish=(error,value)=>{
   clearTimeout(timer);lines.off('line',onLine);lines.off('close',closed);
   if(error)reject(error);else resolve(value);
  };
  const closed=()=>finish(Error('runner'));
  const onLine=line=>line.startsWith('ERROR ')?finish(Error(line.slice(6))):finish(null,line);
  const timer=setTimeout(closed,timeout);
  lines.once('line',onLine);lines.once('close',closed);
 });
 const abort=()=>{socket?.destroy();server.close();};
 try{
  await new Promise((resolve,reject)=>{
   server.once('error',reject);server.listen(endpoint,resolve);
  });
  const accepted=new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error('runner')),12000);
   server.once('connection',pipe=>{clearTimeout(timeout);resolve(pipe);});
   const broker=launch(source,['--broker',id,String(process.pid),digest],{cwd:root,windowsHide:true,stdio:'ignore',shell:false});
   const failed=code=>{if(code!==0){clearTimeout(timeout);reject(Error('runner'));}};
   broker.once('error',failed);broker.once('exit',failed);
  });
  socket=await accepted;
  server.close();
  socket.on('error',()=>{});
  socket.setEncoding('ascii');
  socket.on('data',chunk=>{if(chunk.length>128)socket.destroy();});
  lines=createInterface({input:socket,crlfDelay:Infinity});
  const ready=waitLine(60000);
  socket.write([currentVersion,update.version,update.size,update.sha256,update.expandedBytes,update.entries].join(' ')+'\n');
  if(await ready!=='READY')throw Error('runner');
  return {
   abort,
   async commit(onTimeout){
    const accepted=waitLine();
    socket.write('COMMIT\n');
    if(await accepted!=='GO')throw Error('recovery');
    lines.once('line',line=>{
     if(line==='TIMEOUT')onTimeout();
     socket.end();
    });
    socket.unref();
   },
  };
 }catch(error){abort();throw error;}
}
