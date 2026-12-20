// Optional A18 pixel comparison. Both prior synthetic image sets and manifests must be supplied locally.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,copyFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {generateEvidence} from './generate-watermark-evidence.mjs';

const root=fileURLToPath(new URL('../docs/photo-inbox/evidence/',import.meta.url));
const oldFolder=path.join(root,'watermark-before-node'),newFolder=path.join(root,'watermark');
const tableBaselineFolder=path.join(root,'watermark-before-table');
const tableBaseline=JSON.parse(await readFile(path.join(tableBaselineFolder,'manifest.json'),'utf8'));
const temporary=await mkdtemp(path.join(os.tmpdir(),'photo-inbox-a18-'));
const old=JSON.parse(await readFile(path.join(oldFolder,'manifest.json'),'utf8'));
const fresh=await generateEvidence(temporary,{sourceFolder:oldFolder});
const hash=b=>createHash('sha256').update(b).digest('hex');
const comparison=[];
const tableComparison=[];
for(const next of fresh) {
  const before=old.find(item=>item.filename===next.filename);
  const oldBytes=await readFile(path.join(oldFolder,next.filename));
  assert.equal(hash(oldBytes),before.outputSHA256,'歷史圖與歷史 manifest 不一致');
  assert.equal(next.originalSHA256,before.originalSHA256,'比較必須使用完全相同原圖');
  assert.ok(next.originalUnchanged);assert.equal(next.missingGlyphs,0);
  assert.equal(next.width,before.width);assert.equal(next.height,before.height);
  assert.ok(next.bounds.x>=0 && next.bounds.y>=0 && next.bounds.x+next.bounds.width<=next.width && next.bounds.y+next.bounds.height<=next.height);
  const oldImage=await loadImage(oldBytes),newImage=await loadImage(await readFile(path.join(temporary,next.filename)));
  const pixels=image=>{const c=createCanvas(next.width,next.height);const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return ctx.getImageData(0,0,next.width,next.height).data;};
  const p=pixels(oldImage),q=pixels(newImage);let changedPixels=0;
  for(let i=0;i<p.length;i+=4) if(p[i]!==q[i] || p[i+1]!==q[i+1] || p[i+2]!==q[i+2] || p[i+3]!==q[i+3]) changedPixels++;
  comparison.push({filename:next.filename,oldSHA256:before.outputSHA256,newSHA256:next.outputSHA256,
    originalSHA256:next.originalSHA256,sameOriginal:true,sameDimensions:true,originalUnchanged:next.originalUnchanged,
    changedPixels,oldBounds:before.bounds,newBounds:next.bounds,missingGlyphs:next.missingGlyphs,
    reason:'System.Drawing 改為 Skia；文字量測、換行、反鋸齒及 PNG 編碼不同，故輸出雜湊與文字框尺寸改變。欄位、位置、底框與 LOGO 設定相同。'});
  const tableBefore=tableBaseline.find(item=>item.filename===next.filename);
  const tableOldBytes=await readFile(path.join(tableBaselineFolder,next.filename));
  assert.equal(hash(tableOldBytes),tableBefore.outputSHA256);
  assert.equal(tableBefore.originalSHA256,next.originalSHA256);
  const tablePixels=pixels(await loadImage(tableOldBytes));let tableChangedPixels=0;
  for(let i=0;i<q.length;i+=4) if(tablePixels[i]!==q[i] || tablePixels[i+1]!==q[i+1] || tablePixels[i+2]!==q[i+2] || tablePixels[i+3]!==q[i+3]) tableChangedPixels++;
  if(!next.tableRows) assert.equal(tableChangedPixels,0,'色塊與無底框像素必須不變');
  tableComparison.push({filename:next.filename,oldSHA256:tableBefore.outputSHA256,newSHA256:next.outputSHA256,
    originalSHA256:next.originalSHA256,sameOriginal:true,sameDimensions:next.width===tableBefore.width && next.height===tableBefore.height,
    changedPixels:tableChangedPixels,oldBounds:tableBefore.bounds,newBounds:next.bounds,
    ...(next.tableRows?{tableRows:next.tableRows}:{}),
    reason:next.tableRows?'表格依實際字形 bounding box、每列上下內距及線寬排版，包含換行；取消 top 基線的固定列高。':'色塊／無底框維持相同像素。'});
  await copyFile(path.join(temporary,next.filename),path.join(newFolder,next.filename));
}
for(const name of ['manifest.json','landscape.png','portrait.png','logo.png']) await copyFile(path.join(temporary,name),path.join(newFolder,name));
await writeFile(path.join(root,'watermark-node-comparison.json'),JSON.stringify({baselineFolder:path.basename(oldFolder),cases:comparison},null,2)+'\n');
await writeFile(path.join(root,'watermark-table-comparison.json'),JSON.stringify({baselineFolder:path.basename(tableBaselineFolder),cases:tableComparison},null,2)+'\n');
for(const filename of ['top-right-table-landscape.png','middle-right-table-portrait.png','bottom-right-table-landscape.png','free-none-portrait.png']) {
  const images=await Promise.all([oldFolder,newFolder].map(folder=>readFile(path.join(folder,filename)).then(loadImage)));
  const c=createCanvas(images[0].width*2,images[0].height),ctx=c.getContext('2d');
  ctx.drawImage(images[0],0,0);ctx.drawImage(images[1],images[0].width,0);
  await writeFile(path.join(root,'compare-'+filename),await c.encode('png'));
  if(filename.includes('-table-')) {
    const prior=await loadImage(await readFile(path.join(tableBaselineFolder,filename)));
    ctx.drawImage(prior,0,0);
    await writeFile(path.join(root,'compare-table-fix-'+filename),await c.encode('png'));
  }
}
console.log(JSON.stringify({cases:comparison.length,sameOriginals:comparison.every(c=>c.sameOriginal),sameDimensions:comparison.every(c=>c.sameDimensions),missingGlyphs:0,tableCases:tableComparison.filter(c=>c.tableRows).length,unchangedOtherStyles:tableComparison.filter(c=>!c.tableRows).every(c=>c.changedPixels===0)}));
