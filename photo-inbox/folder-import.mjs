import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {linkSync, lstatSync, realpathSync} from 'node:fs';
import {lstat, mkdir, open, opendir, realpath, statfs, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {loadImage} from '@napi-rs/canvas';
import {validateRoot, safeName} from './naming.mjs';
import {MAX_IMAGE_PIXELS, MAX_MEDIA_BYTES} from './core.mjs';

const reasons = Object.freeze({
  LINK: '捷徑或連結已略過',
  FORMAT: '圖片格式不支援，或副檔名與內容不符',
  UNSUPPORTED: '圖片格式目前不支援',
  HEIC: 'iPhone 的 HEIC 照片目前不支援，請先轉成 JPG',
  VIDEO: '影片目前不支援',
  DAMAGED: '圖片已損毀或無法解碼',
  SIZE: '檔案超過收件大小上限',
  PIXELS: '照片超過收件像素上限',
  SOURCE: '來源檔案已變更、移除或無法讀取',
  SPACE: '收件磁碟空間不足',
  DESTINATION: '收件位置已變更、中斷或無法寫入',
  PUBLISH: '收件磁碟無法以保留同名檔案的方式完成寫入',
  INTERRUPTED: '上次匯入中斷，可重新預覽或重試',
  STORAGE: '匯入紀錄儲存失敗',
  LEDGER_SPACE: '本機收件資料的可用空間不足，請稍後再試',
});
const fail = code => Object.assign(Error(reasons[code]), {importCode: code});
const comparable = value => process.platform === 'win32' ? value.toLowerCase() : value;
const inside = (parent, child) => {
  const relative = path.relative(comparable(parent), comparable(child));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const extensions = {jpeg: ['.jpg', '.jpeg'], png: ['.png'], gif: ['.gif'], webp: ['.webp']};
const videoExtensions = new Set(['.mp4','.mov','.m4v','.avi','.mkv','.webm','.wmv','.mpg','.mpeg','.3gp','.3g2','.mts','.m2ts','.ts','.flv','.vob','.ogv','.asf']);
const systemFiles = new Set(['thumbs.db','desktop.ini','.ds_store']);
const ignoredName = name => systemFiles.has(name.toLowerCase()) || name.startsWith('._');
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function component(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw Error('請填寫' + label);
  const name = value.trim();
  if (name.includes('..') || /[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/.test(name) ||
      /[. ]$/.test(name) || name.length > 50 ||
      /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?: *\.|$)/i.test(name)) {
    throw Error('檔案歸檔的' + label + '含不合法字元、保留名稱或超過 50 字');
  }
  return name;
}

function imageHeader(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(png)) {
    if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') throw fail('DAMAGED');
    return ['png', bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) {
    if (bytes.length < 13) throw fail('DAMAGED');
    return ['gif', bytes.readUInt16LE(6), bytes.readUInt16LE(8)];
  }
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const subtype = bytes.toString('ascii', 12, 16);
    if (subtype === 'VP8X' && bytes.length >= 30) return ['webp', 1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
    if (subtype === 'VP8 ' && bytes.length >= 30 && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) return ['webp', bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383];
    if (subtype === 'VP8L' && bytes.length >= 25 && bytes[20] === 47) {
      const bits = bytes.readUInt32LE(21);
      return ['webp', 1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    throw fail('DAMAGED');
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    for (let offset = 2; offset + 3 < bytes.length;) {
      if (bytes[offset++] !== 255) break;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
      const size = bytes.readUInt16BE(offset);
      if (size < 2 || offset + size > bytes.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && size >= 7) {
        return ['jpeg', bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
      }
      offset += size;
    }
    throw fail('DAMAGED');
  }
  throw fail('DAMAGED');
}

async function fileInfo(file) {
  const info = await lstat(file, {bigint: true});
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n ||
      comparable(await realpath(file)) !== comparable(file)) throw fail('LINK');
  return info;
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

async function withSource(file, fn) {
  let before, handle;
  try {
    before = await fileInfo(file);
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat({bigint: true});
    if (!sameFile(before, opened) || opened.nlink !== 1n ||
        comparable(await realpath(file)) !== comparable(file)) throw fail('SOURCE');
  } catch (error) {
    await handle?.close();
    throw error.importCode ? error : fail('SOURCE');
  }
  try {
    const result = await fn(handle, Number(before.size), before);
    const after = await handle.stat({bigint: true});
    if (!sameFile(before, after)) throw fail('SOURCE');
    return result;
  } finally { await handle.close(); }
}

async function readDigest(handle, expectedSize, sink) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of handle.createReadStream({autoClose: false, start: 0, end: expectedSize})) {
    size += chunk.length;
    if (size > expectedSize) throw fail('SOURCE');
    hash.update(chunk);
    if (sink) await sink.writeFile(chunk);
  }
  if (size !== expectedSize) throw fail('SOURCE');
  return hash.digest('hex');
}

async function digestFile(file, size) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try { return await readDigest(handle, size); }
  finally { await handle.close(); }
}

async function candidate(file, maxBytes) {
  if (/\.(lnk|url)$/i.test(file)) throw fail('LINK');
  const ext = path.extname(file).toLowerCase();
  if (ext === '.heic' || ext === '.heif') throw fail('HEIC');
  if (videoExtensions.has(ext)) throw fail('VIDEO');
  if (!Object.values(extensions).some(list => list.includes(ext))) throw fail('UNSUPPORTED');
  return withSource(file, async (handle, size, {dev,ino,mtimeNs,ctimeNs,size:originalSize}) => {
    if (size > maxBytes) throw fail('SIZE');
    if (!size) throw fail('DAMAGED');
    const bytes = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      const {bytesRead} = await handle.read(bytes, offset, Math.min(1024**2,size-offset), offset);
      if (!bytesRead) throw fail('SOURCE');
      offset += bytesRead;
    }
    const [format, width, height] = imageHeader(bytes);
    if (!extensions[format].includes(ext)) throw fail('FORMAT');
    if (!width || !height) throw fail('DAMAGED');
    if (width > Math.floor(MAX_IMAGE_PIXELS / height)) throw fail('PIXELS');
    if (format === 'png' && !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex')) ||
        format === 'jpeg' && bytes.lastIndexOf(Buffer.from([255,217])) < 2 ||
        format === 'gif' && bytes.at(-1) !== 59 ||
        format === 'webp' && bytes.readUInt32LE(4) + 8 !== bytes.length) throw fail('DAMAGED');
    try {
      const decoded = await loadImage(bytes);
      if (!decoded.width || !decoded.height) throw Error();
    } catch { throw fail('DAMAGED'); }
    return {sha: createHash('sha256').update(bytes).digest('hex'), size, ext,
      sourceInfo:{dev,ino,mtimeNs,ctimeNs,size:originalSize}};
  });
}

if (workerData === 'folder-image') {
  parentPort.on('message', async ({file,maxBytes}) => {
    try { parentPort.postMessage({value:await candidate(file,maxBytes)}); }
    catch (error) { parentPort.postMessage({error:error.importCode ?? 'SOURCE'}); }
  });
}

function imageWorker(maxBytes) {
  const worker = new Worker(new URL(import.meta.url), {workerData:'folder-image',execArgv:[]});
  let stopped = false, rejectCurrent;
  worker.on('error', () => {stopped=true;rejectCurrent?.(fail('SOURCE'));});
  worker.on('exit', () => {stopped=true;rejectCurrent?.(fail('SOURCE'));});
  return {
    validate(file) {
      if(stopped)throw fail('SOURCE');
      return new Promise((resolve,reject)=>{
        rejectCurrent=reject;
        worker.once('message', ({value,error})=>{
          rejectCurrent=null;
          if(error)reject(fail(error));
          else resolve(value);
        });
        worker.postMessage({file,maxBytes});
      });
    },
    close:()=>worker.terminate()
  };
}

function safeDestination(root, directory) {
  for (const folder of [root, path.dirname(directory), directory]) {
    const info = lstatSync(folder);
    if (!info.isDirectory() || info.isSymbolicLink() || comparable(realpathSync(folder)) !== comparable(folder)) throw fail('DESTINATION');
  }
}

const statusNames = {pending: '待匯入', copying: '待確認', added: '新增', duplicate: '重複', unsupported: '不支援', failed: '失敗', cancelled: '未匯入'};

export function createFolderImporter({
  db, getDestination, protectedRoots = [], assertReceipt, account = 'local', now = Date.now,
  maxBytes = MAX_MEDIA_BYTES, moveWithoutReplace, preferReceipts = async () => {},
  availableLedgerBytes = () => Infinity, diskReserve = 0, availableBytes = async root => {
    const disk = await statfs(root, {bigint: true});
    return disk.bavail * disk.bsize;
  },
}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS folder_import_batches (
      id TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER, source TEXT NOT NULL,
      root TEXT NOT NULL, directory TEXT NOT NULL, group_name TEXT NOT NULL, album TEXT NOT NULL,
      recursive INTEGER NOT NULL, state TEXT NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS folder_import_items (
      batch TEXT NOT NULL, idx INTEGER NOT NULL, name TEXT NOT NULL, sha TEXT, size INTEGER,
      ext TEXT, state TEXT NOT NULL, reason TEXT, target TEXT, imported INTEGER,
      PRIMARY KEY(batch,idx)
    );
    CREATE INDEX IF NOT EXISTS folder_import_sha ON folder_import_items(sha,state);
    CREATE INDEX IF NOT EXISTS folder_import_time ON folder_import_items(imported DESC) WHERE state='added';
    CREATE TABLE IF NOT EXISTS folder_import_duplicates (
      batch TEXT NOT NULL, idx INTEGER NOT NULL, location TEXT NOT NULL, PRIMARY KEY(batch,idx)
    );
  `);
  const sql = statement => db.prepare(statement);
  const getBatch = sql('SELECT * FROM folder_import_batches WHERE id=?');
  const getItems = sql('SELECT * FROM folder_import_items WHERE batch=? ORDER BY idx');
  const findImported = sql(`SELECT i.target AS file,b.group_name || '／相簿_' || b.album AS location
    FROM folder_import_items i JOIN folder_import_batches b ON b.id=i.batch
    WHERE i.sha=? AND i.state='added' AND i.size=? AND i.target IS NOT NULL`);
  // 先篩帳號及雜湊，再查收件主檔，避免逐筆連接整份歷史收件。
  const botOriginals = `SELECT f.sha,e.original_path AS file,'LINE 收件' AS location FROM inbox_files f
    CROSS JOIN inbox_events e ON e.account=f.account AND e.id=f.event_id
    WHERE f.account=? AND e.original_path IS NOT NULL AND e.kind IN ('image','file')`;
  const findBot = sql(botOriginals + ' AND f.sha=?');
  const listBot = sql(botOriginals + ' AND f.sha IN (SELECT value FROM json_each(?))');
  const addBatch = sql('INSERT INTO folder_import_batches VALUES(?,?,NULL,?,?,?,?,?,?,?,NULL)');
  const addItem = sql('INSERT INTO folder_import_items VALUES(?,?,?,?,?,?,?,?,NULL,NULL)');
  const setItem = sql('UPDATE folder_import_items SET state=?,reason=?,target=?,imported=? WHERE batch=? AND idx=?');
  const addDuplicate = sql('INSERT INTO folder_import_duplicates VALUES(?,?,?)');
  const setBatch = sql('UPDATE folder_import_batches SET state=?,error=?,ended=? WHERE id=?');
  let preview = null, active = null, scanning = false, worker, closing = false;
  const label = code => Object.hasOwn(reasons,code)?reasons[code]:null;

  async function matchingLocation(item, copies) {
    for (const {file, location} of copies) {
      try {
        const before = await lstat(file, {bigint:true});
        if (!before.isFile() || before.size !== BigInt(item.size)) continue;
        const resolved = await realpath(file);
        if (await digestFile(resolved, item.size) !== item.sha) continue;
        const after = await lstat(file, {bigint:true});
        if (after.isFile() && sameFile(before,after) &&
            comparable(await realpath(file)) === comparable(resolved)) return location;
      } catch { /* 原圖失聯、無法讀取或在核對時被移走，繼續找其他副本。 */ }
    }
    return null;
  }

  async function existingLocation(item, botByHash) {
    const imported = await matchingLocation(item, findImported.all(item.sha, item.size));
    if (imported) return imported;
    const bot = botByHash ? botByHash.get(item.sha) ?? [] : findBot.all(account, item.sha);
    return matchingLocation(item, bot);
  }

  async function destinationRoot() {
    try {
      const requested = validateRoot(getDestination());
      assertReceipt?.(requested);
      const root = await realpath(requested);
      assertReceipt?.(root);
      if ((await lstat(root)).isDirectory()) return root;
    } catch { /* 磁碟未接上或無法存取。 */ }
    throw fail('DESTINATION');
  }

  async function locations({source, group, album, recursive}) {
    group = component(group, '群組名稱');
    album = component(album, '相簿名稱');
    if (typeof source !== 'string' || !path.isAbsolute(source) || source.startsWith('\\\\') ||
        source.startsWith('//') || source.includes('\0')) throw Error('請先選擇本機來源資料夾');
    let root, selected;
    try {
      root = await destinationRoot();
      assertReceipt?.(source);
      selected = await realpath(path.resolve(source));
      assertReceipt?.(selected);
      if (comparable(selected) !== comparable(path.resolve(source)) || !(await lstat(selected)).isDirectory()) throw Error();
    } catch { throw Error('請先確認來源與收件磁碟已接上，並選擇資料夾本身'); }
    for (const protectedRoot of protectedRoots) {
      const canonical = await realpath(protectedRoot).catch(() => path.resolve(protectedRoot));
      if (overlaps(canonical, selected) || overlaps(canonical, root)) throw Error('收件根目錄或來源不得與程式及設定資料夾重疊');
    }
    if (overlaps(root, selected)) throw Error('收件根目錄本身、子資料夾及上層均不能當來源');
    const directory = path.join(root, group, '相簿_' + album);
    if (directory.length > 196) throw Error('存檔位置太長，請縮短群組或相簿名稱');
    return {source: selected, group, album, recursive: recursive === true, root, directory};
  }

  async function inspect(current, worker, name) {
    try {
      const file = path.join(current.source, name);
      if (!inside(current.source, file)) throw fail('SOURCE');
      const entry = await worker.validate(file);
      return {name, state: 'pending', ...entry};
    } catch (error) {
      const reason = error.importCode ?? 'SOURCE';
      const state = ['FORMAT','UNSUPPORTED','HEIC','VIDEO','LINK'].includes(reason) ? 'unsupported' : 'failed';
      return {name, state, reason};
    }
  }

  async function* names(folder, recursive, relative = '') {
    const dir = await opendir(path.join(folder, relative));
    for await (const entry of dir) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (!recursive) continue;
        const target = path.join(folder, name);
        if (comparable(await realpath(target).catch(() => '')) !== comparable(target)) yield {name, link: true};
        else yield* names(folder, recursive, name);
      } else if (!ignoredName(entry.name)) yield {name, link: entry.isSymbolicLink()};
    }
  }

  function summary(items) {
    const count = {total: items.length, added: 0, duplicate: 0, unsupported: 0, failed: 0, pending: 0, cancelled: 0};
    for (const item of items) count[item.state === 'copying' ? 'pending' : item.state]++;
    return count;
  }
  async function recover(current) {
    const rows = sql(`SELECT i.*,b.directory FROM folder_import_items i JOIN folder_import_batches b ON b.id=i.batch
      WHERE i.state IN ('copying','pending') AND b.root=?`).all(current.root);
    for (const item of rows) {
      const temp = path.join(item.directory, '.' + item.batch + '-' + item.idx + '.part');
      let matching = false;
      try { safeDestination(current.root, item.directory); }
      catch { continue; }
      try {
        const info = item.target ? await lstat(item.target) : null;
        if (info?.isFile() && info.size === item.size && inside(item.directory,item.target)) {
          matching = await digestFile(item.target, item.size) === item.sha;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') continue;
      }
      try { safeDestination(current.root, item.directory); }
      catch { continue; }
      try { await unlink(temp); }
      catch (error) { if (error.code !== 'ENOENT' || item.state==='pending') continue; }
      setItem.run(matching ? 'added' : 'failed', matching ? null : 'INTERRUPTED',
        matching ? item.target : null, matching ? now() : null, item.batch, item.idx);
    }
  }

  async function scan(options, retries = null) {
    if (closing || active || scanning) throw Error('請先等待目前的匯入操作完成');
    scanning = true; preview = null;
    try {
      const current = await locations(options);
      await recover(current);
      if(closing)throw Error('背景服務正在關閉');
      worker = imageWorker(maxBytes);
      const items = [];
      if (retries) {
        const failed = retries();
        if(!failed.length)throw Error('沒有可重試的失敗照片');
        for (const item of failed) {
          if(closing)throw Error('背景服務正在關閉');
          if (!ignoredName(path.basename(item.name))) items.push(await inspect(current, worker, item.name));
        }
      } else {
        try {
          for await (const entry of names(current.source, current.recursive)) {
            if(closing)throw Error('背景服務正在關閉');
            items.push(entry.link ? {name: entry.name, state:'unsupported',reason:'LINK'} : await inspect(current, worker, entry.name));
            if (items.length >= 20000) throw Error('limit');
          }
        } catch { throw Error('請先檢查來源的權限與磁碟，或分批選擇（每批少於 20,000 個項目）'); }
      }
      const pending=items.filter(item=>item.state==='pending');
      const botByHash=new Map();
      const candidates=[...new Set(pending.map(item=>item.sha))];
      for (const row of listBot.all(account,JSON.stringify(candidates))) {
        if (!botByHash.has(row.sha)) botByHash.set(row.sha, []);
        botByHash.get(row.sha).push(row);
      }
      const seen=new Set();
      for (const item of pending) {
        if(closing)throw Error('背景服務正在關閉');
        if (seen.has(item.sha) || await existingLocation(item, botByHash)) item.state='duplicate';
        seen.add(item.sha);
      }
      await checkRoot(current);
      preview = {...current, id: randomUUID(), items};
      const unsupportedReasons = [...new Set(items.filter(item=>item.state==='unsupported').map(item=>label(item.reason)))];
      return {id:preview.id, directory:current.directory, ...summary(items), unsupportedReasons};
    } finally { await worker?.close(); worker=undefined;scanning=false; }
  }

  async function ensureSpace(root, required) {
    try {
      if (required && await availableBytes(root) < required + BigInt(diskReserve)) throw fail('SPACE');
    } catch (error) { throw error.importCode ? error : fail('DESTINATION'); }
  }

  async function checkRoot(context) {
    const root = await destinationRoot();
    if (comparable(root) !== comparable(context.root)) throw fail('DESTINATION');
  }

  async function checkTarget(context) {
    await checkRoot(context);
    for (const dir of [path.dirname(context.directory), context.directory]) {
      assertReceipt?.(dir);
      await mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink() || comparable(await realpath(dir)) !== comparable(dir)) throw fail('DESTINATION');
    }
  }

  async function prepareCopy(context, item, idx) {
    const file = path.join(context.source, item.name);
    const temp = path.join(context.directory, '.' + context.id + '-' + idx + '.part');
    const work = {item,idx,temp,state:'failed',reason:null,target:null,hasTemp:false};
    try {
      assertReceipt?.(file);
      assertReceipt?.(temp);
      await withSource(file, async (source, size) => {
        if(size!==item.size)throw fail('SOURCE');
        const output = await open(temp,'wx');
        work.hasTemp=true;
        try{
          if(await readDigest(source,size,output)!==item.sha)throw fail('SOURCE');
          await output.sync();
        }finally{await output.close();}
      });
      if(await digestFile(temp,item.size)!==item.sha)throw fail('DESTINATION');
      work.state='ready';
    }catch(error){work.reason=error.importCode??(error.code==='ENOSPC'?'SPACE':'DESTINATION');}
    return work;
  }

  function writeResults(callback){
    db.exec('BEGIN IMMEDIATE');
    try{callback();db.exec('COMMIT');}
    catch(error){db.exec('ROLLBACK');throw error;}
  }

  function assignTarget(context, work, reserved){
    const {item}=work;
    const stem=path.basename(item.name,path.extname(item.name));
    for(let i=1;i<=20000;i++){
      const suffix=i===1?'':'_'+i;
      const target=path.join(context.directory,safeName(stem,239-context.directory.length-suffix.length-item.ext.length)+suffix+item.ext);
      const key=comparable(target);
      if(reserved.has(key))continue;
      try{lstatSync(target);reserved.add(key);}
      catch(error){if(error.code!=='ENOENT')throw error;reserved.add(key);return target;}
    }
    throw fail('DESTINATION');
  }

  async function publish(context,work,reserved){
    for(;;){
      // 這兩種存檔方式遇到同名檔都會失敗，連預覽後才出現的檔也不覆蓋。
      safeDestination(context.root,context.directory);
      assertReceipt?.(context.directory);
      assertReceipt?.(work.temp);
      try{linkSync(work.temp,work.target);return;}
      catch(error){
        if(error.code!=='EEXIST'){
          if(!['EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS','EINVAL','EMLINK'].includes(error.code))throw error;
          if(!moveWithoutReplace)throw fail('PUBLISH');
          if(await moveWithoutReplace(work.temp,work.target))return;
        }
      }
      work.target=assignTarget(context,work,reserved);
      setItem.run('copying',null,work.target,null,context.id,work.idx);
    }
  }

  function recordDuplicate(batch,idx,location){
    setItem.run('duplicate',null,null,null,batch,idx);
    addDuplicate.run(batch,idx,location);
  }

  async function completeBlock(context,block){
    // 每次只並行複製兩張。資料庫交易不跨檔案存取或 LINE 處理。
    const prepared=[];
    const reserved=new Set();
    try{
      if (block.some(([,item])=>item.state==='duplicate')) {
        await ensureSpace(context.root,block.reduce((sum,[,item])=>sum+BigInt(item.size),0n));
      }
      for(let i=0;i<block.length&&!context.cancelled;i+=2){
        await preferReceipts();
        await checkTarget(context);
        if(context.cancelled)break;
        prepared.push(...await Promise.all(block.slice(i,i+2).map(([idx,item])=>prepareCopy(context,item,idx))));
      }
      if(prepared.some(work=>work.state==='ready')&&!context.cancelled){
        safeDestination(context.root,context.directory);
        writeResults(()=>{
          for(const work of prepared){
            if(work.state!=='ready')continue;
            work.target=assignTarget(context,work,reserved);
            setItem.run('copying',null,work.target,null,context.id,work.idx);
          }
        });
      }
      for(const work of prepared){
        if(work.state!=='ready')continue;
        try{
          if(!context.cancelled)work.location=await existingLocation(work.item);
          if(context.cancelled)work.state='cancelled';
          else if(work.location)work.state='duplicate';
          else{
            await publish(context,work,reserved);
            work.state='added';
          }
        }catch(error){
          work.state='failed';
          work.reason=error.importCode??(error.code==='ENOSPC'?'SPACE':'DESTINATION');
        }
      }
    }finally{
      for(const work of prepared){
        if(work.hasTemp){
          try{
            try{safeDestination(context.root,context.directory);}
            catch{throw fail('DESTINATION');}
            await unlink(work.temp);
          }
          catch(error){
            if(error.code!=='ENOENT'){
              work.state='copying';
              work.reason??='DESTINATION';
            }
          }
        }
        if(work.state==='ready'){
          work.state=context.cancelled?'cancelled':'failed';
          work.reason=context.cancelled?null:'DESTINATION';
        }
      }
      if(prepared.length)writeResults(()=>{
        for(const work of prepared){
          const saved=work.state==='added';
          if(work.state==='duplicate')recordDuplicate(context.id,work.idx,work.location);
          else setItem.run(work.state,work.reason,saved||work.state==='copying'?work.target:null,saved?now():null,context.id,work.idx);
        }
      });
      context.processed+=prepared.length;
      if(prepared.some(work=>work.state==='copying'))throw fail('DESTINATION');
    }
  }

  async function run(context) {
    let error=null;
    const block=[], checked=[];
    const saveChecked = () => {
      for (const [idx,location] of checked) {
        if(location)recordDuplicate(context.id,idx,location);
        else setItem.run('failed','SOURCE',null,null,context.id,idx);
      }
    };
    try{
      const items=context.items;
      await checkRoot(context);
      const plannedBytes=items.reduce((sum,item)=>sum+(item.state==='pending'?BigInt(item.size):0n),0n);
      if(plannedBytes){
        await ensureSpace(context.root,plannedBytes);
        await checkTarget(context);
      }
      for(const [idx,item] of items.entries()){
        if(context.cancelled)break;
        if(item.state==='duplicate'){
          // 先確認前一張同內容的照片已成功存檔。
          if(block.some(([,earlier])=>earlier.sha===item.sha)){
            await completeBlock(context,block.splice(0));
          }
          if(context.cancelled)break;
          const location=await existingLocation(item);
          const currentSource=location?await fileInfo(path.join(context.source,item.name)).catch(()=>null):null;
          if(context.cancelled)break;
          if(location){
            checked.push([idx,currentSource&&sameFile(item.sourceInfo,currentSource)?location:null]);
            if (checked.length === 12) {
              writeResults(saveChecked);
              checked.length = 0;
            }
            continue;
          }
          context.target++;
        }
        if(item.state==='pending'||item.state==='duplicate')block.push([idx,item]);
        if(block.length===12){
          if(availableLedgerBytes()<1024**2)throw fail('LEDGER_SPACE');
          await completeBlock(context,block.splice(0));
        }
      }
      if(block.length&&!context.cancelled)await completeBlock(context,block);
      if(!context.cancelled)await checkRoot(context);
    }catch(cause){error=cause.importCode??'DESTINATION';}
    finally{
      try{
        writeResults(()=>{
          saveChecked();
          sql("UPDATE folder_import_items SET state=?,reason=? WHERE batch=? AND state='pending'").run(
            context.cancelled?'cancelled':'failed',context.cancelled?null:(error??'INTERRUPTED'),context.id);
          const totals=summary(getItems.all(context.id));
          setBatch.run(context.cancelled?'cancelled':
            (error||totals.failed||totals.unsupported||totals.pending?'partial':'completed'),error,now(),context.id);
        });
      }finally{active=null;}
    }
  }

  function start(id) {
    if (closing || active || scanning || !preview || preview.id !== id) throw Error('請先重新預覽匯入資料');
    const context = preview;
    const ledgerCost = context.items.reduce((sum,item)=>sum+2*Buffer.byteLength(item.name)+640,1024**2);
    if(availableLedgerBytes()<ledgerCost)throw Error('請先釋出本機收件資料空間後再匯入');
    db.exec('BEGIN');
    try {
      addBatch.run(id, now(), context.source, context.root, context.directory, context.group, context.album, +context.recursive, 'running');
      for (const [idx, item] of context.items.entries()) {
        const state = item.state === 'duplicate' ? 'pending' : item.state;
        addItem.run(id, idx, item.name, item.sha ?? null, item.size ?? null, item.ext ?? null, state, item.reason ?? null);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    context.target = context.items.filter(item=>item.state==='pending').length;
    context.processed = 0;
    active = context; preview = null;
    context.task = run(context).catch(() => { /* 中斷紀錄在下次開啟後可重試。 */ });
    return status(id);
  }

  function status(id, offset = -1, duplicateOffset = 0) {
    const batch = getBatch.get(id);
    if (!batch) throw Error('沒有這筆匯入紀錄');
    const count = {total:0,added:0,duplicate:0,unsupported:0,failed:0,pending:0,cancelled:0};
    for (const row of sql('SELECT state,COUNT(*) AS total FROM folder_import_items WHERE batch=? GROUP BY state').all(id)) {
      count.total += row.total;
      count[row.state === 'copying' ? 'pending' : row.state] += row.total;
    }
    const ongoing = active?.id === id;
    const rows = offset < 0 ? [] : sql("SELECT name,state,reason FROM folder_import_items WHERE batch=? AND (state IN ('failed','unsupported','cancelled') OR (state IN ('copying','pending') AND ?)) ORDER BY idx LIMIT 30 OFFSET ?").all(id, +!ongoing, offset);
    const duplicates = offset < 0 || ongoing ? [] : sql(`SELECT i.name,d.location
      FROM folder_import_items i LEFT JOIN folder_import_duplicates d ON d.batch=i.batch AND d.idx=i.idx
      WHERE i.batch=? AND i.state='duplicate' ORDER BY i.idx LIMIT 30 OFFSET ?`).all(id,duplicateOffset);
    return {id, ...count, state:batch.state === 'running' && active?.id !== id ? 'interrupted' : batch.state,
      directory:batch.directory, error:label(batch.error), target:ongoing?active.target:undefined,
      processed:ongoing?active.processed:undefined, duplicates,
      issues:rows.map(r => ({name:r.name,status:statusNames[r.state],reason:label(r.reason)}))};
  }

  function cancel(id) {
    if (active?.id === id) active.cancelled = true;
    if (preview?.id === id) preview = null;
    return true;
  }
  async function retry(id) {
    const batch = getBatch.get(id);
    if (!batch) throw Error('沒有這筆匯入紀錄');
    return scan({source:batch.source,group:batch.group_name,album:batch.album,recursive:!!batch.recursive},
      ()=>getItems.all(id).filter(item => ['failed','pending','copying'].includes(item.state)));
  }
  async function shutdown() {
    closing=true;
    if(active){active.cancelled=true;await active.task;}
    await worker?.close();
  }
  function history() {
    return sql('SELECT id,group_name,album,started FROM folder_import_batches ORDER BY started DESC,rowid DESC LIMIT 20').all().map(
      row => ({...status(row.id), ...row}));
  }
  function original(id) {
    const match = /^manual:([a-f0-9-]{36}):(\d+)$/.exec(id);
    if (!match) return null;
    return sql(`SELECT i.target AS file,b.root FROM folder_import_items i JOIN folder_import_batches b ON b.id=i.batch
      WHERE i.batch=? AND i.idx=? AND i.state='added'`).get(match[1],Number(match[2]));
  }
  function errors(version) {
    return sql(`SELECT b.started AS received,i.reason AS reason
      FROM folder_import_items i JOIN folder_import_batches b ON b.id=i.batch
      WHERE i.reason IS NOT NULL ORDER BY b.started DESC,i.idx LIMIT 1000`).all().map(
      row => ({version,id:'folder-import',received:row.received,
        error:Object.hasOwn(reasons,row.reason)?'IMPORT_'+row.reason:'OTHER_ERROR',
        redactedCount:+!Object.hasOwn(reasons,row.reason)}));
  }
  return {scan,start,status,cancel,retry,shutdown,resume(){closing=false;},history,original,errors};
}
