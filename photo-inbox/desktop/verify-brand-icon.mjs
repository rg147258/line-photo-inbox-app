// 僅供明確的合成桌面驗證呼叫；檢視面板不是新增產品主題。
import path from 'node:path';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const asset=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../assets/app.png');
export async function verifyBrandIcon({app,win,evidence}){
 const bytes=await readFile(asset),hash=createHash('sha256').update(bytes).digest('hex');
 const baseline=new URL('../../docs/photo-inbox/evidence/issue26/三種配色/圖示/靛藍/',import.meta.url);
 assert.deepEqual(bytes,await readFile(new URL('app.png',baseline)),'正式 PNG 必須與 #26 靛藍 A 版逐位元組相同');
 assert.deepEqual(await readFile(new URL('../assets/app.ico',import.meta.url)),await readFile(new URL('app.ico',baseline)),'正式 ICO 必須與 #26 靛藍 A 版逐位元組相同');
 assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 const expected={width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};assert.deepEqual(expected,{width:256,height:256});
 const ctx=createCanvas(256,256).getContext('2d');
 ctx.drawImage(await loadImage(bytes),0,0);
 for(const x of [0,255])for(const y of [0,255])
  assert.equal(ctx.getImageData(x,y,1,1).data[3],0,'正式圖示四角必須透明');
 const icon=win.locator('img.brand-icon');await icon.waitFor();await icon.evaluate(image=>image.decode());
 const product=await icon.evaluate(image=>{const box=image.getBoundingClientRect(),style=getComputedStyle(image);return {src:image.src,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,width:box.width,height:box.height,fit:style.objectFit,text:image.textContent,alt:image.alt};});
 assert.equal(fileURLToPath(product.src),asset);assert.equal(product.naturalWidth,expected.width);assert.equal(product.naturalHeight,expected.height);assert.equal(product.width,40);assert.equal(product.height,40);assert.equal(product.fit,'contain');assert.equal(product.text,'');assert.equal(product.alt,'相機收件圖示');assert.equal(await win.locator('span.brand-icon').count(),0);
 const productScreenshot='brand-product-home.png';await win.screenshot({path:path.join(evidence,productScreenshot)});
 const result={scope:'本機合成 Electron 真實首頁＋同一 A 圖示的亮暗底／小尺寸檢視；後者不是新增產品主題',asset:'photo-inbox/assets/app.png',assetBytes:bytes.length,assetSha256:hash,cornerPresentation:'原檔透明圓角，不套 CSS 裁切',product:{...product,screenshot:productScreenshot},contexts:[],errors:[]};
 for(const context of [{name:'light',bg:'#ffffff',fg:'#163f38',sizes:[128]},{name:'dark',bg:'#132c35',fg:'#edf7f3',sizes:[16,32,48,256]},{name:'small',bg:'#f4f6f8',fg:'#163f38',sizes:[16,32,40]}]){
  const windowPromise=app.waitForEvent('window');
  await app.evaluate(async({BrowserWindow},input)=>{
   const panel=new BrowserWindow({width:820,height:490,show:true,backgroundColor:input.bg,title:'圖示檢視（非產品新增主題）',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'brand-icon-check-'+input.name}});
   panel.webContents.setWindowOpenHandler(()=>({action:'deny'}));panel.webContents.on('will-navigate',event=>event.preventDefault());
   const samples=input.sizes.map(size=>'<figure><img data-size="'+size+'" alt="A 相機收件圖示 '+size+'px" src="data:image/png;base64,'+input.image+'" width="'+size+'" height="'+size+'"><figcaption>'+size+' × '+size+' px</figcaption></figure>').join('');
   const html='<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><title>圖示檢視（非產品新增主題）</title><style>body{background:'+input.bg+';color:'+input.fg+';font:18px/1.6 "Microsoft JhengHei",sans-serif;margin:32px}h1{font-size:22px;margin:0 0 8px}p{font-size:14px}section{display:flex;align-items:start;gap:44px;padding-top:20px}figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:12px}img{display:block;object-fit:contain}figcaption{font-size:13px}</style></head><body><h1>A 靛藍相機收件圖示</h1><p>圖示檢視：'+input.name+' 背景；非產品新增主題。沿用正式 PNG，未重生或改色。</p><section>'+samples+'</section></body></html>';
   await panel.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
  },{...context,image:bytes.toString('base64')});
  const panel=await windowPromise;panel.on('pageerror',error=>result.errors.push(error.message));panel.on('console',message=>{if(message.type()==='error')result.errors.push(message.text());});
  await panel.locator('img').first().evaluate(image=>image.decode());
  const loaded=await panel.locator('img').evaluateAll(images=>images.map(image=>{const box=image.getBoundingClientRect();return {size:Number(image.dataset.size),width:box.width,height:box.height,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,loaded:image.complete&&image.naturalWidth>0};}));
  assert.equal(loaded.length,context.sizes.length);for(const image of loaded){assert.equal(image.loaded,true);assert.equal(image.width,image.size);assert.equal(image.height,image.size);assert.equal(image.naturalWidth,256);assert.equal(image.naturalHeight,256);}
  const screenshot='brand-'+context.name+'.png';await panel.screenshot({path:path.join(evidence,screenshot)});result.contexts.push({context:context.name,background:context.bg,screenshot,loaded});await panel.close();
 }
 assert.deepEqual(result.errors,[]);result.passed=true;
 await writeFile(path.join(evidence,'brand-icon-results.json'),JSON.stringify(result,null,2)+'\n');return result;
}
