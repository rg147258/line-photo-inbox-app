import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHmac,createHash} from 'node:crypto';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {Readable} from 'node:stream';
import {createCanvas,loadImage} from '@napi-rs/canvas';

async function noisyCameraJpeg(width=2364,height=1774){
 const canvas=createCanvas(width,height),ctx=canvas.getContext('2d'),pixels=ctx.createImageData(width,height);let state=0x5eed1234;
 for(let i=0;i<pixels.data.length;i+=4){state=(Math.imul(state,1664525)+1013904223)>>>0;pixels.data[i]=state&255;pixels.data[i+1]=(state>>>8)&255;pixels.data[i+2]=(state>>>16)&255;pixels.data[i+3]=255;}
 ctx.putImageData(pixels,0,0);return canvas.encode('jpeg',92);
}

test('update transaction rejects webhook acknowledgments and preserves pending work until commit',async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'pi-update-gate-')),destination=path.join(root,'out');mkdirSync(destination);let accepting=false;
 let releaseDownload;const downloadGate=new Promise(resolve=>{releaseDownload=resolve;});
 const secret='synthetic-transaction-secret',service=createPhotoService({appData:path.join(root,'data'),destination,accountId:'local',channelSecret:secret,allowNetwork:false,accepting:()=>accepting,line:{profile:async()=>({displayName:'合成使用者'}),reply:async()=>{},download:async()=>{await downloadGate;return new Response(Buffer.from('Synthetic original file.'));}}});
 t.after(()=>service.close());service.core.setUser('synthetic-update-user',{state:'approved'});
 const body=JSON.stringify({destination:'local',events:[{type:'message',webhookEventId:'synthetic-update-text',timestamp:Date.now(),source:{type:'user',userId:'synthetic-update-user'},message:{id:'synthetic-message',type:'text',text:'Synthetic durable transaction receipt.'}}]});
 async function invoke(method='POST',signature=createHmac('sha256',secret).update(body).digest('base64')){
  const req=Readable.from([Buffer.from(body)]);Object.assign(req,{method,url:'/webhook',headers:{'x-line-signature':signature}});
  const res={headersSent:false,statusCode:200,setHeader(){},end(){this.ended=true;},destroy(){throw Error('unexpected response destruction');}};
  await service.handler(req,res);assert.equal(res.ended,true);return res.statusCode;
 }
 assert.equal(await invoke(),503);assert.deepEqual(service.core.records(),[]);
 assert.equal(await invoke('GET'),404,'installer can probe the listener without opening an ingestion transaction');
 accepting=true;assert.equal(await invoke('POST','invalid'),401);assert.deepEqual(service.core.records(),[]);
 assert.equal(await invoke(),200);assert.equal(service.core.records().length,1);assert.equal(service.core.records()[0].status,'pending');
 accepting=false;await service.stop();assert.equal(service.core.records()[0].status,'pending','rollback stop does not execute transaction-era work');
 accepting=true;await service.core.drain();
 service.core.ingest([{type:'message',webhookEventId:'synthetic-inflight-file',timestamp:Date.now(),source:{type:'user',userId:'synthetic-update-user'},message:{id:'synthetic-file',type:'file',fileName:'fixture.pdf'}}]);
 const inflight=service.core.drain();accepting=false;let stopped=false;const stopping=service.stop().then(()=>{stopped=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(stopped,false,'pause waits for work already in flight before closing SQLite');
 releaseDownload();await Promise.all([inflight,stopping]);assert.equal(service.core.records().at(-1).status,'saved');
});

test('大型高雜訊相機照不再落入 image_unavailable，並分開發布 LINE 大圖與預覽圖',{skip:process.platform!=='win32'},async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-camera-jpeg-')),destination=path.join(root,'out');mkdirSync(destination);let time=1806336000000;
 const original=await noisyCameraJpeg(),replies=[],user='U'+'9'.repeat(32);
 const service=createPhotoService({appData:path.join(root,'data'),destination,accountId:'synthetic-account',channelSecret:'synthetic-secret',now:()=>time,publicBaseUrl:'https://synthetic.invalid',line:{download:async()=>new Response(original),reply:async(token,messages)=>replies.push(messages),profile:async()=>({displayName:'高雜訊測試人員'})}});
 t.after(()=>service.close());service.core.setUser(user,{state:'approved'});const {port}=await service.start();const local=`http://127.0.0.1:${port}`;
 service.core.ingest([{type:'postback',webhookEventId:'camera-start',replyToken:'camera-start-token',timestamp:time,source:{type:'user',userId:user},postback:{data:'photo:start'}},{type:'message',webhookEventId:'camera-picture',replyToken:'camera-picture-token',timestamp:time,source:{type:'user',userId:user},message:{type:'image',id:'987654321'}}]);
 await service.core.drain();
 const record=service.core.records().find(row=>row.id==='camera-picture');
 assert.equal(record.reply_status,'sent');
 assert.match(record.watermark_path,/_浮水印\.jpg$/);
 assert.deepEqual(readFileSync(record.original_path),original,'LINE 下載的原圖位元不得改動');
 const saved=await loadImage(readFileSync(record.watermark_path));assert.deepEqual([saved.width,saved.height],[2364,1774]);
 const message=replies.at(-1)[0];assert.notEqual(message.originalContentUrl,message.previewImageUrl);
 const large=await fetch(local+new URL(message.originalContentUrl).pathname),preview=await fetch(local+new URL(message.previewImageUrl).pathname);
 const largeBytes=Buffer.from(await large.arrayBuffer()),previewBytes=Buffer.from(await preview.arrayBuffer());
 assert.equal(large.headers.get('content-type'),'image/jpeg');assert.equal(preview.headers.get('content-type'),'image/jpeg');
 assert.ok(largeBytes.length<=10*1024*1024);assert.ok(previewBytes.length<=1024*1024);
 const previewImage=await loadImage(previewBytes);assert.ok(Math.max(previewImage.width,previewImage.height)<=1024);
});

test('Bug A 真實 LINE destination：botInfo 識別後 Verify、文字與圖片可收件，其他 bot 拒絕',async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-real-line-')),destination=path.join(root,'out');mkdirSync(destination);
 const secret='real-shape-secret',bot='U'+'a'.repeat(32),other='U'+'b'.repeat(32),user='U'+'c'.repeat(32);
 const line={botInfo:async()=>({userId:bot,basicId:'@123abc',displayName:'合成官方帳號',chatMode:'chat',markAsReadMode:'auto'}),profile:async()=>({displayName:'合成使用者'}),reply:async()=>{},download:async()=>new Response(Buffer.from('synthetic image'))};
 const service=createPhotoService({appData:path.join(root,'data'),destination,channelSecret:secret,line});t.after(()=>service.close());
 const {port}=await service.start(),url=`http://127.0.0.1:${port}/webhook`;
 const post=body=>{const raw=JSON.stringify(body);return fetch(url,{method:'POST',headers:{'content-type':'application/json','x-line-signature':createHmac('sha256',secret).update(raw).digest('base64')},body:raw});};
 assert.equal((await post({destination:bot,events:[]})).status,200,'LINE Developers Verify 的空 events 必須成功');
 const text={type:'message',webhookEventId:'01REALTEXT',deliveryContext:{isRedelivery:false},timestamp:Date.now(),source:{type:'user',userId:user},replyToken:'0'.repeat(32),mode:'active',message:{id:'1001',type:'text',quoteToken:'q',text:'真實格式文字'}};
 assert.equal((await post({destination:bot,events:[text]})).status,200);assert.equal(service.core.getUser(user).state,'pending');
 service.core.setUser(user,{name:'既有核准者',state:'approved'});
 const image={...text,webhookEventId:'01REALIMAGE',message:{id:'1002',type:'image',quoteToken:'q',contentProvider:{type:'line'}}};
 assert.equal((await post({destination:bot,events:[image]})).status,200);assert.ok(service.core.records().some(row=>row.id==='01REALIMAGE'));
 assert.equal((await post({destination:other,events:[{...text,webhookEventId:'01WRONGBOT'}]})).status,503);assert.ok(!service.core.records().some(row=>row.id==='01WRONGBOT'));
});

test('Bug A 帳號識別尚未完成：Verify 仍回 200，有事件則回 503 交由 LINE 重送',async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-line-pending-')),destination=path.join(root,'out');mkdirSync(destination);
 const secret='pending-account-secret',bot='U'+'d'.repeat(32);
 const service=createPhotoService({appData:path.join(root,'data'),destination,channelSecret:secret,line:{botInfo:async()=>{throw Object.assign(Error('rejected'),{code:'LINE_HTTP_401'});},reply:async()=>{},download:async()=>new Response('x')}});t.after(()=>service.close());
 const {port}=await service.start(),url=`http://127.0.0.1:${port}/webhook`;
 const post=async events=>{const raw=JSON.stringify({destination:bot,events});return fetch(url,{method:'POST',headers:{'x-line-signature':createHmac('sha256',secret).update(raw).digest('base64')},body:raw});};
 assert.equal((await post([])).status,200);
 assert.equal((await post([{type:'message',webhookEventId:'01RETRY',timestamp:Date.now(),source:{type:'user',userId:'U'+'e'.repeat(32)},message:{id:'1003',type:'text',text:'不得靜默丟棄'}}])).status,503);
 assert.deepEqual(service.core.records(),[]);
});

test('Bug A 舊 local 資料相容：取得真實 bot userId 後仍沿用既有核准與收件',async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-local-compat-')),appData=path.join(root,'data'),destination=path.join(root,'out');mkdirSync(destination);
 const user='U'+'1'.repeat(32),bot='U'+'2'.repeat(32),secret='compat-secret';
 const old=createPhotoService({appData,destination,accountId:'local',channelSecret:secret,line:{reply:async()=>{},download:async()=>new Response('old')}});old.core.setUser(user,{name:'舊版已核准',state:'approved'});old.core.ingest([{type:'message',webhookEventId:'legacy-local-event',timestamp:1,source:{type:'user',userId:user},message:{id:'1',type:'text',text:'舊資料'}}]);await old.close();
 const service=createPhotoService({appData,destination,channelSecret:secret,line:{botInfo:async()=>({userId:bot}),reply:async()=>{},download:async()=>new Response('new')}});t.after(()=>service.close());
 const {port}=await service.start(),event={type:'message',webhookEventId:'new-real-event',timestamp:Date.now(),source:{type:'user',userId:user},message:{id:'2',type:'text',text:'新資料'}};const body=JSON.stringify({destination:bot,events:[event]});
 assert.equal((await fetch(`http://127.0.0.1:${port}/webhook`,{method:'POST',headers:{'x-line-signature':createHmac('sha256',secret).update(body).digest('base64')},body})).status,200);
 assert.equal(service.core.getUser(user).name,'舊版已核准');assert.equal(service.core.getUser(user).state,'approved');
 assert.deepEqual(service.core.records().map(row=>row.id).sort(),['legacy-local-event','new-real-event']);
});
test('A04 A09 A13 小型手機截圖仍可用 JPG 浮水印回傳，只有 mock LINE 與 loopback',{skip:process.platform!=='win32'},async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'photo-service-'));const destination=path.join(root,'out');mkdirSync(destination);let time=1806336000000;
 const screenshot=createCanvas(1179,2556),screen=screenshot.getContext('2d');screen.fillStyle='#f4f6f8';screen.fillRect(0,0,1179,2556);screen.fillStyle='#2673d9';screen.fillRect(0,0,1179,180);screen.fillStyle='#ffffff';for(let y=260;y<2350;y+=180)screen.fillRect(70,y,1039,120);const original=await screenshot.encode('png');const replies=[];
 const user='U'+'a'.repeat(32);const service=createPhotoService({appData:path.join(root,'data'),destination,accountId:'synthetic-account',channelSecret:'synthetic-secret',now:()=>time,publicBaseUrl:'https://synthetic.invalid',line:{download:async()=>new Response(original),reply:async(token,messages)=>replies.push(messages),profile:async()=>({displayName:'合成拍攝者'})}});
 t.after(()=>service.close());service.core.setUser(user,{state:'approved'});const {port}=await service.start();const local=`http://127.0.0.1:${port}`;
 const events=[{type:'postback',webhookEventId:'synthetic-start',replyToken:'synthetic-start-token',timestamp:time,source:{type:'user',userId:user},postback:{data:'photo:start'}},{type:'message',webhookEventId:'synthetic-picture',replyToken:'synthetic-picture-token',timestamp:time,source:{type:'user',userId:user},message:{type:'image',id:'123'}}];
 const body=JSON.stringify({destination:'synthetic-account',events});const signature=createHmac('sha256','synthetic-secret').update(body).digest('base64');
 assert.equal((await fetch(local+'/webhook',{method:'POST',headers:{'x-line-signature':signature},body})).status,200);await service.core.drain();
 const record=service.core.records().at(-1);assert.equal(record.status,'saved');assert.equal(record.reply_status,'sent');assert.equal(replies[1][0].type,'image');
 const digest=b=>createHash('sha256').update(b).digest('hex');assert.equal(digest(readFileSync(record.original_path)),digest(original));
 const imageUrl=new URL(replies[1][0].originalContentUrl);assert.equal(imageUrl.protocol,'https:');
 const jpeg=await fetch(local+imageUrl.pathname);assert.equal(jpeg.status,200);assert.equal(jpeg.headers.get('Content-Type'),'image/jpeg');assert.deepEqual([...Buffer.from(await jpeg.arrayBuffer()).subarray(0,2)],[0xff,0xd8]);
 for(const route of ['/api','/settings','/photo-inbox.sqlite','/original/'+path.basename(record.original_path)])assert.equal((await fetch(local+route)).status,404);
 const signedWrong=JSON.stringify({destination:'other-account',events});assert.equal((await fetch(local+'/webhook',{method:'POST',headers:{'x-line-signature':createHmac('sha256','synthetic-secret').update(signedWrong).digest('base64')},body:signedWrong})).status,503);
 time+=24*3600000;assert.equal((await fetch(local+imageUrl.pathname)).status,404);
 assert.equal(service.status().connection.tunnel,'disabled');assert.equal(service.richMenu.areas.length,3);
 assert.equal(service.exportErrors().length,0);
});
