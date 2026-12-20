import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtemp,rm,readFile,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {renderWatermark} from '../photo-inbox/watermark.mjs';
import {syntheticImages,evidenceTemplate,generateEvidence} from '../photo-inbox/generate-watermark-evidence.mjs';
import {watermarkFont} from '../photo-inbox/watermark-font.mjs';
import {createCanvas,loadImage} from '@napi-rs/canvas';

const windows=process.platform==='win32';
async function jpegWithExifOrientation6(){
  const canvas=createCanvas(120,80),ctx=canvas.getContext('2d');ctx.fillStyle='#c33';ctx.fillRect(0,0,60,80);ctx.fillStyle='#36c';ctx.fillRect(60,0,60,80);
  const jpeg=await canvas.encode('jpeg',{quality:92}),exif=Buffer.alloc(32);exif.write('Exif\0\0',0,'binary');exif.write('II',6);exif.writeUInt16LE(42,8);exif.writeUInt32LE(8,10);exif.writeUInt16LE(1,14);exif.writeUInt16LE(0x112,16);exif.writeUInt16LE(3,18);exif.writeUInt32LE(1,20);exif.writeUInt16LE(6,24);exif.writeUInt32LE(0,28);
  const segment=Buffer.alloc(exif.length+4);segment[0]=0xff;segment[1]=0xe1;segment.writeUInt16BE(exif.length+2,2);exif.copy(segment,4);return Buffer.concat([jpeg.subarray(0,2),segment,jpeg.subarray(2)]);
}
// Observe the actual canvas draw calls, independently of renderer layout metadata.
async function captureTableDraws(render) {
  const prototype=Object.getPrototypeOf(createCanvas(1,1).getContext('2d'));
  const fillText=prototype.fillText,strokeRect=prototype.strokeRect;
  const ink=[],edges=[];
  prototype.fillText=function(text,x,y,...rest) {
    const m=this.measureText(text);
    if(text.trim()) ink.push({text,left:x-m.actualBoundingBoxLeft,right:x+m.actualBoundingBoxRight,
      top:y-m.actualBoundingBoxAscent,bottom:y+m.actualBoundingBoxDescent});
    return fillText.call(this,text,x,y,...rest);
  };
  prototype.strokeRect=function(x,y,w,h) {
    const half=this.lineWidth/2;
    edges.push({left:x-half,right:x+w+half,top:y-half,bottom:y+half},
      {left:x-half,right:x+w+half,top:y+h-half,bottom:y+h+half},
      {left:x-half,right:x+half,top:y-half,bottom:y+h+half},
      {left:x+w-half,right:x+w+half,top:y-half,bottom:y+h+half});
    return strokeRect.call(this,x,y,w,h);
  };
  try {return {result:await render(),ink,edges};}
  finally {prototype.fillText=fillText;prototype.strokeRect=strokeRect;}
}
for(const orientation of ['portrait','landscape']) {
  test(`A18：${orientation} 表格實際文字 bounding box 與所有框線含線寬不重疊，換行保留內距`,{skip:!windows},async(t)=>{
    const folder=await mkdtemp(path.join(tmpdir(),'wm-'));
    t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
    for(const [i,settings] of [{fontSize:24,lineSpacing:1.2,bold:false},
      {fontSize:60,lineSpacing:1,bold:true},{fontSize:150,lineSpacing:1,scale:200,bold:false}].entries()) {
      const template=structuredClone(evidenceTemplate);
      template.fields.find(f=>f.id==='logo').enabled=false;
      template.appearance={...template.appearance,...settings,background:'table',position:orientation==='portrait'?'middle-right':'bottom-right',color:'#182333'};
      const {result,ink,edges}=await captureTableDraws(()=>renderWatermark({inputPath:path.join(folder,`${orientation}.png`),
        outputPath:path.join(folder,`table-${i}.jpg`),template,receivedAt:Date.UTC(2026,10,28,1,2,3),
        values:{project:'工程名稱 Agjy 測試\n第二行（含英文下降部）',custom:'長中文換行測試：'+evidenceTemplate.fields[3].defaultValue}}));
      assert.ok(ink.length>result.rows,'必須實際涵蓋換行');
      assert.ok(edges.length>=result.rows*4);
      for(const box of ink) {
        assert.ok(box.left>=result.bounds.x && box.right<=result.bounds.x+result.bounds.width);
        assert.ok(box.top>=result.bounds.y && box.bottom<=result.bounds.y+result.bounds.height);
        for(const edge of edges) {
          const gapX=Math.max(edge.left-box.right,box.left-edge.right);
          const gapY=Math.max(edge.top-box.bottom,box.top-edge.bottom);
          assert.ok(Math.max(gapX,gapY)>=1,`框線穿字或無內距：${box.text} ${JSON.stringify({box,edge})}`);
        }
      }
      for(let j=1;j<ink.length;j++) assert.ok(ink[j].top>=ink[j-1].bottom-0.001,'換行字形不得互疊');
    }
  });
}
test('A18：直橫式長中文、自訂欄位、九宮格、自由位置、三底框、LOGO輸出不超界且原圖SHA不變',{skip:!windows},async(t)=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));const results=await generateEvidence(folder);
  assert.equal(results.length,10);
  for(const out of results) {
    const jpeg=await readFile(path.join(folder,out.filename));
    assert.deepEqual([...jpeg.subarray(0,2)],[0xff,0xd8]);
    const decoded=await loadImage(jpeg);assert.equal(decoded.width,out.width);assert.equal(decoded.height,out.height);
    assert.ok(out.originalUnchanged);assert.ok(out.fontSize>0);
    assert.equal(out.missingGlyphs,0);assert.ok(out.checkedGlyphs>50);
    assert.match(out.fontFile,/^msjh(bd)?\.ttc$/);assert.match(out.fontSHA256,/^[a-f0-9]{64}$/);
    assert.ok(out.bounds.x>=0 && out.bounds.y>=0);
    assert.ok(out.bounds.x+out.bounds.width<=out.width+0.01);
    assert.ok(out.bounds.y+out.bounds.height<=out.height+0.01);
  }
});
test('#26：左上、正中、右下與自由拖放都把 LOGO 放在文字左側，整組遵守最大寬高',{skip:!windows},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
  const logo=(await readFile(path.join(folder,'logo.png'))).toString('base64');
  const cases=[['top-left','landscape','none'],['middle-center','portrait','block'],['bottom-right','landscape','table'],['free','portrait','block']];
  const points=[];
  for(const [i,[position,orientation,background]] of cases.entries()){
    const template=structuredClone(evidenceTemplate);template.logo={data:logo,width:18,opacity:.8,position:'不是合法舊位置'};template.appearance={...template.appearance,position,background,x:.27,y:.63,maxWidthRatio:.45,maxHeightRatio:.4};
    const out=await renderWatermark({inputPath:path.join(folder,orientation+'.png'),outputPath:path.join(folder,`issue26-${i}.jpg`),template,receivedAt:0,values:{custom:'LOGO 與文字共同縮放測試'.repeat(8)}});
    assert.ok(out.logoBounds);assert.ok(out.logoBounds.x+out.logoBounds.width<=out.textBounds.x+.01,'LOGO 必須在文字左邊');
    assert.ok(out.logoBounds.y>=out.bounds.y&&out.logoBounds.y+out.logoBounds.height<=out.bounds.y+out.bounds.height+.01);
    assert.ok(out.textBounds.x>=out.bounds.x&&out.textBounds.x+out.textBounds.width<=out.bounds.x+out.bounds.width+.01);
    assert.ok(out.bounds.width<=out.width*.45+.01);assert.ok(out.bounds.height<=out.height*.4+.01);
    points.push([out.bounds.x,out.bounds.y]);
  }
  assert.equal(new Set(points.map(point=>point.join(','))).size,4,'四種位置必須實際改變整組座標');
});
test('#26：沒有 LOGO、刪除 LOGO 欄位或取消顯示時維持既有純文字版面',{skip:!windows},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);const inputPath=path.join(folder,'landscape.png');
  const hidden=structuredClone(evidenceTemplate);hidden.fields.find(field=>field.id==='logo').enabled=false;hidden.logo.data=(await readFile(path.join(folder,'logo.png'))).toString('base64');
  const removed=structuredClone(hidden);removed.fields=removed.fields.filter(field=>field.id!=='logo');
  const a=await renderWatermark({inputPath,outputPath:path.join(folder,'hidden.jpg'),template:hidden,receivedAt:0});
  const b=await renderWatermark({inputPath,outputPath:path.join(folder,'removed.jpg'),template:removed,receivedAt:0});
  assert.deepEqual(a.bounds,b.bounds);assert.equal(a.logoBounds,null);assert.equal(b.logoBounds,null);assert.deepEqual(await readFile(path.join(folder,'hidden.jpg')),await readFile(path.join(folder,'removed.jpg')));
});
test('#26：舊快照的拍攝者與 logo.position 仍可正常出圖',{skip:!windows},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);const template=structuredClone(evidenceTemplate);
  template.fields.splice(1,0,{id:'sender',label:'拍攝者',enabled:true,showLabel:true});template.fields.find(field=>field.id==='logo').enabled=false;template.logo.position='舊版任意值';template.appearance.background='table';
  const observed=await captureTableDraws(()=>renderWatermark({inputPath:path.join(folder,'portrait.png'),outputPath:path.join(folder,'legacy-snapshot.jpg'),template,receivedAt:0,senderName:'快照人員'}));
  assert.ok(observed.ink.some(item=>item.text.includes('拍攝者：快照人員')));assert.ok((await stat(path.join(folder,'legacy-snapshot.jpg'))).size>0);
});

test('A18：實際中文字形存在且輪廓不同，缺字拒絕輸出而非方塊',{skip:!windows},async(t)=>{
  const text='收到時間工程名稱位置工項查驗長中文合成人員甲';
  for(const bold of [false,true]) {
    const face=await watermarkFont('Microsoft JhengHei',bold,text);
    assert.ok(face.checkedGlyphs>15);
    const paths=[...'收到時間工程'].map(c=>{
      const glyph=face.font.glyphForCodePoint(c.codePointAt(0));
      assert.notEqual(glyph.id,0);assert.ok(glyph.path.commands.length>0);
      return glyph.path.toSVG();
    });
    assert.equal(new Set(paths).size,paths.length,'不可全部落到相同方塊字形');
  }
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
  const outputPath=path.join(folder,'missing.jpg');
  const template=structuredClone(evidenceTemplate);template.fields.find(f=>f.id==='logo').enabled=false;
  await assert.rejects(renderWatermark({inputPath:path.join(folder,'portrait.png'),outputPath,template,receivedAt:0,values:{custom:'\u{10ffff}'}}),/指定字型缺字：U\+10FFFF/);
  await assert.rejects(stat(outputPath),{code:'ENOENT'});
});
test('A18：不存在的字型、無效圖片及覆寫原圖均失敗，原圖仍不變',{skip:!windows},async(t)=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
  const inputPath=path.join(folder,'landscape.png'),outputPath=path.join(folder,'out.jpg');
  const bytes=await readFile(inputPath),hash=b=>createHash('sha256').update(b).digest('hex');
  await assert.rejects(renderWatermark({inputPath,outputPath:inputPath,template:evidenceTemplate,receivedAt:0}),/不得覆蓋原圖/);
  const template=structuredClone(evidenceTemplate);template.logo={};template.fields.find(f=>f.id==='logo').enabled=false;template.appearance.fontFamily='NoSuchFont-Synthetic';
  await assert.rejects(renderWatermark({inputPath,outputPath,template,receivedAt:0}),/指定字型未安裝/);
  await writeFile(path.join(folder,'broken.png'),'invalid');
  await assert.rejects(renderWatermark({inputPath:path.join(folder,'broken.png'),outputPath,template:evidenceTemplate,receivedAt:0}));
  assert.equal(hash(await readFile(inputPath)),hash(bytes));
});
test('手機直拍 EXIF orientation=6 會轉成直式像素後再加浮水印',{skip:!windows},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-exif-'));t.after(()=>rm(folder,{recursive:true,force:true}));const inputPath=path.join(folder,'portrait-exif.jpg'),outputPath=path.join(folder,'portrait-watermark.jpg');await writeFile(inputPath,await jpegWithExifOrientation6());
  const template=structuredClone(evidenceTemplate);template.fields.find(f=>f.id==='logo').enabled=false;const result=await renderWatermark({inputPath,outputPath,template,receivedAt:0});assert.deepEqual([result.width,result.height],[80,120]);const decoded=await loadImage(await readFile(outputPath));assert.deepEqual([decoded.width,decoded.height],[80,120]);
});
test('A18：輸出目的地已存在時拒絕覆寫',{skip:!windows},async(t)=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
  const inputPath=path.join(folder,'portrait.png'),outputPath=path.join(folder,'out.jpg');
  await writeFile(outputPath,'existing');
  const template=structuredClone(evidenceTemplate);template.fields.find(f=>f.id==='logo').enabled=false;
  await assert.rejects(renderWatermark({inputPath,outputPath,template,receivedAt:0}),/浮水印失敗/);
  assert.equal(await readFile(outputPath,'utf8'),'existing');
});
test('#24：沒有 receivedAt 或 logo 仍正常產生，收到時間改名會用新名稱',{skip:!windows},async(t)=>{
 const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);const inputPath=path.join(folder,'portrait.png');
 const renamed=structuredClone(evidenceTemplate);renamed.fields.find(f=>f.id==='receivedAt').label='拍照時間';renamed.fields.find(f=>f.id==='logo').enabled=false;renamed.appearance.background='table';
 const observed=await captureTableDraws(()=>renderWatermark({inputPath,outputPath:path.join(folder,'renamed.jpg'),template:renamed,receivedAt:0}));assert.ok(observed.ink.some(item=>item.text.includes('拍照時間')));assert.equal(observed.ink.some(item=>item.text.includes('收到時間')),false);
 const without=structuredClone(evidenceTemplate);without.fields=without.fields.filter(f=>!['receivedAt','logo'].includes(f.id));const result=await renderWatermark({inputPath,outputPath:path.join(folder,'without-system.jpg'),template:without,receivedAt:0});assert.equal(result.rows,without.fields.filter(f=>f.enabled!==false).length);assert.ok((await stat(path.join(folder,'without-system.jpg'))).size>0);
});
test('A10/A18：JPEG 編碼超過剩餘額度時不建立輸出檔且原圖不變',{skip:!windows},async(t)=>{
  const folder=await mkdtemp(path.join(tmpdir(),'wm-'));t.after(()=>rm(folder,{recursive:true,force:true}));await syntheticImages(folder);
  const inputPath=path.join(folder,'portrait.png'),outputPath=path.join(folder,'quota-rejected.jpg');
  const before=await readFile(inputPath);
  const template=structuredClone(evidenceTemplate);template.fields.find(f=>f.id==='logo').enabled=false;
  await assert.rejects(renderWatermark({inputPath,outputPath,template,receivedAt:0,maxOutputBytes:1}),/浮水印輸出超過本機暫存剩餘額度/);
  await assert.rejects(stat(outputPath),{code:'ENOENT'});
  assert.deepEqual(await readFile(inputPath),before);
});
