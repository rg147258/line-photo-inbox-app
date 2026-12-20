import path from 'node:path';
import {readFile,open,unlink} from 'node:fs/promises';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {watermarkFont} from './watermark-font.mjs';

const positions = ['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right','free'];
function number(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw Error('浮水印外觀數值不合法');
  return value;
}
function color(value, fallback) {
  if (value === undefined) return fallback;
  if (!/^#[a-f\d]{6}$/i.test(value)) throw Error('浮水印顏色必須是 #RRGGBB');
  return value;
}
function position(value = 'bottom-right') {
  if (!positions.includes(value)) throw Error('浮水印位置不合法');
  return value;
}
function taipeiTime(value, format) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw Error('收到時間不合法');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`, time = `${parts.hour}:${parts.minute}:${parts.second}`;
  if (format === 'date') return day;
  if (format === 'compact') return `${day.replaceAll('-','')} ${time.replaceAll(':','')}`;
  return `${day} ${time}`;
}

/** In-process Node raster renderer using installed Windows CJK fonts. */
export async function renderWatermark({inputPath, outputPath, template, values = {}, receivedAt, senderName = '', maxOutputBytes = 1024 ** 3}) {
  if (process.platform !== 'win32') throw Error('浮水印失敗：目前字型來源僅支援 Windows');
  if (path.resolve(inputPath).toLowerCase() === path.resolve(outputPath).toLowerCase()) throw Error('不得覆蓋原圖');
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 || maxOutputBytes > 1024 ** 3) throw Error('浮水印輸出額度不合法');
  const a = template.appearance || {}, logo = template.logo || {};
  const fields = (template.fields || []).filter(f=>f.enabled !== false && f.type !== 'logo' && f.id !== 'logo').map(f=>{
    const type = ['receivedAt','sender'].includes(f.id) ? f.id : f.type || f.id;
    const label = String(f.label ?? f.name ?? (type === 'receivedAt' || type === 'received' ? '收到時間' : ''));
    const format = f.format || (template.timeFormat === 'YYYY-MM-DD' ? 'date' : template.timeFormat === 'YYYYMMDD HHmmss' ? 'compact' : undefined);
    const timestamp = type === 'receivedAt' || type === 'received';
    const value = timestamp ? taipeiTime(receivedAt, format) : type === 'sender' || type === 'photographer' ? senderName : values[f.id] ?? f.value ?? f.defaultValue ?? '';
    return {label:f.showLabel === false ? '' : label,value:String(value),timestamp};
  });
  const scale = typeof a.scale === 'string' ? {small:0.7,medium:1,large:1.3}[a.scale] : a.scale === undefined ? 1 : number(a.scale,100,1,400)/100;
  if (!scale) throw Error('浮水印縮放不合法');
  const maxWidthRatio=number(a.maxWidthRatio,0.5,0.1,1),maxHeightRatio=number(a.maxHeightRatio,0.5,0.1,1);
  const config = {
    inputPath:path.resolve(inputPath), outputPath:path.resolve(outputPath), fields, maxOutputBytes,
    appearance:{position:position(a.position),x:number(a.x,1,0,1),y:number(a.y,1,0,1),margin:number(a.margin,16,0,1000),fontFamily:String(a.fontFamily || 'Microsoft JhengHei'),fontSize:number(a.fontSize,24,1,300),color:color(a.color,'#FFFFFF'),bold:!!a.bold,lineSpacing:number(a.lineSpacing,1.2,1,5),background:a.background || 'block',backgroundColor:color(a.backgroundColor,a.background==='table'?'#FFFFFF':'#000000'),backgroundOpacity:number(a.backgroundOpacity,0.55,0,1),opacity:number(a.opacity,1,0,1),scale},
    // Legacy logo.position/x/y are intentionally ignored. The logo follows
    // the watermark block's shared position and free-drag coordinates.
    logo:{enabled:(template.fields || []).some(f=>f.id === 'logo' && f.enabled === true),data:logo.data || '',width:number(logo.width,15,1,100)/100,opacity:number(logo.opacity,1,0,1)}
  };
  Object.assign(config.appearance,{maxWidthRatio,maxHeightRatio});
  if (!['none','block','table'].includes(config.appearance.background)) throw Error('浮水印底框不合法');
  if (config.logo.enabled && (!/^[A-Za-z0-9+/]+={0,2}$/.test(config.logo.data) || config.logo.data.length > 14000000)) throw Error('LOGO 必須是 PNG base64');
  try {
    const result = await rasterize(config);
    return {...result,path:outputPath,contentType:'image/jpeg',quality:92};
  } catch (error) { throw Error(`浮水印失敗：${error.message}`,{cause:error}); }
}

function pointFor(pos,x,y,w,h,iw,ih,margin) {
  let left=margin,top=margin;
  if(pos==='free') {left=margin+(iw-2*margin-w)*x;top=margin+(ih-2*margin-h)*y;}
  else {
    if(pos.endsWith('center')) left=(iw-w)/2;
    if(pos.endsWith('right')) left=iw-margin-w;
    if(pos.startsWith('middle')) top=(ih-h)/2;
    if(pos.startsWith('bottom')) top=ih-margin-h;
  }
  return {x:Math.max(0,left),y:Math.max(0,top)};
}

// Keep clocks together, including in custom fields. Only generated timestamps
// give compact digit runs special meaning. Other text wraps by Unicode point.
function wrap(ctx,text,maxWidth,ink,timestamp) {
  const measuredWidth=text=>{
    const m=ctx.measureText(text);
    return ink?Math.max(m.width,Math.max(0,m.actualBoundingBoxLeft)+Math.max(0,m.actualBoundingBoxRight)):m.width;
  };
  const lines=[];
  const units=timestamp ? /\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|\d{8}(?= \d{6}$)|\d{6}$|./gsu : /\d{2}:\d{2}:\d{2}|./gsu;
  for(const paragraph of text.split(/\r\n|\r|\n/)) {
    let line='';
    for(const [unit] of paragraph.matchAll(units)) {
      // If even a fresh line is too narrow, use the renderer's font-size retry.
      if(measuredWidth(unit)>maxWidth) return null;
      if(line && measuredWidth(line+unit)>maxWidth) {lines.push(line);line='';}
      line+=unit;
    }
    lines.push(line);
  }
  return lines;
}

async function rasterize(cfg) {
  // Read bytes before decoding: loadImage must never fetch a URL from inputPath.
  const source=await loadImage(await readFile(cfg.inputPath));
  const width=source.width,height=source.height;
  if(width<32 || height<32) throw Error('圖片太小，無法完整放置浮水印');
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d'),a=cfg.appearance;
  ctx.drawImage(source,0,0);
  const texts=cfg.fields.map(f=>f.label?`${f.label}：${f.value}`:f.value);
  const face=await watermarkFont(a.fontFamily,a.bold,texts.join('\n'));
  const margin=Math.min(a.margin,Math.min(width,height)/8),pad=Math.max(2,Math.min(12,width/60));
  const limitW=Math.min(width-2*margin,width*a.maxWidthRatio),limitH=Math.min(height-2*margin,height*a.maxHeightRatio);
  const table=a.background==='table',strokeWidth=Math.max(1,width/1000);
  let logoImage=null,logoWidth=0,logoHeight=0;
  if(cfg.logo.enabled) {
    const bytes=Buffer.from(cfg.logo.data,'base64');
    if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error('LOGO 內容不是 PNG');
    logoImage=await loadImage(bytes);
    logoWidth=width*cfg.logo.width;logoHeight=logoWidth*logoImage.height/logoImage.width;
    const ratio=Math.min(1,Math.max(1,limitW-2*pad-1)/logoWidth,Math.max(1,limitH-2*pad-(table?strokeWidth:0))/logoHeight);
    logoWidth*=ratio;logoHeight*=ratio;
  }
  const gap=logoImage?pad:0,textLimitW=Math.max(1,limitW-2*pad-logoWidth-gap-(table?strokeWidth:0));
  const textLimitH=Math.max(1,limitH-2*pad),textHeightLimit=table?limitH:textLimitH;
  let size=Math.max(1,a.fontSize*(width/1000)*a.scale),rows,total,lineHeight,textWidth,measuredRows,contentHeight;
  do {
    ctx.font=`${a.bold?'bold ':''}${size}px ${JSON.stringify(face.rendererFamily)}`;
    ctx.textBaseline=table?'alphabetic':'top';
    rows=texts.map((text,i)=>wrap(ctx,text,textLimitW,table,cfg.fields[i].timestamp));
    lineHeight=size*a.lineSpacing;
    total=rows.some(r=>r===null)?Infinity:rows.reduce((n,r)=>n+r.length*lineHeight,0);
    textWidth=total===Infinity?Infinity:Math.max(1,...rows.flat().map(line=>ctx.measureText(line).width));
    if(table && total!==Infinity) {
      measuredRows=rows.map(lines=>lines.map(text=>{
        const m=ctx.measureText(text);
        return {text,ascent:Math.max(0,m.actualBoundingBoxAscent),descent:Math.max(0,m.actualBoundingBoxDescent),
          left:Math.max(0,m.actualBoundingBoxLeft),right:Math.max(0,m.actualBoundingBoxRight),advance:m.width};
      }));
      // Every field (including wrapped lines) gets its own padding and stroke allowance.
      total=measuredRows.reduce((sum,lines)=>sum+lines.reduce((n,m)=>n+m.ascent+m.descent,0)
        +Math.max(0,lines.length-1)*size*(a.lineSpacing-1)+2*pad+strokeWidth,0)+strokeWidth;
      textWidth=Math.max(1,...measuredRows.flat().map(m=>Math.max(m.advance,m.left+m.right)))+strokeWidth;
    }
    contentHeight=table?(logoImage?Math.max(total,logoHeight+2*pad+strokeWidth):total):Math.max(total,logoHeight);
    if(total<=textHeightLimit&&contentHeight<=textHeightLimit) break;
    size*=0.85;
  } while(size>=0.25);
  if(total>textHeightLimit||contentHeight>textHeightLimit) throw Error('文字過長，無法完整放入圖片');
  const boxW=Math.min(limitW,textWidth+2*pad+logoWidth+gap);
  const boxH=Math.min(limitH,Math.max(1,contentHeight+(table?0:2*pad)));
  const point=pointFor(a.position,a.x,a.y,boxW,boxH,width,height,margin);
  ctx.globalAlpha=a.opacity*a.backgroundOpacity;
  ctx.fillStyle=a.backgroundColor;
  if((texts.length||logoImage) && a.background!=='none') ctx.fillRect(point.x,point.y,boxW,boxH);
  const logoBounds=logoImage?{x:point.x+pad,y:point.y+(boxH-logoHeight)/2,width:logoWidth,height:logoHeight}:null;
  const textX=point.x+pad+logoWidth+gap;
  if(logoImage) {ctx.globalAlpha=cfg.logo.opacity*a.opacity;ctx.drawImage(logoImage,logoBounds.x,logoBounds.y,logoWidth,logoHeight);}
  ctx.globalAlpha=a.opacity;ctx.fillStyle=a.color;ctx.strokeStyle=a.color;ctx.lineWidth=strokeWidth;
  const tableRows=[];
  if(table) {
    ctx.textBaseline='alphabetic';
    let top=point.y+strokeWidth/2;
    const tableX=logoImage?point.x+logoWidth+gap:point.x;
    const tableWidth=boxW-(tableX-point.x);
    if(logoImage)ctx.strokeRect(point.x+strokeWidth/2,point.y+strokeWidth/2,boxW-strokeWidth,boxH-strokeWidth);
    for(const lines of measuredRows) {
      let cursor=top+strokeWidth/2+pad;
      const textBounds=[];
      for(const m of lines) {
        const x=tableX+strokeWidth/2+pad+m.left,y=cursor+m.ascent;
        ctx.fillText(m.text,x,y);
        textBounds.push({text:m.text,left:x-m.left,right:x+m.right,top:cursor,bottom:cursor+m.ascent+m.descent});
        cursor+=m.ascent+m.descent+size*(a.lineSpacing-1);
      }
      const rowHeight=cursor-size*(a.lineSpacing-1)+pad+strokeWidth/2-top;
      ctx.strokeRect(tableX+strokeWidth/2,top,tableWidth-strokeWidth,rowHeight);
      tableRows.push({top,bottom:top+rowHeight,padding:pad,strokeWidth,textBounds});
      top+=rowHeight;
    }
  } else {
    ctx.textBaseline='top';
    let y=point.y+pad;
    for(const lines of rows) {
      const rowHeight=lines.length*lineHeight;
      for(const [i,line] of lines.entries()) ctx.fillText(line,textX,y+i*lineHeight);
      y+=rowHeight;
    }
  }
  const jpeg=await canvas.encode('jpeg',{quality:92});
  if(jpeg.length>cfg.maxOutputBytes) throw Error('浮水印輸出超過本機暫存剩餘額度');
  // Exclusive creation preserves existing files; remove only our own partial output on failure.
  const handle=await open(cfg.outputPath,'wx');
  try {await handle.writeFile(jpeg);await handle.sync();}
  catch(error) {await handle.close();await unlink(cfg.outputPath).catch(()=>{});throw error;}
  await handle.close();
  return {width,height,fontFamily:a.fontFamily,fontSize:size,bounds:{...point,width:boxW,height:boxH},logoBounds,textBounds:{x:textX,y:point.y+pad,width:textWidth,height:total},rows:texts.length,
    renderer:'@napi-rs/canvas',fontFile:path.basename(face.file),fontSHA256:face.fontSHA256,checkedGlyphs:face.checkedGlyphs,missingGlyphs:0,
    ...(table?{tableRows}: {})};
}
