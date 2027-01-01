import path from 'node:path';
import {lstat, realpath, readdir, mkdir, open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';

export const defaultCategories = ['建築圖', '結構圖', '水電圖', '景觀圖', '建照圖', '施工圖'];
const dayMs = 86400000;
const compare = new Intl.Collator('zh-Hant', {numeric: true}).compare;
const identity = info => [info.dev, info.ino];
const fileIdentity = info => [...identity(info), info.size, info.mtimeNs].map(String).join(':');
const samePath = (a, b) => path.relative(a, b) === '';
const hashId = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 24);

export function localDrawingPath(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.startsWith('\\\\') ||
      folder.startsWith('//') || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(folder))) {
    throw Error('圖說資料夾須位於本機或外接硬碟');
  }
  return path.resolve(folder);
}

async function directory(folder) {
  const info = await lstat(folder, {bigint: true});
  if (!info.isDirectory() || !samePath(await realpath(folder), folder)) throw Error('圖說資料夾含捷徑或無法使用');
  return identity(info).map(String).join(':');
}

export async function prepareDrawingRoot(folder, {create = false} = {}) {
  folder = localDrawingPath(folder);
  // Canonicalize ordinary path aliases such as Windows short names after
  // checking that the selected directory and its parents are not reparse links.
  let parent = create ? path.dirname(folder) : folder;
  for (;;) {
    if (!(await lstat(parent)).isDirectory()) throw Error('圖說資料夾含捷徑或無法使用');
    const next = path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  if (create) {
    folder = path.join(await realpath(path.dirname(folder)), path.basename(folder));
    await mkdir(folder, {recursive: true});
    if (!(await lstat(folder)).isDirectory()) throw Error('圖說資料夾含捷徑或無法使用');
  }
  folder = localDrawingPath(await realpath(folder));
  return {folder, key: await directory(folder)};
}

export async function createDrawingSite(root, input) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 80 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name)) throw Error('請填寫有效的案場資料夾名稱');
  if ((await prepareDrawingRoot(root.folder)).key !== root.key) throw Error('圖說資料夾已變更，請重新選擇');
  const site = path.join(root.folder, name);
  await mkdir(site, {recursive: true});
  await directory(site);
  for (const type of defaultCategories) {
    const folder = path.join(site, type);
    await mkdir(folder, {recursive: true});
    await directory(folder);
  }
}

export function drawingNumber(value) {
  return value.normalize('NFKC').toUpperCase().replace(/[\s_\p{Dash_Punctuation}]+/gu, '');
}

export function parseDrawingName(filename) {
  const stem = filename.replace(/\.pdf$/i, '');
  const normalized = stem.normalize('NFKC');
  const match = /^(?:[A-Z]\d-)?([A-Z]{1,3}\d*[a-z]?(?:-[A-Z]{0,2}\d+[a-z]?(?:[~-]\d+)*|-[A-Z]{1,3})*)[ _]+(.+)$/i.exec(normalized);
  return {number: match?.[1].toUpperCase() ?? '', name: match?.[2] ?? stem};
}

export function drawingDate(folder) {
  const match = /(?:^|[^0-9])(?:(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2})|(\d{3})(\d{2})(\d{2}))(?![0-9])/.exec(folder);
  if (!match) return null;
  const date = match[1] ? match.slice(1, 4) : match[4] ? match.slice(4, 7) : [Number(match[7]) + 1911, match[8], match[9]];
  const value = date.join('-');
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

const localDate = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const parsedFloor = Object.fromEntries(Array.from('零一二三四五六七八九十壹貳參肆伍陸柒捌玖拾').map((char, i) => [char, i <= 10 ? i : i - 10]));
const searchText = value => value.normalize('NFKC').toLowerCase();
// 檔名中單獨的 B3 可能只是圖號，寫明 F 才當成樓層。
function foldFloor(value, bareBasement = true) {
  return value
    .replace(/[零一二三四五六七八九十壹貳參肆伍陸柒捌玖拾兩]+(?=[層樓])/gu, chars => {
      const parts = Array.from(chars, char => char === '兩' ? 2 : parsedFloor[char]);
      const ten = parts.indexOf(10);
      if (ten < 0) return parts.join('');
      return String((parts[ten - 1] || 1) * 10 + (parts[ten + 1] || 0));
    })
    .replace(bareBasement ? /(?<![a-z0-9])b(\d+)(?:fl?)?(?![a-z0-9])/g : /(?<![a-z0-9])b(\d+)fl?(?![a-z0-9])/g, '地下$1層')
    .replace(/(?<![a-z0-9])(\d+)fl?(?![a-z0-9])/g, '$1層')
    .replace(/0*(\d+)[層樓]/g, '$1層');
}

export function searchDrawings(category, query) {
  const value = searchText(query).trim();
  if (!value) return [];
  const exactNumber = drawingNumber(value);
  const words = value.split(/\s+/).map(word => {
    const folded = foldFloor(word);
    const parts = folded.split(/(\d+層)/);
    const floor = parts.length > 1
      ? new RegExp(parts.map((part, index) => index % 2 ? '(?<!\\d)' + part : RegExp.escape(part)).join(''))
      : null;
    return {word, floor, number: floor ? drawingNumber(word) : ''};
  });
  return category.rows.flatMap(row => row.files.filter(file => {
    const number = file.number ? drawingNumber(file.number) : '';
    if (number && exactNumber === number) return true;
    const name = foldFloor(searchText(file.name)), full = searchText(file.filename);
    const foldedFull = foldFloor(full, false);
    return words.every(term => term.floor
      ? term.floor.test(name) || term.floor.test(foldedFull) || Boolean(number && term.number === number)
      : name.includes(term.word) || full.includes(term.word));
  }));
}

async function fileInfo(filename) {
  const info = await lstat(filename, {bigint: true});
  if (!info.isFile() || !samePath(await realpath(filename), filename)) throw Error('圖面檔案無法使用');
  return info;
}

export async function openDrawing(root, file) {
  const filename = path.resolve(root.folder, file.relative), relative = path.relative(root.folder, filename);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
      path.extname(filename).toLowerCase() !== '.pdf') throw Error('圖面檔案無法使用');
  if (await directory(root.folder) !== root.key || fileIdentity(await fileInfo(filename)) !== file.identity) throw Error('圖面檔案已變更');
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat({bigint: true});
    if (!info.isFile() || fileIdentity(info) !== file.identity ||
        fileIdentity(await fileInfo(filename)) !== file.identity || await directory(root.folder) !== root.key) {
      throw Error('圖面檔案已變更');
    }
    return {handle, size: Number(info.size)};
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function drawingCountLabel(type, separator) {
  const unidentified = type.rows.length - type.numberCount;
  if (!type.numberCount && unidentified) return unidentified + ' 個檔案，未辨識圖號';
  return type.numberCount + ' 個圖號' + (unidentified ? separator + '另有 ' + unidentified + ' 個未辨識圖號' : '');
}

export async function scanDrawingCatalog(root, now) {
  const catalog = {root, scannedAt: now, sites: [], skipped: 0, unidentified: [], misplaced: []};
  if (await directory(root.folder) !== root.key) throw Error('圖說資料夾已變更');
  const relative = file => path.relative(root.folder, file);
  async function entries(folder) {
    await directory(folder);
    return (await readdir(folder, {withFileTypes: true})).sort((a, b) => compare(a.name, b.name));
  }
  function reportOutside(entry, file) {
    if (entry.isFile() && /\.pdf$/i.test(entry.name)) catalog.misplaced.push(relative(file));
    else catalog.skipped++;
  }
  async function scanCategory(folder, category, dates) {
    const pending = [{folder, dates}];
    const groups = new Map(), unmatched = [];
    for (let index = 0; index < pending.length; index++) {
      const current = pending[index];
      for (const entry of await entries(current.folder)) {
        const file = path.join(current.folder, entry.name);
        if (entry.isDirectory()) {
          pending.push({folder: file, dates: drawingDate(entry.name) ?? current.dates});
          continue;
        }
        if (!entry.isFile() || !/\.pdf$/i.test(entry.name)) {
          catalog.skipped++;
          continue;
        }
        const info = await fileInfo(file);
        const parsed = parseDrawingName(entry.name);
        const record = {...parsed, filename: entry.name, relative: relative(file), identity: fileIdentity(info),
          date: current.dates ?? localDate(Math.floor(Number(info.mtimeMs))), fromMtime: !current.dates};
        if (!record.number) {
          catalog.unidentified.push(record.relative);
          unmatched.push({number: '', name: record.name, date: record.date, files: [record]});
          continue;
        }
        const key = drawingNumber(record.number), existing = groups.get(key);
        if (!existing || record.date > existing.date) {
          groups.set(key, {number: record.number, name: record.name, date: record.date, files: [record]});
        } else if (record.date === existing.date) {
          existing.files.push(record);
          if (record.name.length < existing.name.length) existing.name = record.name;
        }
      }
    }
    category.rows = [...[...groups.values()].sort((a, b) => compare(a.number, b.number)), ...unmatched.sort((a, b) => compare(a.name, b.name))];
    category.numberCount = groups.size;
    category.updated = category.rows.reduce((latest, row) => row.date > latest ? row.date : latest, '');
    for (const row of category.rows) {
      const days = (Date.parse(localDate(now)) - Date.parse(row.date)) / dayMs;
      row.recent = days >= 0 && days <= 30;
    }
  }
  for (const siteEntry of await entries(root.folder)) {
    const folder = path.join(root.folder, siteEntry.name);
    if (!siteEntry.isDirectory()) {
      reportOutside(siteEntry, folder);
      continue;
    }
    const site = {name: siteEntry.name, id: hashId(root.folder, root.key, siteEntry.name, await directory(folder)), categories: []};
    for (const entry of await entries(folder)) {
      const child = path.join(folder, entry.name);
      if (!entry.isDirectory()) {
        reportOutside(entry, child);
        continue;
      }
      const category = {id: hashId(site.id, entry.name), name: entry.name};
      await scanCategory(child, category, drawingDate(entry.name) ?? drawingDate(site.name));
      if (category.rows.length) site.categories.push(category);
    }
    catalog.sites.push(site);
  }
  if (await directory(root.folder) !== root.key) throw Error('圖說資料夾已變更');
  return catalog;
}
