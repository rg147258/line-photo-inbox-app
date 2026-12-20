import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

const label=process.argv.find(value=>value.startsWith('--label='))?.slice(8)||'unknown';
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'..');
const {createPhotoInbox}=await import(pathToFileURL(path.join(here,'core.mjs')).href+'?comparison='+Date.now());
const uid='synthetic-comparison-user',clock=()=>1806336000000;
function fixture({line,renderer}={}){
 const root=mkdtempSync(path.join(os.tmpdir(),`issue39-${label}-`)),appData=path.join(root,'data'),destination=path.join(root,'out');mkdirSync(destination);
 const adapter=line||{download:async()=>new Response('synthetic'),reply:async()=>{},profile:async()=>({displayName:'合成人員'})};
 const core=createPhotoInbox({appData,destination,line:adapter,renderer,now:clock});core.setUser(uid,{state:'approved'});
 const start=id=>({type:'postback',webhookEventId:id,replyToken:id+'-token',timestamp:clock(),source:{type:'user',userId:uid},postback:{data:'photo:start'}});
 const image=id=>({type:'message',webhookEventId:id,replyToken:id+'-token',timestamp:clock(),source:{type:'user',userId:uid},message:{id:id+'-message',type:'image',contentProvider:{type:'line'}}});
 return {root,appData,destination,adapter,core,start,image};
}

const modeFixture=fixture();modeFixture.core.ingest([modeFixture.start('restart-start')]);modeFixture.core.close();let rendered=false;
const restarted=createPhotoInbox({appData:modeFixture.appData,destination:modeFixture.destination,line:modeFixture.adapter,now:clock,renderer:async({outputPath})=>{rendered=true;writeFileSync(outputPath,'synthetic-watermark');}});restarted.ingest([modeFixture.image('restart-photo')]);await restarted.drain();const restartRow=restarted.record('restart-photo');const restart={mode:restartRow.mode,watermark:rendered,status:restartRow.status};restarted.close();

const quotaModule=path.join(here,'desktop','quota-warning.mjs');let quota={at79:false,at80:false,at95:false};if(existsSync(quotaModule)){const {quotaWarning}=await import(pathToFileURL(quotaModule).href+'?comparison='+Date.now()),limit=100*1024**2;quota={at79:quotaWarning({used:79*1024**2,limit})?.text||false,at80:quotaWarning({used:80*1024**2,limit})?.text||false,at95:quotaWarning({used:95*1024**2,limit})?.text||false};}

const fileBytes=Buffer.alloc(15*1024**2,1);let fileDownloads=0;const fileFixture=fixture({line:{reply:async()=>{},download:async()=>{fileDownloads++;return new Response(fileBytes);}}});const pdf={type:'message',webhookEventId:'pdf-15mb',timestamp:clock(),source:{type:'user',userId:uid},message:{id:'pdf-15mb-message',type:'file',fileName:'drawing.pdf',fileSize:fileBytes.length,contentProvider:{type:'line'}}};fileFixture.core.ingest([pdf]);await fileFixture.core.drain();const fileRow=fileFixture.core.record('pdf-15mb');fileFixture.core.close();
const png=(width,height)=>{const bytes=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;};
const phoneFixture=fixture({line:{reply:async()=>{},download:async()=>new Response(png(10000,5000))}});phoneFixture.core.ingest([phoneFixture.image('phone-50mp')]);await phoneFixture.core.drain();const phoneRow=phoneFixture.core.record('phone-50mp');phoneFixture.core.close();
const maliciousFixture=fixture({line:{reply:async()=>{},download:async()=>new Response(png(20000,20000))}});maliciousFixture.core.ingest([maliciousFixture.image('malicious-400mp')]);await maliciousFixture.core.drain();const maliciousRow=maliciousFixture.core.record('malicious-400mp');maliciousFixture.core.close();

let attempts=0;const countFixture=fixture({line:{reply:async()=>{},download:async()=>{attempts++;throw Error('synthetic download failure');}}});countFixture.core.settings.updatePreferences('local',uid,{mode:{count:1}});const countEvent=countFixture.image('failed-photo');countFixture.core.ingest([countFixture.start('count-start'),countEvent]);await countFixture.core.drain();const remaining=countFixture.core.mode(uid)?.remaining??null,dedup=countFixture.core.ingest([countEvent]).accepted===0,records=countFixture.core.records().filter(row=>row.id==='failed-photo').length;countFixture.core.close();

const version=JSON.parse(readFileSync(path.join(repo,'package.json'),'utf8')).version;
console.log(JSON.stringify({label,restart,quota,counterexamples:{pdf15mb:{status:fileRow.status,error:fileRow.error,downloads:fileDownloads,stored:!!fileRow.original_path},photo50mp:{status:phoneRow.status,error:phoneRow.error,stored:!!phoneRow.original_path},malicious400mp:{status:maliciousRow.status,error:maliciousRow.error,reason:maliciousRow.reason,stored:!!maliciousRow.original_path}},count:{remaining,dedup,records,attempts},version}));
