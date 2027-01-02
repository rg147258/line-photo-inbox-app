import {createServer} from 'node:http';
import {statfsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {createPhotoInbox} from './core.mjs';
import {createLineAdapter,createPublicHandler,createImagePublisher} from './transport.mjs';
import {createTunnelController} from './tunnel.mjs';
import {createRichMenuManager,richMenuForDrawings} from './rich-menu.mjs';
import {sanitizeErrorExport} from './export-errors.mjs';
import {createDrawingQuery} from './drawing-query.mjs';

/** Stage 1 composition API. Credentials are supplied in memory by the local host;
 * there is no HTTP management route, .env loader, installer or Windows service. */
export function createPhotoService(options){
 const {channelSecret,accessToken,allowNetwork=false,fetcher,tunnelFetcher,spawn,tunnelRetryDelays,webhookRetryDelays,tunnelStartupTimeoutMs,tunnelSetTimer,tunnelClearTimer,tunnelSetStartupTimer,tunnelClearStartupTimer,tunnelSetProbeTimer,tunnelClearProbeTimer,publicBaseUrl,now=Date.now,accepting=()=>true,richMenuImagePath,loadRichMenuImage,accountId,storageAccountId='local',assertDrawingRoot,drawingWorker,...rest}=options;
 let baseUrl=publicBaseUrl,publisher;const line=options.line||createLineAdapter({accessToken,fetcher,allowNetwork});
 // LINE 的 bot userId 只用於驗證 webhook destination；資料持續寫入既有
 // local 分區，讓升級前的核准、群組、收件及設定不需搬表即可延續。
 const drawingEnabled=()=>drawings.enabled();
 const core=createPhotoInbox({...rest,accountId:storageAccountId,line,now,drawingEnabled,publisher:{publish:(...args)=>publisher.publish(...args)}});
 publisher=createImagePublisher({db:core.db,now,baseUrl:()=>baseUrl,stagingDir:path.join(rest.appData,'staging','public-images')});
 const drawings=createDrawingQuery({core,appData:rest.appData,line,now,baseUrl:()=>baseUrl,accepting,assertDrawingRoot,worker:drawingWorker});
 let expectedAccountId=accountId??null,accountError=null,accountRefresh=null,nextAccountRefresh=0;
 async function refreshAccount(){
  if(accountId){expectedAccountId=accountId;accountError=null;return expectedAccountId;}
  try{const info=await line.botInfo();if(!/^U[a-fA-F0-9]{32}$/.test(info?.userId||''))throw Object.assign(Error('LINE_BOT_ID_INVALID'),{code:'LINE_BOT_ID_INVALID'});expectedAccountId=info.userId;accountError=null;return expectedAccountId;}
  catch(error){expectedAccountId=null;accountError=/^LINE_[A-Z0-9_]+$/.test(error?.code||'')?error.code:'LINE_ACCOUNT_UNAVAILABLE';return null;}
 }
 async function authorizeDestination(destination,{empty=false}={}){
  // Verify 沒有可遺失的事件；帳號 API 暫時不可用時仍允許 LINE 探測 listener。
  if(!expectedAccountId){if(empty)return;throw Object.assign(Error('LINE_ACCOUNT_UNAVAILABLE'),{code:'LINE_ACCOUNT_UNAVAILABLE'});}
  if(destination!==expectedAccountId)throw Object.assign(Error('LINE_DESTINATION_MISMATCH'),{code:'LINE_DESTINATION_MISMATCH'});
 }
 function ensureAccount(){
  if(expectedAccountId||accountId||accountRefresh||now()<nextAccountRefresh)return accountRefresh??Promise.resolve(expectedAccountId);
  accountRefresh=refreshAccount().finally(()=>{accountRefresh=null;nextAccountRefresh=now()+30000;});return accountRefresh;
 }
 const handler=createPublicHandler({channelSecret,now,accepting,authorizeDestination,ingest:events=>drawings.ingest(events,core.ingest),
  resolveImage:publisher.resolve,resolveDrawing:drawings.resolve});
 const tunnel=createTunnelController({line,spawn,allowNetwork,metricsFetcher:tunnelFetcher,retryDelays:tunnelRetryDelays,webhookRetryDelays,startupTimeoutMs:tunnelStartupTimeoutMs,setTimer:tunnelSetTimer,clearTimer:tunnelClearTimer,setStartupTimer:tunnelSetStartupTimer,clearStartupTimer:tunnelClearStartupTimer,setProbeTimer:tunnelSetProbeTimer,clearProbeTimer:tunnelClearProbeTimer,now,onBaseUrl:base=>{baseUrl=base;}});
 const menuManager=createRichMenuManager({db:core.db,line,imagePath:richMenuImagePath,loadImage:loadRichMenuImage,drawingEnabled,now});
 let menuAttempted=false;
 const ensureRichMenu=()=>{if(!accepting())return Promise.resolve({state:'uncreated',reason:'背景服務正在更新，稍後再試'});menuAttempted=true;return menuManager.ensure();};
 let server=null,timer=null,nextPublicationCleanup=0;
 async function start({port=0,quickTunnel=allowNetwork}={}){
  if(server)throw Error('核心已啟動');
  menuAttempted=false;
  if(accepting())await ensureAccount();
  server=createServer(handler);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  timer=setInterval(()=>{if(now()>=nextPublicationCleanup){try{publisher.cleanupExpired();}catch{}try{drawings.cleanup();}catch{}nextPublicationCleanup=now()+60000;}if(accepting()){void ensureAccount();void core.drain();if(!menuAttempted)void ensureRichMenu();}},250);timer.unref();
  if(accepting())void ensureRichMenu();
  try{tunnel.start({enabled:quickTunnel,localUrl:`http://127.0.0.1:${server.address().port}`});}catch(error){await stop();throw error;}
  return {port:server.address().port};
 }
 async function stop({drain=false}={}){
  if(timer){clearInterval(timer);timer=null;}tunnel.stop();
  if(drain&&server){await new Promise(resolve=>server.close(resolve));server=null;}
  if(drain)await core.waitForIdle();
  if(drain||accepting())await core.drain();else await core.waitForIdle();
  await menuManager.idle();
  if(server){await new Promise(resolve=>server.close(resolve));server=null;}
 }
 function status(){
  let storage={state:'unknown',available:null,total:null,warning:true};
  try{const info=statfsSync(core.settings.getGlobal().destination),available=info.bavail*info.bsize,total=info.blocks*info.bsize;storage={state:'available',available,total,warning:available<10*1024**3||available/total<.1};}catch{}
  const receiving=core.receiving();
  const connection=tunnel.status();connection.credentials=expectedAccountId?'accepted':(/^LINE_HTTP_(401|403)$/.test(accountError||'')?'rejected':'unknown');connection.account=expectedAccountId?'verified':'unavailable';if(!connection.error&&accountError)connection.accountError=accountError;
 const metrics=core.metrics();return {receiving,staged:core.staged(),version:'photo-inbox-stage-1',...metrics,storage,quota:core.quota(),connection,richMenu:menuManager.status()};
 }
 function exportErrors(){const errors=core.records().filter(r=>r.error||r.destination_reason||!['sent','not_attempted'].includes(r.reply_status)).map(r=>({version:'photo-inbox-stage-1',id:createHash('sha256').update(r.id).digest('hex').slice(0,12),received:r.received,error:r.error,reply:r.reply_status,...(r.destination_reason?{destinationChange:r.destination_reason}:{})}));const menu=menuManager.status();if(menu.state==='failed')errors.push({version:'photo-inbox-stage-1',id:'rich-menu',received:menu.checkedAt,error:menu.code,stage:menu.stage});const connection=tunnel.status();if(connection.webhook==='failed')errors.push({version:'photo-inbox-stage-1',id:'webhook',received:now(),error:connection.error,stage:'WEBHOOK'});return errors.map(sanitizeErrorExport);}
 async function reconfigureWebhook(){await tunnel.retryWebhook();await refreshAccount();return tunnel.status();}
 return {core,drawings,start,stop,status,exportErrors,
  get richMenu(){return {areas:richMenuForDrawings(drawingEnabled()).areas.map(({action:{label,data}})=>({label,data}))};},
  ensureRichMenu,rebuildRichMenu:ensureRichMenu,reconfigureWebhook,handler,tunnel,publisher,async close(){await stop();await drawings.close();core.close();}};
}
