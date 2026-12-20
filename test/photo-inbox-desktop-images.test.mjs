import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat, readdir} from 'node:fs/promises';
import {allowsDesktopRequest,desktopImages} from '../photo-inbox/desktop/desktop-request.mjs';
import {createCanvas,loadImage} from '@napi-rs/canvas';

test('後台實際引用的圖片與逐檔放行清單相符，其他資源一律阻擋', async () => {
  const root = new URL('../photo-inbox/desktop/', import.meta.url);
  const used = new Set();
  for (const file of await readdir(root)) {
    if (!/\.(html|css|m?js)$/.test(file) || /^(main\.|verify)/.test(file)) continue;
    const source = await readFile(new URL(file, root), 'utf8');
    for (const [,name] of source.matchAll(/\.\.\/assets\/([^\s"'`)>]+)/g)) used.add(name);
  }
  assert.deepEqual(used, new Set(desktopImages));
  for (const name of used) {
    const image = new URL('../assets/'+name, root);
    assert.ok((await stat(image)).isFile());
    assert.ok(allowsDesktopRequest(image.href), name);
  }
  assert.ok(allowsDesktopRequest(new URL('index.html',root).href));
  for (const name of ['rich-menu.png','app.ico','未知.webp','子目錄/花朵.webp','../app.png','app.png.bak'])
    assert.equal(allowsDesktopRequest(new URL('../assets/'+name, root).href), false, name);
  for (const url of ['https://example.invalid/app.png','data:text/html,test','invalid'])
    assert.equal(allowsDesktopRequest(url), false);
});

test('三色 ICO 保留四層尺寸、圓角透明，最大層與後台 PNG 一致', async () => {
  const original = await readFile(new URL('../docs/photo-inbox/preview/fix1/icon-a-preview.ico',import.meta.url));
  for (const name of ['海軍藍','水彩淺藍','靛藍']) {
    const base = new URL('../docs/photo-inbox/evidence/issue26/三種配色/圖示/'+name+'/',import.meta.url);
    const current = await readFile(new URL('app.ico',base));
    if(name==='靛藍')for(const file of ['app.png','app.ico']){
      assert.deepEqual(await readFile(new URL(file,base)),await readFile(new URL('../photo-inbox/assets/'+file,import.meta.url)));
    }
    assert.deepEqual(current.subarray(0,6),original.subarray(0,6));
    assert.equal(current.readUInt16LE(4),4);
    for (const [index,size] of [16,32,48,256].entries()) {
      const entry = 6 + index * 16;
      assert.deepEqual(current.subarray(entry,entry+8),original.subarray(entry,entry+8));
      const layer = file => {
        const offset = file.readUInt32LE(entry+12);
        return file.subarray(offset,offset+file.readUInt32LE(entry+8));
      };
      const alpha = async file => {
        const image = await loadImage(layer(file));
        assert.equal(image.width,size);
        assert.equal(image.height,size);
        const ctx=createCanvas(size,size).getContext('2d');
        ctx.drawImage(image,0,0);
        return ctx.getImageData(0,0,size,size).data.filter((_,i)=>i%4===3);
      };
      const pixels=await alpha(current);
      for(const p of [0,size-1,size*(size-1),size*size-1])assert.equal(pixels[p],0);
      assert.ok(pixels.some(a=>a>0 && a<255));
      for(let y=0;y<size;y++)for(let x=0;x<size;x++)
        if(Math.min(x,y,size-x-1,size-y-1)>=size*.1)assert.equal(pixels[y*size+x],255);
      if (size===256) assert.deepEqual(layer(current),await readFile(new URL('app.png',base)));
    }
  }
});
