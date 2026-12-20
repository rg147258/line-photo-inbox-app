import {open,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {validate,toAI,bases} from './appearance.mjs';

const MB=1024*1024;
export async function boundedRead(file,max){
  const h=await open(file,'r');
  try {
    const s=await h.stat();
    if(!s.isFile()||s.size>max||!s.size)throw Error('檔案必須介於 1 byte 與 '+max/MB+' MB');
    const b=Buffer.alloc(s.size);
    let off=0;
    while(off<b.length){
      const {bytesRead}=await h.read(b,off,b.length-off,off);
      if(!bytesRead)throw Error('讀取不完整');
      off+=bytesRead;
    }
    return b;
  }finally{await h.close();}
}
// 在解碼前限制原始像素，拒絕動圖及額外影格。
function dimensions(b){
  if(b.length<24)throw Error('圖片不完整');
  if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&b.toString('latin1',12,16)==='IHDR'){
    if(b.includes(Buffer.from('acTL'))||b.readUInt32BE(8)!==13)throw Error('僅接受靜態 PNG');
    return [b.readUInt32BE(16),b.readUInt32BE(20)];
  }
  if(b.readUInt16BE()===0xffd8){
    let size;
    for(let i=2;i+9<b.length;){
      if(b[i++]!==255)break;
      while(b[i]===255)i++;
      const marker=b[i++],len=b.readUInt16BE(i);
      if(len<2||i+len>b.length)break;
      if(marker===0xda&&size)return size;
      if([0xc0,0xc1,0xc2].includes(marker)){
        if(size||len<8)break;
        size=[b.readUInt16BE(i+5),b.readUInt16BE(i+3)];
      }
      i+=len;
    }
  }
  if(b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WEBP'&&b.readUInt32LE(4)+8===b.length){
    let size;
    for(let i=12;i+8<=b.length;){
      const kind=b.toString('latin1',i,i+4),len=b.readUInt32LE(i+4);
      i+=8;
      if(i+len>b.length||kind==='ANIM'||kind==='ANMF')throw Error('WebP 圖片不完整或為動畫');
      let next;
      if(kind==='VP8X'&&len>=10)next=[1+b.readUIntLE(i+4,3),1+b.readUIntLE(i+7,3)];
      if(kind==='VP8 '&&len>=10)next=[b.readUInt16LE(i+6)&16383,b.readUInt16LE(i+8)&16383];
      if(kind==='VP8L'&&len>=5){
        const bits=b.readUInt32LE(i+1);
        next=[1+(bits&16383),1+((bits>>>14)&16383)];
      }
      if(next&&size&&next.join()!==size.join())throw Error('WebP 尺寸不一致');
      size=next||size;
      i+=len+(len%2);
    }
    if(size)return size;
  }
  throw Error('只接受 PNG、JPG、WebP 靜態圖片');
}
export async function cleanImage(b){
  if(b.length>4*MB)throw Error('單張圖片限 4 MB');
  const [w,h]=dimensions(b);
  if(!w||!h||w>4096||h>4096||w*h>8388608)throw Error('圖片每邊限 4096，總像素限 8388608');
  const image=await loadImage(b).catch(()=>{throw Error('圖片解碼失敗')});
  if(image.width*image.height!==w*h)throw Error('圖片尺寸錯誤');
  const canvas=createCanvas(image.width,image.height);
  canvas.getContext('2d').drawImage(image,0,0);
  const png=await canvas.encode('png');
  if(png.length>4*MB)throw Error('轉換後超過 4 MB，請縮小圖片');
  return png.toString('base64');
}
export async function checkPack(value){
  const t=validate(value,'pack');
  const images={};
  for(const [k,v] of Object.entries(t.images)){
    if(typeof v!=='string'||v.length>5600000||!/^[a-zA-Z0-9+/]+={0,2}$/.test(v))throw Error('images.'+k+' 格式錯誤');
    const bytes=Buffer.from(v,'base64');
    if(bytes.toString('base64')!==v)throw Error('images.'+k+' 編碼錯誤');
    images[k]=await cleanImage(bytes);
  }
  return {...t,images};
}
export async function parseFile(bytes){
  let value;
  try{value=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{throw Error('無法解析 JSON 檔案');}
  return value?.format==='photo-inbox-pack'?checkPack(value):validate(value);
}
export function update(state,op,p){
  const list=[...state.list];
  if(op==='official'){
    if(!Object.hasOwn(bases,p))throw Error('配色不存在');
    return {list,active:null,official:p};
  }
  const index=list.findIndex(t=>t.name===p.old);
  if(p.old!==null&&index<0)throw Error('請重新選擇外觀');
  if(op==='delete'){
    if(index<0)throw Error('請先選擇一組外觀');
    list.splice(index,1);
    return {list,active:state.active===p.old?null:state.active,official:state.official};
  }
  if(op!=='save')throw Error('未知動作');
  if(index<0&&list.length>=5)throw Error('最多五組，請先刪除一組');
  if(list.some((t,i)=>i!==index&&t.name===p.item.name))throw Error('已有同名外觀，請改名');
  list[index<0?list.length:index]=p.item;
  return {...state,list,active:p.item.name};
}
export async function createAppearanceStore(folder,{pick,save}){
  const file=path.join(folder,'appearance-v1.json');
  let state={active:null,list:[],official:null},warning='';
  try{
    const data=JSON.parse(await boundedRead(file,85*MB));
    if(!Array.isArray(data.list)||data.list.length>5||!Object.hasOwn(bases,data.official))throw Error();
    const list=[];
    for(const entry of data.list)list.push(await checkPack(entry));
    if(new Set(list.map(t=>t.name)).size!==list.length)throw Error();
    if(data.active!==null&&!list.some(t=>t.name===data.active))throw Error();
    state={list,active:data.active,official:data.official};
  }catch(e){
    if(e.code!=='ENOENT'){state.official='light';warning='外觀檔異常，已退回明亮版';}
  }
  let busy=false;
  async function invoke(op,p){
    if(op==='read')return {...state,warning};
    if(busy)throw Error('外觀處理中，請稍候');
    busy=true;
    try{
      if(op==='image'||op==='import'){
        const image=op==='image';
        const f=await pick({title:image?'選擇圖片':'匯入外觀',filters:[{name:image?'圖片':'外觀',extensions:image?['png','jpg','jpeg','webp']:['json']}],properties:['openFile']});
        if(!f)return null;
        const bytes=await boundedRead(f,(image?4:17)*MB);
        return image?await cleanImage(bytes):await parseFile(bytes);
      }
      if(op==='export'||op==='template'){
        const value=op==='export'?await checkPack(p):validate(toAI(p));
        const out=await save(op==='export'?'我的外觀.json':'AI配色.json');
        if(!out)return false;
        await writeFile(out,JSON.stringify(value,null,2));
        return true;
      }
      if(op==='save')p={old:p.old,item:await checkPack(p.item)};
      const next=update(state,op,p);
      next.official??='light';
      const tmp=file+'.'+randomUUID();
      try{
        await writeFile(tmp,JSON.stringify(next),{flag:'wx',flush:true});
        await rename(tmp,file);
      }finally{await rm(tmp,{force:true});}
      state=next;
      warning='';
      return state;
    }finally{busy=false;}
  }
  return {invoke,get background(){return state.list.find(t=>t.name===state.active)?.colors.paper||
    ({dark:'#142234',warm:'#f3ebd8',light:'#f3f8fd'})[state.official]||'#f3f8fd';}};
}
