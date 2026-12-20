import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {defaultTemplate} from '../photo-inbox/settings.mjs';
import {syntheticImages} from '../photo-inbox/generate-watermark-evidence.mjs';
import {renderWatermark} from '../photo-inbox/watermark.mjs';

const windows={skip:process.platform!=='win32'};
async function fixture(t){
  const dir=await mkdtemp(path.join(tmpdir(),'pi-46-stamp-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await syntheticImages(dir);
  const template=defaultTemplate();
  template.fields.find(f=>f.id==='logo').enabled=true;
  template.logo.data=(await readFile(path.join(dir,'logo.png'))).toString('base64');
  const prototype=Object.getPrototypeOf(createCanvas(1,1).getContext('2d'));
  const fillText=prototype.fillText;
  const lines=[];
  prototype.fillText=function(text,...args){lines.push(text);return fillText.call(this,text,...args);};
  t.after(()=>{prototype.fillText=fillText;});
  let n=0;
  return {template,lines,async draw(orientation='landscape'){
    lines.length=0;
    const inputPath=path.join(dir,orientation+'.png'),outputPath=path.join(dir,++n+'.jpg');
    const row=await renderWatermark({inputPath,outputPath,template,
      receivedAt:Date.UTC(2026,11,18,16,1,14),values:{project:'測試工程甲',location:'一樓 A 區'}});
    const encoded=await readFile(outputPath),img=await loadImage(encoded);
    assert.equal(encoded.subarray(0,3).toString('hex'),'ffd8ff');
    const b=row.bounds;
    assert(b.x>=0&&b.y>=0&&b.x+b.width<=img.width&&b.y+b.height<=img.height);
    assert(b.width<=img.width*template.appearance.maxWidthRatio&&b.height<=img.height*template.appearance.maxHeightRatio);
    if(row.logoBounds)assert(row.logoBounds.x+row.logoBounds.width<=row.textBounds.x);
    return row;
  }};
}

test('#46 預設樣板有無 LOGO、直橫式、底框及表格的收到時間均完整跨日',windows,async t=>{
  const {template,draw,lines}=await fixture(t);
  for(const logo of [true,false])for(const frame of ['block','table','none'])for(const orientation of ['landscape','portrait']){
    template.fields.find(f=>f.id==='logo').enabled=logo;
    template.appearance.background=frame;
    const row=await draw(orientation);
    assert.equal(!!row.logoBounds,logo);
    assert.equal(lines.join(''),'收到時間：2026-12-19 00:01:14工程名稱：測試工程甲位置／工項：一樓 A 區');
    assert(lines.some(line=>line.includes('00:01:14')));
    assert(lines.some(line=>line.includes('2026-12-19')));
  }
});

test('#46 窄欄容不下整個時分秒時縮字，不改日期格式、自訂值、空白行及順序',windows,async t=>{
  const {template,draw,lines}=await fixture(t);
  template.appearance.maxWidthRatio=.27;
  template.fields.splice(1,0,{id:'inspect',label:'工序',enabled:true,defaultValue:'  第一段\r\n\r\n第二段 14:23:59  '});
  for(const [format,stamp] of [['YYYY-MM-DD HH:mm:ss','2026-12-19 00:01:14'],['YYYYMMDD HHmmss','20261219 000114'],['YYYY-MM-DD','2026-12-19']]){
    template.timeFormat=format;
    const row=await draw();assert(row.fontSize<24);
    assert.equal(lines.join(''),'收到時間：'+stamp+'工序：  第一段第二段 14:23:59  工程名稱：測試工程甲位置／工項：一樓 A 區');
    assert(lines.includes(''));assert(lines.some(line=>line.includes('14:23:59')));
    for(const token of stamp.split(' '))assert(lines.some(line=>line.includes(token)),token);
  }
});

test('#46 欄位標籤可隱藏，完全容不下時沿用原先的明確失敗',windows,async t=>{
  const {template,draw,lines}=await fixture(t);
  template.fields[0].showLabel=false;await draw();
  assert.equal(lines.join(''),'2026-12-19 00:01:14工程名稱：測試工程甲位置／工項：一樓 A 區');
  template.appearance.background='table';template.appearance.maxHeightRatio=.1;
  template.appearance.maxWidthRatio=.1;template.logo.width=100;
  await assert.rejects(draw(),/文字過長，無法完整放入圖片/);
});
