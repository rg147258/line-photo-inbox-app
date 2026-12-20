import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';

const coreArgument=process.argv.find(value=>value.startsWith('--core='))?.slice(7);
if(!coreArgument)throw Error('請提供 --core=core.mjs');
const {createPhotoInbox}=await import(pathToFileURL(path.resolve(coreArgument)).href+'?benchmark='+Date.now());
const root=mkdtempSync(path.join(os.tmpdir(),'issue39-benchmark-')),appData=path.join(root,'data'),staging=path.join(appData,'staging'),destination=path.join(root,'out');
mkdirSync(staging,{recursive:true});mkdirSync(destination);
for(let index=0;index<3000;index++)writeFileSync(path.join(staging,`synthetic-${String(index).padStart(4,'0')}.bin`),'x');
let tick=1806336000000;const api=createPhotoInbox({appData,destination,now:()=>tick,line:{download:async()=>new Response('synthetic'),reply:async()=>{}}});api.setUser('synthetic-benchmark-user',{state:'approved'});
const samples=[];
for(let index=0;index<30;index++){
 const event={type:'message',webhookEventId:`benchmark-${index}`,timestamp:tick++,source:{type:'user',userId:'synthetic-benchmark-user'},message:{id:`message-${index}`,type:'text',text:'相同的合成測試資料'}};
 const start=performance.now();api.ingest([event]);samples.push(performance.now()-start);
}
api.close();
const sorted=[...samples].sort((a,b)=>a-b),average=samples.reduce((sum,value)=>sum+value,0)/samples.length;
console.log(JSON.stringify({files:3000,events:samples.length,averageMs:Number(average.toFixed(3)),medianMs:Number(sorted[Math.floor(sorted.length/2)].toFixed(3)),minMs:Number(sorted[0].toFixed(3)),maxMs:Number(sorted.at(-1).toFixed(3)),fixture:root}));
