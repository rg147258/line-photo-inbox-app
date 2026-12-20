import {createCanvas} from '@napi-rs/canvas';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {renderWatermark} from './watermark.mjs';

export async function syntheticImages(folder) {
  await mkdir(folder,{recursive:true});
  const images=[{path:path.resolve(folder,'landscape.png'),width:1000,height:650},{path:path.resolve(folder,'portrait.png'),width:650,height:1000},{path:path.resolve(folder,'logo.png'),width:160,height:100}];
  for(const entry of images) {
    const canvas=createCanvas(entry.width,entry.height),ctx=canvas.getContext('2d');
    ctx.fillStyle='#355B6D';ctx.fillRect(0,0,entry.width,entry.height);
    ctx.fillStyle='#BECFBD';ctx.fillRect(0,Math.floor(entry.height*0.65),entry.width,Math.floor(entry.height*0.35));
    ctx.strokeStyle='#E1E1E1';ctx.lineWidth=3;
    ctx.strokeRect(Math.floor(entry.width*0.2),Math.floor(entry.height*0.15),Math.floor(entry.width*0.6),Math.floor(entry.height*0.55));
    await writeFile(entry.path,await canvas.encode('png'));
  }
  return images;
}
export const evidenceTemplate={fields:[{id:'receivedAt',label:'錯誤標籤不能取代收到時間',enabled:true},{id:'project',label:'工程名稱',defaultValue:'合成示範工程',enabled:true},{id:'location',label:'位置／工項',defaultValue:'地下一層／排水查驗',enabled:true},{id:'custom',label:'查驗項目',defaultValue:'這是合成的長中文欄位，用來確認直式與橫式照片都會自動換行並完整顯示，不代表真實現場已查驗或完成。',enabled:true},{id:'note',label:'備註',defaultValue:'資料僅為測試，未經現場核實',enabled:false},{id:'logo',label:'LOGO',enabled:true}],appearance:{position:'bottom-right',fontFamily:'Microsoft JhengHei',fontSize:24,background:'block',backgroundOpacity:0.6,margin:18,maxWidthRatio:0.5,maxHeightRatio:0.5},logo:{width:12,opacity:0.8}};
export async function generateEvidence(folder,{sourceFolder}={}) {
  await syntheticImages(folder);
  // Repair comparisons must decode the exact same original bytes as the old renderer.
  if(sourceFolder) for(const name of ['landscape.png','portrait.png','logo.png']) await copyFile(path.join(sourceFolder,name),path.join(folder,name));
  const logo=(await readFile(path.join(folder,'logo.png'))).toString('base64');
  const positions=['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right','free'];
  const results=[];
  for(const [i,pos] of positions.entries()) {
    const orientation=i%2?'portrait':'landscape',background=['none','block','table'][i%3];
    const template=structuredClone(evidenceTemplate);template.appearance={...template.appearance,position:pos,background,x:0.3,y:0.4,color:background==='table'?'#182333':'#FFFFFF',scale:i%2?'medium':110,bold:i%2===0};template.logo.data=logo;template.logo.position=i%2?'舊位置無效值':'top-right';
    const filename=`${pos}-${background}-${orientation}.jpg`;
    const inputPath=path.join(folder,`${orientation}.png`),outputPath=path.join(folder,filename);
    const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
    const before=hash(await readFile(inputPath));
    const out=await renderWatermark({inputPath,outputPath,template,receivedAt:Date.UTC(2026,10,28,1,2,3),senderName:'合成人員甲',values:{custom:'自訂欄位值：'+evidenceTemplate.fields[3].defaultValue}});
    results.push({filename,...out,path:filename,originalSHA256:before,originalUnchanged:before===hash(await readFile(inputPath)),outputSHA256:hash(await readFile(outputPath))});
  }
  await writeFile(path.join(folder,'manifest.json'),JSON.stringify(results,null,2)+'\n');
  return results;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const results=await generateEvidence(path.resolve(process.argv[2] || 'docs/photo-inbox/evidence/watermark'));
  console.log(JSON.stringify({generated:results.length,originalsUnchanged:results.every(r=>r.originalUnchanged)}));
}
