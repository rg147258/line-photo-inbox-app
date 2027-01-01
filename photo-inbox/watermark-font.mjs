import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {create} from 'fontkit';
import {GlobalFonts} from '@napi-rs/canvas';

const cache = new Map();
let installed;
export async function installedChineseFonts() {
  if(!installed) installed=(async()=>{
    const dirs=[path.join(process.env.SystemRoot||'C:\\Windows','Fonts'),...(process.env.LOCALAPPDATA?[path.join(process.env.LOCALAPPDATA,'Microsoft','Windows','Fonts')]:[])];
    const names=new Set();
    for(const dir of dirs)for(const file of await readdir(dir).catch(()=>[])){
      if(!/\.(ttf|ttc|otf)$/i.test(file))continue;
      try{const collection=create(await readFile(path.join(dir,file)));for(const font of collection.fonts||[collection]){
        if([...'收到時間工程名稱位置工項繁體中文'].every(c=>font.hasGlyphForCodePoint(c.codePointAt(0)))){
          for(const name of [font.familyName,...Object.values(font.name?.records?.fontFamily||{})])if(GlobalFonts.has(name))names.add(name);
        }
      }}catch{/* unreadable or unsupported installed font */}
    }
    return [...names].sort();
  })();
  return installed;
}
// Use installed Windows fonts, including per-user fonts. No shell or registry command.
export async function watermarkFont(family, bold, text) {
  const key = `${family}:${bold}`;
  if (!cache.has(key)) cache.set(key, findFont(family, bold));
  const face = await cache.get(key);
  const points = [...new Set([...text].filter(c=>!/[\s\p{Cf}]/u.test(c)).map(c=>c.codePointAt(0)))];
  const missing = points.filter(p=>!face.font.hasGlyphForCodePoint(p));
  if (missing.length) throw Error(`指定字型缺字：${missing.map(p=>'U+'+p.toString(16).toUpperCase()).join(', ')}`);
  return {...face, checkedGlyphs:points.length};
}

async function findFont(family, bold) {
  if (!GlobalFonts.has(family)) throw Error('指定字型未安裝');
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts');
  const directories = [system];
  if (process.env.LOCALAPPDATA) directories.push(path.join(process.env.LOCALAPPDATA,'Microsoft','Windows','Fonts'));
  const preferred = family.startsWith('Microsoft JhengHei') ? [path.join(system,bold?'msjhbd.ttc':'msjh.ttc')] : [];
  const files = [...preferred];
  for (const dir of directories) {
    for (const file of await readdir(dir).catch(()=>[])) if (/\.(ttf|ttc|otf)$/i.test(file)) files.push(path.join(dir,file));
  }
  let fallback;
  for (const file of new Set(files)) {
    let bytes, collection;
    try { bytes = await readFile(file); collection = create(bytes); } catch { continue; }
    for (const font of collection.fonts || [collection]) {
      const names = [font.familyName, ...Object.values(font.name?.records?.fontFamily || {})];
      if (!names.some(name=>name.toLowerCase()===family.toLowerCase())) continue;
      const isBold = /bold|heavy|black/i.test(font.subfamilyName);
      const found = {font, file, isBold, fontSHA256:createHash('sha256').update(bytes).digest('hex')};
      if (isBold===bold) return register(found,bold);
      fallback ||= found;
    }
  }
  if (fallback) return register(fallback,bold);
  throw Error('指定字型未安裝或無法驗證字形');
}

function register(face,bold) {
  // A private alias pins canvas to the file whose cmap we just checked.
  const rendererFamily=`PhotoInbox-${face.fontSHA256.slice(0,16)}-${bold?'bold':'regular'}`;
  if (!GlobalFonts.registerFromPath(face.file,rendererFamily,{weight:bold?700:400})) throw Error('指定字型載入失敗');
  return {...face,rendererFamily};
}
