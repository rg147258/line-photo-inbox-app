import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import {randomBytes} from 'node:crypto';
import {createTemporaryLinks, PUBLIC_TTL} from './transport.mjs';
import {openDrawingStore} from './drawing-store.mjs';
import {drawingEntryData,drawingDisabledReply} from './rich-menu.mjs';
import {drawingCountLabel, localDrawingPath, prepareDrawingRoot, createDrawingSite, openDrawing, searchDrawings} from './drawing-catalog.mjs';

const inactivity = 10 * 60000;
const previewLimit = 15000;
const replyLimit = 60000;
const cacheLimit = 500 * 1024 ** 2;
const pageSize = 6;
const entryWord = '查圖面';
const missing = '檔案已不在，請管理者重新掃描';
const approvedOnly = '尚未開通，請找管理者';
const noSites = '請管理者設定案場';
const denied = '目前無法查詢這個案場，請重新選擇。';
const restart = '請輸入「查圖面」重新開始。';
const failed = '圖面查詢暫時無法使用，請稍後再試。';
const syncedDefault = 'Windows「文件」位在 OneDrive 裡。請先按「選擇圖說資料夾」改選本機位置。';
const change = ['換案場', 'sites'];
const end = ['結束查圖', 'end'];
const compactId = () => randomBytes(9).toString('base64url');
const postback = (flow, [label, action, arg]) => ({
  type: 'postback', label, data: ['dq', flow.id, action, arg].filter(value => value !== undefined).join(':')
});
const text = (value, flow, shortcuts = []) => ({
  type: 'text', text: value, ...(shortcuts.length ? {quickReply: {
    items: shortcuts.map(shortcut => ({type: 'action', action: postback(flow, shortcut)}))
  }} : {})
});
const localTime = ms => new Date(ms + 8 * 3600000).toISOString().slice(11, 16);
const fullTime = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' (UTC+8)';
const sameRoot = (a, b) => a?.key === b?.key && a?.folder === b?.folder;
const folderContains = (parent, child) => {
  const relative = path.relative(parent, child);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
};

export function isOneDrivePath(folder, env = {}) {
  const windows = path.win32;
  if (!folder || !windows.isAbsolute(folder)) return false;
  const normalized = windows.normalize(folder).toLowerCase();
  const roots = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]
    .filter(root => typeof root === 'string' && windows.isAbsolute(root));
  // 個人與公司 OneDrive 可能並存，環境變數不一定列全，資料夾名稱也要看。
  return roots.some(root => {
    const prefix = windows.normalize(root).toLowerCase().replace(/\\+$/, '');
    return normalized === prefix || normalized.startsWith(prefix + '\\');
  }) || normalized.split('\\').some(part => /^onedrive(?:$| - )/.test(part));
}

export async function runDrawingWorker(job, args, timeout) {
  const worker = new Worker(new URL('./drawing-worker.mjs', import.meta.url), {workerData: {job, args}});
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', ({result, memory, code}) => {
        if (code) reject(Object.assign(Error('DRAWING_WORKER_FAILED'), {code}));
        else resolve({result, memory});
      });
      worker.once('error', reject);
      worker.once('exit', () => reject(Error('DRAWING_WORKER_EXIT')));
      timer = setTimeout(() => reject(Error('DRAWING_WORKER_TIMEOUT')), timeout);
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export function createDrawingQuery({core, appData, line, now, baseUrl, assertDrawingRoot = () => {},
  accepting = () => true, worker = runDrawingWorker}) {
  let store, catalog, config = {enabled: false, root: null};
  let unavailable = false, scanTask, scanError = '', editing = false, closing = false;
  let setupWarning = '';
  let previewTail = Promise.resolve();
  try {
    store = openDrawingStore(appData);
    if (store) {
      config = store.config();
      catalog = store.catalog();
    }
  } catch {
    unavailable = true;
    store?.close();
    store = undefined;
  }
  const flows = new Map(), queue = new Map(), links = new Map(), previewRequests = new Set();
  const temporary = createTemporaryLinks({now, baseUrl, route: 'drawings'});
  let previewBytes = 0, cleaned = 0;
  const activeCatalog = () => config.root && sameRoot(catalog?.root, config.root) ? catalog : null;
  const installedFont = () => core.settings.getTemplate(core.settings.getGlobal().defaultTemplateId)?.appearance?.fontFamily;
  const permission = user => core.getUser(user)?.state === 'approved';
  const allowedSites = user => {
    if (!permission(user) || !store) return [];
    const allowed = new Set(store.grants(user).map(site => site.site));
    return (activeCatalog()?.sites ?? []).filter(site => allowed.has(site.id));
  };
  const canOpen = (user, site) => accepting() && config.enabled && allowedSites(user).some(value => value.id === site);

  function cleanup() {
    if (!store) return;
    const time = now();
    for (const [key, link] of links) {
      if (time < link.expiresAt) continue;
      previewBytes -= link.bytes?.length ?? 0;
      links.delete(key);
    }
    for (const [user, flow] of flows) {
      if (flow.expires + PUBLIC_TTL <= time) flows.delete(user);
      else if (flow.expires <= time) flow.results = undefined;
      if (flow.pending?.expires <= time || !permission(user)) flow.pending = undefined;
    }
    if (time >= cleaned) {
      store?.cleanup(time);
      cleaned = time + 60000;
    }
  }
  function clearLinks() {
    links.clear();
    previewBytes = 0;
  }

  async function guardedFolder(folder) {
    folder = localDrawingPath(folder);
    if (folderContains(appData, folder) || folderContains(folder, appData)) throw Error('圖說資料夾不得與程式資料夾重疊');
    await assertDrawingRoot(folder);
    return folder;
  }
  function editable() {
    if (unavailable) throw Error('圖面目錄無法讀取，請檢查程式資料位置');
    if (editing || scanTask || closing) throw Error('請先等待圖面資料夾操作完成');
  }
  async function configure({enabled, folder, documents, oneDriveEnv = process.env} = {}) {
    editable();
    editing = true;
    try {
      let root = config.root;
      if (folder !== undefined || (enabled === true && !root)) {
        const create = folder === undefined;
        try {
          let requested = folder;
          if (create) {
            const parent = localDrawingPath(documents);
            requested = path.join(parent, 'LINE圖說資料');
            if (isOneDrivePath(parent, oneDriveEnv) || isOneDrivePath(await realpath(parent), oneDriveEnv)) {
              setupWarning = syncedDefault;
              return status();
            }
          }
          root = await prepareDrawingRoot(await guardedFolder(requested), {create});
        } catch (error) {
          if (error.message.startsWith('圖說資料夾')) throw error;
          throw Error(create ? '圖說資料夾無法在 Windows「文件」下建立，請檢查目前執行身分的存取權' : '圖說資料夾無法使用，請檢查位置與存取權');
        }
      }
      const oneDrive = folder === undefined ? config.oneDrive :
        isOneDrivePath(folder, oneDriveEnv) || isOneDrivePath(root.folder, oneDriveEnv);
      const next = {enabled: enabled === undefined ? config.enabled : enabled === true, root, oneDrive};
      store ??= openDrawingStore(appData, true);
      store.saveConfig(next);
      if (!sameRoot(root, config.root) || !next.enabled) {
        flows.clear();
        clearLinks();
      }
      config = next;
      setupWarning = '';
      scanError = '';
      return status();
    } finally {
      editing = false;
    }
  }
  async function addSite(name) {
    editable();
    if (!config.enabled || !config.root) throw Error('請先開啟圖面查詢');
    editing = true;
    try {
      await guardedFolder(config.root.folder);
      await createDrawingSite(config.root, name);
    } catch (error) {
      if (/^(圖說資料夾|請填)/.test(error.message)) throw error;
      throw Error('圖說資料夾無法建立案場，請檢查位置與存取權');
    } finally {
      editing = false;
    }
  }
  function startScan() {
    editable();
    if (!config.enabled || !config.root) throw Error('請先開啟圖面查詢');
    scanError = '';
    const root = config.root;
    scanTask = (async () => {
      await guardedFolder(root.folder);
      const {result} = await worker('scan', {root, now: now(), preferred: installedFont()}, 120000);
      store.saveCatalog(result);
      catalog = result.catalog;
      clearLinks();
      for (const flow of flows.values()) flow.results = undefined;
    })().catch(error => {
      scanError = error.code === 'FONT' ? '圖面索引需要可顯示圖名的已安裝字型。' :
        error.code === 'LIMIT' ? '圖面索引圖片超過暫存上限。' : '圖面掃描失敗，請檢查資料夾是否可讀。';
      if (activeCatalog()) scanError += ' 已保留上次目錄。';
    }).finally(() => { scanTask = undefined; });
    return status();
  }
  function status() {
    const current = activeCatalog();
    return {
      enabled: config.enabled, folder: config.root?.folder ?? '', scanning: Boolean(scanTask),
      oneDrive: config.oneDrive ?? isOneDrivePath(config.root?.folder, process.env),
      error: unavailable ? '圖面目錄無法讀取，請檢查程式資料位置' : setupWarning || scanError,
      scannedAt: current?.scannedAt ?? null, skipped: current?.skipped ?? 0,
      unidentified: current?.unidentified ?? [], misplaced: current?.misplaced ?? [],
      sites: (current?.sites ?? []).map(({id, name}) => ({id, name}))
    };
  }
  function grants(user) {
    return store?.grants(user) ?? [];
  }
  function validateGrants(user, ids) {
    if (!config.enabled || !permission(user)) throw Error('請先核准使用者並開啟圖面查詢');
    const all = activeCatalog()?.sites ?? [];
    if (!Array.isArray(ids) || ids.length > all.length || new Set(ids).size !== ids.length ||
        ids.some(id => !all.some(site => site.id === id))) throw Error('圖面案場已變更，請重新整理');
    return all.filter(site => ids.includes(site.id));
  }
  function setGrants(user, ids) {
    const sites = validateGrants(user, ids);
    const removed = grants(user).some(grant => !ids.includes(grant.site));
    store.grant(user, sites);
    if (removed) clearRevokedRequests(user, ids);
  }
  function resetGrants(user) {
    store?.grant(user, []);
    clearRevokedRequests(user, []);
  }
  function clearRevokedRequests(user, ids) {
    const flow = flows.get(user);
    if (flow) {
      flow.pending = undefined;
      flow.grantRevision++;
    }
    for (const request of previewRequests) {
      if (request.user === user && !ids.includes(request.site)) request.finish({revoked: true});
    }
  }

  function issue(user, site, resource) {
    const link = temporary.issue();
    links.set(link.token, {...resource, user, site, expiresAt: link.expiresAt});
    previewBytes += resource.bytes?.length ?? 0;
    return link;
  }
  function imageMessage(user, site, original, preview) {
    const first = issue(user, site, original), second = issue(user, site, preview);
    return {type: 'image', originalContentUrl: first.url, previewImageUrl: second.url};
  }
  async function resolve(token) {
    const link = links.get(token);
    if (!link || now() >= link.expiresAt || !canOpen(link.user, link.site)) return null;
    if (link.file) {
      let opened;
      try {
        opened = await openDrawing(link.root, link.file);
        if (!links.has(token) || now() >= link.expiresAt || !canOpen(link.user, link.site)) {
          await opened.handle.close();
          return null;
        }
        return {...opened, contentType: 'application/pdf'};
      } catch {
        await opened?.handle.close().catch(() => {});
        return null;
      }
    }
    const bytes = link.bytes ?? store.image(link.index, link.preview);
    return bytes?.length ? {bytes, contentType: 'image/jpeg'} : null;
  }
  function pages(count, requested) {
    if (!Number.isSafeInteger(requested) || requested < 0 || requested > Math.max(0, Math.ceil(count / pageSize) - 1)) return 0;
    return requested;
  }
  function navigation(count, page, action, prefix = '') {
    const buttons = [];
    if (page > 0) buttons.push(['上一頁', action, prefix + (page - 1)]);
    if ((page + 1) * pageSize < count) buttons.push(['更多', action, prefix + (page + 1)]);
    return buttons;
  }
  function carousel(flow, title, items, shortcuts) {
    return {
      type: 'flex', altText: title,
      contents: {type: 'carousel', contents: items.map(item => ({
        type: 'bubble', size: 'micro', body: {type: 'box', layout: 'vertical', spacing: 'sm', contents: [
          {type: 'text', text: item.icon, size: 'lg'},
          {type: 'text', text: item.title, size: 'lg', weight: 'bold', wrap: true},
          ...(item.detail ? [{type: 'text', text: item.detail, size: 'xs', wrap: true, color: '#525E6C'}] : [])
        ]}, footer: {type: 'box', layout: 'vertical', contents: [
          {type: 'button', height: 'sm', action: postback(flow, item.button)}
        ]}
      }))},
      quickReply: {items: shortcuts.map(shortcut => ({type: 'action', action: postback(flow, shortcut)}))}
    };
  }
  function siteCards(flow, sites, page = 0) {
    page = pages(sites.length, page);
    flow.site = undefined;
    flow.category = undefined;
    flow.results = undefined;
    const items = sites.slice(page * pageSize, (page + 1) * pageSize).map(site => ({
      title: site.name, icon: '📁', button: ['選擇案場', 'site', site.id]
    }));
    return [carousel(flow, '選擇案場', items, [...navigation(sites.length, page, 'sites'), end])];
  }
  function typeCards(flow, site, page = 0) {
    page = pages(site.categories.length, page);
    flow.site = site.id;
    flow.category = undefined;
    flow.results = undefined;
    flow.pending = undefined;
    const items = site.categories.slice(page * pageSize, (page + 1) * pageSize).map(type => ({
      title: type.name, icon: '📐', detail: drawingCountLabel(type, '\n') + '\n最近更新 ' + type.updated,
      button: ['看索引表', 'type', type.id]
    }));
    return items.length ? [carousel(flow, site.name + '｜選擇圖類', items, [...navigation(site.categories.length, page, 'types'), change, end])] :
      [text(site.name + '目前沒有圖面，請管理者放入 PDF 後重新掃描。', flow, [change, end])];
  }
  function indexMessages(user, flow, site, type, page) {
    const size = 4;
    if (!Number.isSafeInteger(page) || page < 0 || page >= Math.ceil(type.pages / size)) page = 0;
    flow.category = type.id;
    flow.results = undefined;
    const images = [];
    try {
      for (let i = page * size; i < Math.min((page + 1) * size, type.pages); i++) {
        const index = type.id + ':' + i;
        images.push(imageMessage(user, site.id, {index}, {index, preview: true}));
      }
    } catch { /* The instructions still work while the public channel reconnects. */ }
    const buttons = [];
    if (page > 0) buttons.push(['上一頁', 'index', page - 1]);
    if ((page + 1) * size < type.pages) buttons.push(['更多', 'index', page + 1]);
    return [...images, text(site.name + '｜' + type.name + '\n' + (images.length ? '' : '索引圖片暫時無法提供。\n') +
      '直接打圖號或圖名，例如 S202。', flow, [...buttons, ['重選圖類', 'types'], change, end])];
  }
  function matches(flow, page) {
    const {items, key, showType} = flow.results;
    page = pages(items.length, page);
    const itemsOnPage = items.slice(page * pageSize, (page + 1) * pageSize), buttons = [], lines = [];
    for (const [i, {type, file}] of itemsOnPage.entries()) {
      const ordinal = page * pageSize + i + 1;
      lines.push(ordinal + '. ' + (showType ? '【' + type.name + '】' : '') + file.filename);
      buttons.push([String(ordinal), 'pick', key + '-' + (ordinal - 1)]);
    }
    return [text('找到 ' + items.length + ' 筆，請選編號。\n' + lines.join('\n'), flow,
      [...buttons, ...navigation(items.length, page, 'results', key + '-'), ['重選圖類', 'types'], change, end])];
  }
  function queuePreview(user, site, root, file, elapsed, authorized) {
    const remaining = () => previewLimit - elapsed();
    if (remaining() <= 0) return {};
    return new Promise(resolve => {
      let finished = false;
      const request = {user, site, finish(value = {}) {
        finished = true;
        clearTimeout(timer);
        previewRequests.delete(request);
        resolve(value);
      }};
      const timer = setTimeout(() => request.finish(), Math.ceil(remaining()));
      previewRequests.add(request);
      // A reply may time out while waiting, but the worker holds its slot until it exits.
      previewTail = previewTail.then(async () => {
        if (finished) return;
        if (!authorized()) return request.finish({revoked: true});
        const budget = remaining();
        if (budget <= 0) return request.finish();
        const {result: preview} = await worker('preview', {root, file, preferred: installedFont(),
          name: core.getUser(user).name, timestamp: fullTime(now())}, Math.ceil(budget));
        if (!finished) request.finish({preview: remaining() > 0 ? preview : undefined});
      }).catch(() => request.finish());
    });
  }
  async function result(user, flow, site, type, file, elapsed) {
    const root = config.root;
    const currentCatalog = catalog;
    const authorized = () => catalog === currentCatalog && sameRoot(root, config.root) && canOpen(user, site.id);
    const inaccessible = () => [text(permission(user) ? denied : approvedOnly)];
    if (!authorized()) return inaccessible();
    try {
      const opened = await openDrawing(root, file);
      await opened.handle.close();
    } catch {
      return [text(missing, flow, [['重選圖類', 'types'], change, end])];
    }
    if (!authorized()) return inaccessible();
    const channelUnavailable = () => [text('臨時連結通道尚未就緒，請稍後再試。', flow, [['重選圖類', 'types'], change, end])];
    try { temporary.base(); }
    catch { return channelUnavailable(); }
    const {preview, revoked} = await queuePreview(user, site.id, root, file, elapsed, authorized);
    if (revoked || !authorized()) return inaccessible();
    try {
      const opened = await openDrawing(root, file);
      await opened.handle.close();
    } catch {
      return [text(missing, flow, [['重選圖類', 'types'], change, end])];
    }
    if (!authorized()) return inaccessible();
    if (elapsed() >= replyLimit) return [];
    let pdf;
    try {
      pdf = issue(user, site.id, {root, file});
    } catch {
      return channelUnavailable();
    }
    let image;
    const pagesHint = preview?.pages > 1 ? '\n共 ' + preview.pages + ' 頁，請開 PDF。' : '';
    try {
      cleanup();
      if (preview && previewBytes + (store?.cacheBytes() ?? 0) + preview.original.length + preview.preview.length <= cacheLimit) {
        image = imageMessage(user, site.id, {bytes: preview.original}, {bytes: preview.preview});
      }
    } catch { /* The download link remains useful if the preview cannot be issued. */ }
    const source = path.dirname(file.relative).split(path.sep).join('／');
    const sourceLabel = source.length > 1200 ? source.slice(0, 450) + '…' + source.slice(-700) : source;
    const details = [
      site.name + '｜' + type.name, (file.number ? file.number + ' ' : '') + file.name,
      '檔名：' + file.filename, '圖包日期：' + file.date + (file.fromMtime ? '（檔案時間）' : '') + '｜資料夾內日期最新',
      '來源資料夾：' + sourceLabel, 'PDF：' + pdf.url, '到期：' + fullTime(pdf.expiresAt) + '，最長 24 小時',
      ...(image ? [] : ['預覽未能提供，請開 PDF。'])
    ].join('\n') + pagesHint;
    return [...(image ? [image] : []), text(details, flow, [['重選圖類', 'types'], change, end])];
  }

  function search(user, flow, site, types, query, elapsed) {
    const items = types.flatMap(type => searchDrawings(type, query).map(file => ({type, file})));
    flow.results = undefined;
    if (!items.length) return [text('沒找到，請換關鍵字或重選圖類。', flow, [['重選圖類', 'types'], change, end])];
    if (items.length === 1) return result(user, flow, site, items[0].type, items[0].file, elapsed);
    flow.results = {key: compactId(), items, catalog, showType: items.some(item => item.type !== items[0].type)};
    return matches(flow, 0);
  }

  async function handle(user, flow, action, arg, query, elapsed, received, grantRevision) {
    if (!config.enabled || !accepting()) return [text(failed)];
    if (!permission(user)) {
      if (flow) flow.pending = undefined;
      return [text(approvedOnly)];
    }
    const sites = allowedSites(user);
    if (!sites.length) {
      if (flow) flow.pending = undefined;
      return [text(noSites)];
    }
    if (!flow || (!flow.ending && flows.get(user) !== flow)) return [text(restart)];
    if (action === 'end') {
      return [text('查圖已在 ' + localTime(now()) + ' 結束。' + restart)];
    }
    if (action === 'start') return sites.length === 1 ? typeCards(flow, sites[0]) : siteCards(flow, sites);
    if (action === 'sites') {
      if (arg === undefined) flow.pending = undefined; // 換案場 does not have a page number.
      return siteCards(flow, sites, Number(arg));
    }
    if (action === 'site') {
      const selected = sites.find(site => site.id === arg);
      if (!selected) return [text(denied, flow, [change, end])];
      const pending = flow.pending;
      if (!pending || now() >= pending.expires) return typeCards(flow, selected);
      flow.pending = undefined;
      flow.site = selected.id;
      return search(user, flow, selected, selected.categories, pending.query, elapsed);
    }
    let site = sites.find(site => site.id === flow.site);
    if (action === 'query' && !flow.site) {
      if (sites.length > 1) {
        if (grantRevision === flow.grantRevision && query && now() < received + inactivity) {
          flow.pending = {query, expires: received + inactivity};
        }
        return siteCards(flow, sites);
      }
      site = sites[0];
      flow.site = site.id;
    }
    if (!site) return [text(flow.site ? denied : '請先選擇案場。', flow, [change, end])];
    if (action === 'types') return typeCards(flow, site, Number(arg));
    if (action === 'type') {
      const selected = site.categories.find(type => type.id === arg);
      return selected ? indexMessages(user, flow, site, selected, 0) : [text('圖類已更新，請重選圖類。', flow, [['重選圖類', 'types'], change, end])];
    }
    const type = site.categories.find(type => type.id === flow.category);
    const shortcuts = [['重選圖類', 'types'], change, end];
    if (action === 'query') {
      if (flow.category && !type) return [text('圖類已更新，請重選圖類。', flow, shortcuts)];
      return search(user, flow, site, type ? [type] : site.categories, query, elapsed);
    }
    if (action === 'index' && type) return indexMessages(user, flow, site, type, Number(arg));
    if (!['pick', 'results'].includes(action)) return [text(restart)];
    const anchor = /^(.*)-(\d+)$/.exec(arg || '');
    const matchesNow = flow.results;
    if (!anchor || anchor[1] !== matchesNow?.key || matchesNow.catalog !== catalog) {
      return [text('選項已更新，請再輸入圖號或圖名。', flow, shortcuts)];
    }
    const position = Number(anchor[2]);
    if (action === 'results') return matches(flow, position);
    const item = matchesNow.items[position];
    return item ? result(user, flow, site, item.type, item.file, elapsed) : [text('請選擇清單中的編號。', flow, shortcuts)];
  }

  function enqueue(event, user, flow, action, arg, query, received) {
    if (!event.replyToken || closing) return;
    const enqueued = performance.now();
    const elapsed = () => Math.max(now() - received, performance.now() - enqueued);
    const grantRevision = flow?.grantRevision;
    const task = (queue.get(user) ?? Promise.resolve()).then(async () => {
      if (elapsed() >= replyLimit || !accepting()) return;
      let messages;
      try {
        messages = action === 'expired' ? [text('查圖已在 ' + localTime(arg) + ' 結束，請再輸入「查圖面」。')] :
          await handle(user, flow, action, arg, query, elapsed, received, grantRevision);
      } catch {
        messages = [text(failed)];
      }
      if (!accepting() || elapsed() >= replyLimit) return;
      if (action !== 'expired' && !config.enabled) messages = [text(action === 'start' ? drawingDisabledReply : failed)];
      else if (action !== 'expired' && !permission(user)) messages = [text(approvedOnly)];
      else if (action !== 'expired' && !allowedSites(user).length) messages = [text(noSites)];
      else if (action !== 'end' && flow?.site && !canOpen(user, flow.site)) messages = [text(denied)];
      if (messages.length) await line.reply(event.replyToken, messages);
    }).catch(() => {}).finally(() => {
      if (queue.get(user) === task) queue.delete(user);
    });
    queue.set(user, task);
  }

  function ingest(events, receive) {
    if ((!config.enabled && !store) || closing) return receive(events);
    const receipts = [], expired = [];
    for (const event of events) {
      const user = event.source?.type === 'user' && event.source.userId;
      const id = event.webhookEventId;
      if (typeof user !== 'string' || !user || user.length > 200 || typeof id !== 'string' || !id || id.length > 200) {
        receipts.push(event);
        continue;
      }
      let claimed = false;
      try {
        if (store?.seen(id)) continue;
        const query = event.type === 'message' && event.message?.type === 'text' && typeof event.message.text === 'string' ? event.message.text.trim() : null;
        const data = event.type === 'postback' && typeof event.postback?.data === 'string' ? event.postback.data : '';
        const button = data.startsWith('dq:') ? data.split(':') : null;
        const start = config.enabled && (query === entryWord || data === drawingEntryData);
        if ((start || event.deliveryContext?.isRedelivery) && core.record(id)) continue;
        const current = flows.get(user);
        if (!start && !button && !(config.enabled && current && query !== null)) {
          receipts.push(event);
          continue;
        }
        const received = now();
        if (!start && query !== null && current && received >= current.expires) {
          receipts.push(event);
          current.pending = undefined;
          flows.delete(user);
          expired.push({event, user, current, received});
          continue;
        }
        if (button && current && received >= current.expires) {
          current.pending = undefined;
          store.mark(id, received + PUBLIC_TTL * 7);
          enqueue(event, user, undefined, 'stale', undefined, null, received);
          continue;
        }
        claimed = true;
        store.mark(id, received + PUBLIC_TTL * 7);
        let flow = current;
        if (start) {
          if (!core.getUser(user)) {
            core.setUser(user, {state: 'pending'});
            void core.refreshName(user);
          }
          if (current) current.pending = undefined;
          flow = allowedSites(user).length ? {id: compactId(), expires: received + inactivity, grantRevision: 0} : undefined;
          if (flow) flows.set(user, flow);
          else flows.delete(user);
        }
        const validButton = button?.[1] === flow?.id;
        if (flow && (start || !button || validButton)) flow.expires = received + inactivity;
        if (validButton && button?.[2] === 'end') {
          // Classify further text as receipts immediately, including inside the same batch.
          flow.pending = undefined;
          flow.ending = true;
          flows.delete(user);
          enqueue(event, user, flow, 'end', undefined, null, received);
        } else {
          enqueue(event, user, button && !validButton ? undefined : flow,
            start ? 'start' : button ? button[2] : 'query', button?.[3], query, received);
        }
      } catch {
        if (!claimed) receipts.push(event);
        else enqueue(event, user, undefined, 'error', undefined, null, now());
      }
    }
    try {
      const result = receipts.length ? receive(receipts) : {accepted: 0};
      for (const item of expired) enqueue(item.event, item.user, undefined, 'expired', item.current.expires, null, item.received);
      return result;
    } catch (error) {
      for (const item of expired) if (!flows.has(item.user)) flows.set(item.user, item.current);
      throw error;
    }
  }
  return {status, enabled: () => config.enabled, configure, addSite, startScan, grants, validateGrants, setGrants, resetGrants, ingest, resolve, cleanup,
    async waitForIdle() { await Promise.all([scanTask, ...queue.values()]); },
    async close() {
      closing = true;
      await Promise.all([scanTask, ...queue.values()]);
      await previewTail;
      clearLinks();
      store?.close();
    }};
}
