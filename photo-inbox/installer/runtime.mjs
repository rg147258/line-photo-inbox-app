import {protectServiceLine} from '../desktop/channel-guard.mjs';
import {createLineAdapter} from '../transport.mjs';
import net from 'node:net';
import path from 'node:path';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createInterface} from 'node:readline';
import {createPhotoService} from '../service.mjs';
import {createController,operations} from '../desktop/controller.mjs';
import {pipeName,guardReceiptDestination} from './client.mjs';
import {activeContext,protectStorage} from './independent.mjs';
import {spawn} from 'node:child_process';

const run=promisify(execFile);
async function main(){
const argument=key=>process.argv.find(a=>a.startsWith('--'+key+'='))?.slice(key.length+3);
const root=argument('root'),version=argument('version');
if(!root||!path.isAbsolute(root)||!/^\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*$/.test(version||''))throw Error('INSTALL_CONTEXT_INVALID');
const independent=activeContext({root,version});
const protectedRoots=independent?.protectedRoots??[root,path.resolve(process.execPath,'..','..','..')];
const assertReceipt=independent?target=>protectStorage(independent,target):undefined;
function verifyStorage(){
 if(!independent)return true;
 try{return independent.verify();}
 catch{process.exit(72);}
}
if(independent){
 setInterval(verifyStorage,1000).unref();
 process.stdin.once('end',()=>process.exit(72));
}
const config=JSON.parse(await readFile(path.join(root,'config.json'),'utf8'));
if(independent){
 if(config.appData!==path.join(root,'data')||config.installLocation!==path.join(independent.home,'App'))throw Error('INSTALL_D_CONTEXT');
 assertReceipt(config.destination);
}
const host=independent?.host??path.resolve(process.execPath,'..','..','..','ServiceHost.exe');
const credentialFile=path.join(root,'credentials.bin');
let credentialValue;
try{credentialValue=JSON.parse((await run(host,['--decrypt',credentialFile],{windowsHide:true,maxBuffer:32768})).stdout);}catch{throw Error('CREDENTIAL_STORAGE_UNAVAILABLE');}
const synthetic=config.synthetic===true;
if(synthetic&&!/^U[a-fA-F0-9]{32}$/.test(config.syntheticAccountId||''))throw Error('SYNTHETIC_ACCOUNT_INVALID');
// Synthetic installations can never start a tunnel or reach LINE, even if a
// malformed CI config also sets allowNetwork/quickTunnel true.
const network=!synthetic&&config.allowNetwork===true;
const accepting=()=>verifyStorage()&&!existsSync(path.join(root,'transaction.json'));
const tunnelSpawn=independent?(_file,args,options)=>{
 independent.verify();
 return spawn(path.join(independent.payload,'cloudflared.exe'),args,{...options,shell:false,windowsHide:true,cwd:independent.payload});
}:undefined;
const managedLine=network?protectServiceLine(createLineAdapter({accessToken:credentialValue.token,allowNetwork:true}),root):undefined;
const assertDrawingRoot=async target=>{
 if(independent)assertReceipt(target);
 else for(const protectedRoot of protectedRoots)await guardReceiptDestination(target,protectedRoot);
};
const service=createPhotoService({line:managedLine,assertReceipt,assertDrawingRoot,spawn:tunnelSpawn,appData:config.appData,destination:config.destination,allowInvalidDestination:true,allowNetwork:network,channelSecret:credentialValue.secret,accessToken:credentialValue.token,accepting,...(synthetic?{accountId:config.syntheticAccountId}:{})});
if(!existsSync(path.join(root,'initialized'))){
 service.core.settings.updateGlobal({destination:config.destination,...(config.naming?{naming:config.naming}:{}),...(config.mode?{mode:config.mode}:{})});
 if(config.project){const template=service.core.settings.getTemplate('default');template.fields.find(f=>f.id==='project').defaultValue=config.project;service.core.settings.saveTemplate(template);}
 await writeFile(path.join(root,'initialized'),'1');
}
if(independent)assertReceipt(service.core.settings.getGlobal().destination);
let credentialRestartRequired=false;
const credentials={status:async()=>({stored:true,connected:!credentialRestartRequired&&service.status().connection.credentials==='accepted',restartRequired:credentialRestartRequired}),save:async value=>{
 if(typeof value.secret!=='string'||!value.secret||value.secret.length>4096||typeof value.token!=='string'||!value.token||value.token.length>8192)throw Error('請填入兩組憑證');
 await new Promise((resolve,reject)=>{const child=execFile(host,['--encrypt',credentialFile],{windowsHide:true},error=>error?reject(Error('Windows 安全儲存失敗')):resolve());child.stdin.end(JSON.stringify({secret:value.secret,token:value.token}));});
 credentialValue={secret:value.secret,token:value.token};credentialRestartRequired=true;return {stored:true,connected:false,restartRequired:true};
}};
const noDialog=async()=>{throw Error('請由本機後台選擇檔案');};
const managedService={...service,async rebuildRichMenu(){if(credentialRestartRequired)throw Error('圖文選單尚未重建：新憑證已儲存，請先重新啟動背景服務');return service.rebuildRichMenu();},status(){const status={...service.status(),version};if(credentialRestartRequired){status.connection={...status.connection,credentials:'restart_required',webhook:'unknown',webhookRetryAttempt:undefined,webhookRetryAt:undefined};status.richMenu={layout:status.richMenu.layout,needsRebuild:status.richMenu.needsRebuild,state:'uncreated',code:'CREDENTIAL_RESTART_REQUIRED',stage:'credentials',reason:'新憑證已儲存，請先重新啟動背景服務再重建選單'};}return status;},exportErrors(){return service.exportErrors().map(row=>({...row,version}));}};
async function moveWithoutReplace(source,target){
 try{await run(host,['--import-publish',source,target],{windowsHide:true,timeout:10000});return true;}
 catch(error){if(error.code===73)return false;throw Object.assign(Error(),{importCode:'PUBLISH'});}
}
const controller=createController({service:managedService,folder:config.appData,credentials,version,openFile:async file=>file,revealFile:async file=>file,dialogs:{folder:noDialog,json:noDialog,png:noDialog,save:noDialog},remote:true,protectedRoots,assertReceipt,moveWithoutReplace});
let token;
try{token=(await readFile(path.join(root,'management.token'),'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(token))throw Error('MANAGEMENT_TOKEN_INVALID');}
catch(error){if(error.code!=='ENOENT')throw error;token=randomBytes(32).toString('hex');await writeFile(path.join(root,'management.token'),token,{flag:'wx'});}
const allowed=new Set(operations.filter(op=>!['folder.choose','template.import','template.export','logo.choose','errors.export'].includes(op)));
const rpc=net.createServer(socket=>{
 let body='',used=false;socket.setEncoding('utf8');socket.setTimeout(15000,()=>socket.destroy());
 socket.on('error',()=>{});
 socket.on('data',chunk=>{if(used)return;body+=chunk.toString('utf8');if(Buffer.byteLength(body)>17*1024*1024){socket.destroy();return;}if(!body.includes('\n'))return;used=true;
  void (async()=>{try{const msg=JSON.parse(body.slice(0,body.indexOf('\n'))),provided=Buffer.from(msg.token||'');if(provided.length!==token.length||!timingSafeEqual(provided,Buffer.from(token))||!allowed.has(msg.op))throw Error('不允許的管理操作');if(!accepting()&&msg.op!=='state')throw Error('背景服務正在更新，請稍後再試');if(['settings.save','settings.preview'].includes(msg.op)){
    if(independent)assertReceipt(msg.p?.destination);
    else{await guardReceiptDestination(msg.p?.destination,path.resolve(process.execPath,'..','..','..'));await guardReceiptDestination(msg.p?.destination,root,'設定資料目錄');}
   }const value=await controller.invoke(msg.op,msg.p);socket.end(JSON.stringify({ok:true,value})+'\n');}catch(error){const safe=/^(不允許|文字長度|樣板|欄位|浮水印|指定字型|LOGO|照片|收到|請先|請填|使用者|群組|存檔位置|收件根目錄|目的地|檔案|此類型|Windows|必須|缺少|拍照|檔名|預設|沒有|圖文|圖面|圖說)/;socket.end(JSON.stringify({ok:false,error:safe.test(error.message)?error.message:'背景服務管理失敗'})+'\n');}})();
 });
});
rpc.maxConnections=8;
rpc.dropMaxConnection=true;
await new Promise((resolve,reject)=>{rpc.once('error',reject);rpc.listen(pipeName(root),resolve);});
const started=await service.start({port:config.port??18947,quickTunnel:false});
const health={version,port:started.port,host:'127.0.0.1',ready:true,pid:process.pid,synthetic};
async function healthWrite(value){verifyStorage();await writeFile(path.join(root,'health.tmp'),JSON.stringify(value));await rename(path.join(root,'health.tmp'),path.join(root,'health.json'));}
await healthWrite(health);
let stopping=false,tunnelTimer=null;
if(network&&config.quickTunnel===true){tunnelTimer=setInterval(()=>{if(!accepting())return;clearInterval(tunnelTimer);tunnelTimer=null;try{service.tunnel.start({enabled:true,localUrl:`http://127.0.0.1:${started.port}`});}catch{console.error('TUNNEL_START_FAILED');}},250);tunnelTimer.unref();}
async function stop(){if(stopping)return;stopping=true;clearInterval(tunnelTimer);await healthWrite({...health,ready:false});rpc.close();await controller.shutdown();await service.close();process.exit(0);}
createInterface({input:process.stdin}).on('line',line=>{if(line==='stop')void stop();});
process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop());
}
main().catch(error=>{console.error(/^[A-Z_]+$/.test(error.message)?error.message:'BACKGROUND_START_FAILED');process.exit(1);});
