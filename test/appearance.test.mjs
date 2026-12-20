import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCanvas} from '@napi-rs/canvas';
import {palette,keys,issues,validate,toAI,buttons} from '../photo-inbox/desktop/appearance.mjs';
import {checkPack,cleanImage,createAppearanceStore,parseFile,update} from '../photo-inbox/desktop/appearance-store.mjs';

const make=name=>({name,format:'photo-inbox-pack',version:1,base:'light',colors:palette('#fe8919'),labels:{refresh:'更新一下'},order:{},images:{},art:'blank'});
test('簡單配色，每個起點 1000 組，包含極值',()=>{
  let seed=31;
  for(const start of ['blank','light','warm','dark']){
    for(let i=0;i<1000;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const value=['#000000','#ffffff','#ffff00'][i]||'#'+(seed&0xffffff).toString(16).padStart(6,'0');
      const c=palette(value,start==='dark'?'dark':'light');
      assert.equal(keys.length,25);
      assert.deepEqual(issues(c),[],start+value);
    }
  }
  const t=make('測試');
  t.colors.ink=t.colors.paper;
  assert(issues(t.colors).some(x=>x.key==='ink'&&x.min===4.5));
});
test('AI 範本嚴格驗證欄位與按鈕',()=>{
  const t=toAI(make('樣式'));
  assert.deepEqual(validate(t),t);
  for(const bad of [{name:'明亮'},{name:' '},{base:'warm'},{version:'1'},{images:{}},{labels:{other:'測試'}},{colors:{...t.colors,url:'url()'}},{colors:{...t.colors,ink:'red'}},{order:{test:true}},{labels:JSON.parse('{"__proto__":"任意"}')}])
    assert.throws(()=>validate({...t,...bad}));
  for(const refresh of [' ','12345678901234567','<b>','https://example.com','a{color:red}',buttons['template.save']])
    assert.throws(()=>validate({...t,labels:{refresh}}));
});
test('圖片格式、尺寸、額外資料、錯誤圖片和檔案',async()=>{
  const c=createCanvas(30,20);
  c.getContext('2d').fillRect(0,0,30,20);
  for(const format of ['png','jpeg','webp']){
    const png=Buffer.from(await cleanImage(Buffer.concat([await c.encode(format),...(format==='webp'?[]:[Buffer.from('private-meta')])])),'base64');
    assert.equal(png.readUInt32BE(),0x89504e47);
    assert(!png.includes(Buffer.from('private-meta')));
  }
  const png=await c.encode('png'),huge=Buffer.from(png);
  huge.writeUInt32BE(9000,16);
  for(const data of [Buffer.from('MZ'+ '0'.repeat(64)),Buffer.from('<svg>'+ '0'.repeat(64)),Buffer.alloc(4194305),huge,png.subarray(0,32)])
    await assert.rejects(cleanImage(data));
  await assert.rejects(parseFile(Buffer.from('{"version":1')));
  await assert.rejects(checkPack({...make('壞圖'),images:{banner:'data:image/png'}}));
});
test('上限五組、套用、重啟、錯誤匯入及還原',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'appearance-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.json'),dialogs={pick:()=>file,save:()=>file};
  const {invoke}=await createAppearanceStore(dir,dialogs);
  for(let i=1;i<=5;i++)await invoke('save',{old:null,item:make('主題'+i)});
  await assert.rejects(invoke('save',{old:null,item:make('第六組')}));
  const saved=await invoke('read');
  assert.throws(()=>update(saved,'save',{old:'主題2',item:make('主題3')}));
  await invoke('export',saved.list[4]);
  assert.deepEqual(await invoke('import'),saved.list[4]);
  await writeFile(file,'{');
  await assert.rejects(invoke('import'));
  assert.deepEqual(await invoke('read'),saved);
  const next=await createAppearanceStore(dir,dialogs);
  assert.deepEqual(await next.invoke('read'),saved);
  assert.equal((await next.invoke('official','light')).active,null);
  assert.equal((await next.invoke('delete',{old:'主題1'})).list.length,4);
});
