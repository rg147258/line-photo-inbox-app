import path from 'node:path';
import {readFile,writeFile,mkdir,realpath,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {renderWatermark} from '../watermark.mjs';
import {installedChineseFonts} from '../watermark-font.mjs';
import {syntheticImages} from '../generate-watermark-evidence.mjs';
import {buildPaths,validateRoot} from '../naming.mjs';
import {inspectDestination} from '../destination.mjs';
import {PRODUCT_VERSION} from '../version.mjs';
import {defaultTemplate} from '../settings.mjs';
import {createFolderImporter} from '../folder-import.mjs';

export const operations=Object.freeze(['state','receipts.list','destination.recheck','destination.open','richMenu.rebuild','webhook.reconfigure','user.save','drawing.configure','drawing.add','drawing.scan','drawing.status','drawing.grant','group.save','settings.preview','settings.save','folder.choose','credentials.save','template.save','template.new','template.clone','template.delete','template.default','template.import','template.export','logo.choose','preview','file.open','file.location','errors.export','transfer.template.export','transfer.template.import','transfer.errors','import.scan','import.preview','import.start','import.status','import.cancel','import.retry','import.history']);
const bounded=(s,max=200)=>{if(typeof s!=='string'||!s.trim()||s.length>max)throw Error('文字長度不正確');return s;};
const receipt=row=>({id:row.id,received:row.received,kind:row.kind,source:row.source,scope:row.scope,status:row.status,error:row.error,original_path:row.original_path,watermark_path:row.watermark_path,reply_status:row.reply_status,reason:row.reason,destination_actual:row.destination_actual,destination_reason:row.destination_reason,retryable:['failed','watermark_failed'].includes(row.status)});
// Main process supplies all privileged IO; no renderer-provided filename or command is executed.
export function createController({service,folder,dialogs={},openFile=async file=>file,revealFile=openFile,credentials={status:async()=>({stored:false,connected:false})},version=PRODUCT_VERSION,remote=false,protectedRoots=[],assertReceipt,moveWithoutReplace}) {
 const {core,drawings}=service,s=core.settings;
 const importer=createFolderImporter({db:core.db,getDestination:()=>s.getGlobal().destination,
  protectedRoots:[folder,...protectedRoots],assertReceipt,moveWithoutReplace,preferReceipts:core.waitForIdle,
  availableLedgerBytes:()=>{const quota=core.quota();return quota.limit-quota.used;},
  diskReserve:64*1024**2});
 const exportErrors=()=>[...service.exportErrors(),...importer.errors(version)];
 let scan;
 function beginScan(work){
  if(scan?.pending)throw Error('請先等待目前的掃描完成');
  const current=scan={id:randomUUID(),pending:true,value:null,error:null};
  current.task=work().then(value=>{current.value=value;},error=>{current.error=error;}).finally(()=>{current.pending=false;});
  return {id:current.id};
 }
 let fonts;
 let ready;
 async function state(){
  fonts??=await installedChineseFonts();
  const errorWhere="e.account=? AND (e.error IS NOT NULL OR c.reason IS NOT NULL OR e.reply_status NOT IN ('sent','not_attempted'))",errorJoin=' FROM inbox_events e LEFT JOIN inbox_destination_changes c ON c.account=e.account AND c.id=e.id ';
  const errorCount=core.db.prepare('SELECT COUNT(*) AS total'+errorJoin+'WHERE '+errorWhere).get('local').total;
  const recentErrors=core.db.prepare('SELECT e.id,e.received,e.kind,e.source,e.status,e.error,e.reply_status,e.reason,c.actual_root AS destination_actual,c.reason AS destination_reason'+errorJoin+'WHERE '+errorWhere+' ORDER BY e.received DESC,e.rowid DESC LIMIT 5').all('local').map(r=>receipt({...r,scope:core.getGroup(r.source)?'group':'user'}));
  return {version,status:{...service.status(),running:remote},errorCount,recentErrors,users:core.db.prepare('SELECT id,name,state FROM inbox_people WHERE account=?').all('local').map(u=>({...u,drawingSites:drawings?.grants(u.id)??[],nameMode:core.nameMode(u.id),preferences:s.getPreferences('local',u.id),effective:s.resolveSnapshot('local',u.id)})),drawing:drawings?.status(),groups:core.db.prepare('SELECT id,name,enabled,joined,notice FROM inbox_groups WHERE account=?').all('local'),global:s.getGlobal(),templates:s.listTemplates(),fieldDefaults:defaultTemplate().fields,fonts,credentials:await credentials.status()};
 }
 function validate(t){
  if(!t||typeof t!=='object'||JSON.stringify(t).length>15000000||!Array.isArray(t.fields)||t.fields.length>40)throw Error('樣板過大或格式不正確');
  if(!t.fields.length)throw Error('至少要保留一個欄位');
  bounded(t.name,80);const seen=new Set();for(const f of t.fields){bounded(f.id,200);if(f.id==='sender')throw Error('拍攝者欄位已停用');if(seen.has(f.id))throw Error('欄位 id 不能重複');seen.add(f.id);bounded(f.label,80);if(typeof f.defaultValue!=='string'||f.defaultValue.length>2000)throw Error('欄位值過長');}
 }
 async function preview(t,orientation='landscape'){
  validate(t);if(!['landscape','portrait'].includes(orientation))throw Error('照片方向不正確');await (ready??=syntheticImages(path.join(folder,'samples')));
  const outputPath=path.join(folder,'previews',randomUUID()+'.jpg');await mkdir(path.dirname(outputPath),{recursive:true});
  const result=await renderWatermark({inputPath:path.join(folder,'samples',orientation+'.png'),outputPath,template:t,receivedAt:Date.UTC(2026,10,28,1,2,3),senderName:'合成人員',values:{}});
  // Keep preview bytes in memory only at the IPC boundary. No filesystem capabilities reach the page.
  const data=(await readFile(outputPath)).toString('base64');
  // Preview files live in the application's cache. Bounded to two latest frames.
  previewFiles.push(outputPath);if(previewFiles.length>2){const old=previewFiles.shift();await import('node:fs/promises').then(fs=>fs.unlink(old));}
  return {data:'data:image/jpeg;base64,'+data,width:result.width,height:result.height,bounds:result.bounds};
 }
 const previewFiles=[];
 async function settingsPreview(g){
  validateRoot(g.destination);assertReceipt?.(g.destination);const issue=inspectDestination(g.destination,{create:true});if(issue)throw Error(issue);
  const result=buildPaths({root:g.destination,event:{webhookEventId:'preview',source:{type:'user',userId:'synthetic'},message:{type:'image',id:'example'}},senderName:'示範使用者',receivedAt:Date.UTC(2026,10,28,1,2,3),sequence:1,config:g.naming});
  return result.originalPath;
 }
 async function invoke(op,p={}){
  if(!operations.includes(op)||!p||typeof p!=='object'||Array.isArray(p)||JSON.stringify(p).length>16000000)throw Error('不允許的管理操作');
  switch(op){
   case 'transfer.template.export':if(!remote)throw Error('不允許的管理操作');return s.exportTemplate(bounded(p.id));
   case 'transfer.template.import':{if(!remote)throw Error('不允許的管理操作');const data=p.data;if(data?.version!==1)throw Error('樣板版本不正確');validate(data.template);await preview(data.template);return s.importTemplate(JSON.stringify(data));}
   case 'transfer.errors':if(!remote)throw Error('不允許的管理操作');return exportErrors();
   case 'state':return state();
   case 'import.scan':return beginScan(()=>importer.scan(p));
   case 'import.retry':return beginScan(()=>importer.retry(bounded(p.id,36)));
   case 'import.preview':{
    if(!scan||scan.id!==p.id)throw Error('請先重新預覽匯入資料');
    if(scan.error)throw scan.error;
    return {pending:scan.pending,value:scan.value};
   }
   case 'import.start':return importer.start(bounded(p.id,36));
   case 'import.status':return importer.status(bounded(p.id,36),Number.isSafeInteger(p.offset)&&p.offset>=0?p.offset:-1,
    Number.isSafeInteger(p.duplicateOffset)&&p.duplicateOffset>=0?p.duplicateOffset:0);
   case 'import.cancel':return importer.cancel(bounded(p.id,36));
   case 'import.history':return importer.history();
   case 'receipts.list':{const result=core.receiptPage(p,true);return {...result,rows:result.rows.map(row=>row.scope==='manual'?row:receipt(row))};}
   case 'richMenu.rebuild':if((await credentials.status()).restartRequired)throw Error('圖文選單尚未重建：新憑證已儲存，請先重新啟動背景服務');await service.rebuildRichMenu();return state();
   case 'webhook.reconfigure':if((await credentials.status()).restartRequired)throw Error('Webhook 尚未重新設定：新憑證已儲存，請先重新啟動背景服務');await service.reconfigureWebhook();return state();
   case 'destination.recheck':core.checkDestination();await core.drain();return state();
   case 'destination.open':return s.getGlobal().destination;
   case 'user.save':if(!core.getUser(bounded(p.id)))throw Error('使用者不存在');{
    if(p.state==='approved'&&core.getUser(p.id).state!=='approved')drawings?.resetGrants(p.id);
    const result=core.setUser(p.id,{name:p.nameMode==='line'?undefined:bounded(p.name),state:p.state,nameMode:p.nameMode});
    if(result.state!=='approved')drawings?.resetGrants(p.id);
    if(p.nameMode==='line')await core.refreshName(p.id);
    return result;
   }
   case 'drawing.configure':return drawings.configure(p);
   case 'drawing.add':await drawings.addSite(p.name);return drawings.status();
   case 'drawing.scan':return drawings.startScan();
   case 'drawing.status':return drawings.status();
   case 'drawing.grant':drawings.setGrants(bounded(p.id),p.sites);return true;
   case 'group.save':return core.setGroup(bounded(p.id),{name:bounded(p.name),enabled:p.enabled===true});
   case 'folder.choose':return dialogs.folder();
   case 'settings.preview':return settingsPreview(p);
   case 'settings.save':await settingsPreview(p);{const saved=s.updateGlobal(p);core.checkDestination();await core.drain();return saved;}
   case 'credentials.save':return credentials.save(p);
   case 'template.save':validate(p);await preview(p);return s.saveTemplate(p);
   case 'template.new':return s.cloneTemplate(s.getGlobal().defaultTemplateId,'新樣板');
   case 'template.clone':return s.cloneTemplate(bounded(p.id));
   case 'template.delete':return s.deleteTemplate(bounded(p.id));
   case 'template.default':return s.setDefault(bounded(p.id));
   case 'template.export':{const content=s.exportTemplate(bounded(p.id));const file=await dialogs.save('樣板.json');if(file)await writeFile(file,content,'utf8');return !!file;}
   case 'template.import':{const file=await dialogs.json();if(!file)return null;if((await stat(file)).size>15000000)throw Error('樣板檔案過大');const data=JSON.parse(await readFile(file,'utf8'));if(data.version!==1)throw Error('樣板版本不正確');validate(data.template);await preview(data.template);return s.importTemplate(JSON.stringify(data));}
   case 'logo.choose':{const file=await dialogs.png();if(!file)return null;if((await stat(file)).size>8000000)throw Error('LOGO 不得超過 8 MB');const bytes=await readFile(file);if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('LOGO 必須是 PNG');return bytes.toString('base64');}
   case 'preview':return preview(p.template,p.orientation);
   case 'errors.export':{const file=await dialogs.save('錯誤紀錄.json');if(file)await writeFile(file,JSON.stringify(exportErrors(),null,2),'utf8');return !!file;}
   case 'file.open':
   case 'file.location':{
    if(!['original_path','watermark_path'].includes(p.variant))throw Error('檔案版本不正確');
    const id=bounded(p.id,500),manual=importer.original(id);
    if(manual&&p.variant!=='original_path')throw Error('檔案不存在');
    const row=manual?null:core.record(id),target=manual?.file??row?.[p.variant];if(!target)throw Error('檔案不存在');
    // Authorize against the immutable receipt snapshot, including after destination changes.
    const root=await realpath(manual?.root??row.destination_actual??row.snapshot.destination),file=await realpath(target),relative=path.relative(root,file);
    if(relative.startsWith('..')||path.isAbsolute(relative)||!(await stat(file)).isFile())throw Error('檔案不在原收件目的地');
    if(!['.png','.jpg','.jpeg','.gif','.webp','.txt','.pdf','.mp4','.mov'].includes(path.extname(file).toLowerCase()))throw Error('此類型僅顯示路徑，請自行確認後開啟');
    return op==='file.open'?openFile(file):revealFile(file);
   }
  }
 }
 return {invoke,resumeImports:()=>importer.resume(),async shutdown(){await importer.shutdown();await scan?.task;}};
}
