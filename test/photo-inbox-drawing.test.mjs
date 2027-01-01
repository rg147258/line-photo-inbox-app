import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, rename, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
import {drawingDate, openDrawing, parseDrawingName, prepareDrawingRoot, scanDrawingCatalog, searchDrawings} from '../photo-inbox/drawing-catalog.mjs';
import * as drawingQuery from '../photo-inbox/drawing-query.mjs';
import {drawingSettings} from '../photo-inbox/desktop/drawing-view.mjs';
import {installedChineseFonts, watermarkFont} from '../photo-inbox/watermark-font.mjs';
import {syntheticDrawing} from './fixtures/synthetic-drawing.mjs';

const {runDrawingWorker} = drawingQuery;
const secret = 'synthetic-drawing-webhook-secret', accountId = 'synthetic-official-account';
const alice = 'U' + 'a'.repeat(32), bob = 'U' + 'b'.repeat(32), editor = 'U' + 'c'.repeat(32), newcomer = 'U' + 'd'.repeat(32);
const first = '雲杉示範工地', second = '銀杏示範工地', category = '結構圖';
const when = Date.parse('2027-01-01T02:00:00Z');
const pdfA = syntheticDrawing('S202 CLOUD FIR', {pages: 2});
const pdfB = syntheticDrawing('S202 GINKGO');
const image = createCanvas(100, 72).toBuffer('image/png');
const quietRgb = bytes => createHash('sha256').update(bytes).digest('hex');
const pause = () => new Promise(resolve => setImmediate(resolve));
const content = messages => messages.map(message => message.text || message.altText || '').join('\n');
const quick = (messages, label) => messages.at(-1).quickReply.items.find(item => item.action.label === label).action.data;
const card = (messages, title) => messages[0].contents.contents.find(item => item.body.contents[1].text === title).footer.contents[0].action.data;
const cardDetail = (messages, title) => messages[0].contents.contents.find(item => item.body.contents[1].text === title).body.contents[2].text;
const pdfUrl = messages => /PDF：([^ \r\n]+)/.exec(content(messages))?.[1];
const direct = (userId = alice) => ({type: 'user', userId});

async function waitFor(condition, timeout = 5000) {
  const deadline = performance.now() + timeout;
  do {
    if (condition()) return;
    await delay(15);
  } while (performance.now() < deadline);
  assert.fail('等不到預期的轉圖或回覆');
}

async function fixture(t, {worker, download, make = createPhotoService} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'lpi-draw-'));
  const documents = path.join(root, 'documents'), appData = path.join(root, 'app'), destination = path.join(root, 'receipts');
  await mkdir(documents);
  const replies = new Map();
  let time = when, n = 0;
  const options = {appData, destination, accountId, channelSecret: secret, publicBaseUrl: 'https://synthetic.invalid',
    now: () => time, drawingWorker: worker, line: {download: download ?? (async () => new Response(image)),
      reply: async (token, messages) => {
        assert.ok(!replies.has(token), '每張回覆憑證只使用一次');
        replies.set(token, messages);
      }
    }};
  const service = make(options);
  t.after(() => service.close());
  const controller = createController({service, folder: appData});
  const {port} = await service.start({quickTunnel: false});
  const local = 'http://127.0.0.1:' + port;
  const event = (kind, body, source = direct()) => {
    const id = String(++n), payload = {type: kind === 'postback' ? kind : 'message', source, webhookEventId: 'synthetic-' + id,
      timestamp: time, replyToken: 'reply-' + id, deliveryContext: {isRedelivery: false}};
    return kind === 'postback' ? {...payload, postback: {data: body}} :
      {...payload, message: {type: kind, id, ...(kind === 'text' ? {text: body} : body)}};
  };
  const post = async (...events) => {
    const body = JSON.stringify({destination: accountId, events});
    const response = await fetch(local + '/webhook', {method: 'POST', body,
      headers: {'x-line-signature': createHmac('sha256', secret).update(body).digest('base64')}});
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  };
  async function send(kind, value, user = alice) {
    const incoming = event(kind, value, direct(user));
    await post(incoming);
    await service.drawings.waitForIdle();
    return replies.get(incoming.replyToken);
  }
  async function file(relative, bytes = pdfA) {
    const parent = path.join(documents, 'LINE圖說資料', ...relative.slice(0, -1));
    await mkdir(parent, {recursive: true});
    const target = path.join(parent, relative.at(-1));
    await writeFile(target, bytes);
    return target;
  }
  async function setup(two = false) {
    await controller.invoke('drawing.configure', {enabled: true, documents});
    await controller.invoke('drawing.add', {name: first});
    if (two) await controller.invoke('drawing.add', {name: second});
    service.core.setUser(alice, {name: '虛構測試甲', state: 'approved'});
    service.core.setUser(bob, {name: '虛構測試乙', state: 'approved'});
    service.core.setUser(editor, {name: '虛構測試管理者', state: 'approved'});
  }
  async function scan() {
    await controller.invoke('drawing.scan');
    await service.drawings.waitForIdle();
    const result = service.drawings.status();
    assert.equal(result.error, '');
    return result;
  }
  async function grant(user, ...names) {
    const sites = service.drawings.status().sites.filter(site => names.includes(site.name)).map(site => site.id);
    assert.equal(sites.length, names.length);
    await controller.invoke('drawing.grant', {id: user, sites});
  }
  const request = url => fetch(local + (url.startsWith('https:') ? new URL(url).pathname : url));
  async function index(user = alice) {
    const start = await send('text', '查圖面', user);
    return send('postback', card(start, category), user);
  }
  return {root, documents, appData, destination, replies, service, controller, time: ms => { time += ms; }, event, post,
    send, file, setup, scan, grant, request, index};
}

test('§8-01 圖號同義查詢，含多段圖號', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 地下四層.pdf']);
  await f.file([first, category, 'L1-1-PL 示範平面.pdf']);
  const active = await scanDrawingCatalog(await prepareDrawingRoot(f.service.drawings.status().folder), when);
  const drawings = active.sites[0].categories[0];
  for (const term of ['S202', 's-202', 'Ｓ２０２', 'S_2 0 2']) {
    assert.deepEqual(searchDrawings(drawings, term).map(row => row.number), ['S202']);
  }
  assert.equal(searchDrawings(drawings, 'L1 1 PL')[0].number, 'L1-1-PL');
});

test('§8-02 中文樓層、阿拉伯數字、AND 關鍵字及 B4 歧義', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 地下四層 平面.pdf']);
  await f.file([first, category, 'B4 地樑剖面.pdf']);
  const active = await scanDrawingCatalog(await prepareDrawingRoot(f.service.drawings.status().folder), when);
  const drawings = active.sites[0].categories[0];
  for (const term of ['地下四層', '地下肆層', '地下4層', '地下４層 平面']) {
    assert.deepEqual(searchDrawings(drawings, term).map(row => row.number), ['S202']);
  }
  assert.equal(searchDrawings(drawings, '地下４層 屋頂').length, 0);
  assert.deepEqual(searchDrawings(drawings, 'B4').map(row => row.number), ['B4', 'S202']);
});

const floorFiles = [
  'A301 三樓平面圖.pdf', 'A302 3F剖面圖.pdf', 'A303 地下參層平面圖.pdf', 'A304 B3F剖面圖.pdf',
  'A305 十三層夾層配置圖.pdf', 'A306 二十三層平面圖.pdf', 'A307 十一層平面圖.pdf',
  'A308 一樓配置圖.pdf', 'B3 地樑剖面圖.pdf', 'F301 GFRC外牆圖.pdf', 'A309 二至五層平面圖.pdf',
  'A310 R3F2接頭圖.pdf', 'B3F 屋頂詳圖.pdf', 'A311 地下5F平面圖.pdf'
];
const floorCases = [
  ...['3層', '3樓', '三樓', '參樓', '3F', '3f', '３Ｆ', '三層'].map(input =>
    [input, ['A301', 'A302', 'A303', 'A304', 'B3F']]),
  ['13層', ['A305']], ['B3', ['A303', 'A304', 'B3', 'B3F']], ['B3F', ['A303', 'A304', 'B3F']],
  ...['地下3樓', '地下三層', '地下參層'].map(input => [input, ['A303', 'A304', 'B3F']]),
  ['一層', ['A308']], ['F301', ['F301']], ['3樓 平面', ['A301', 'A303']], ['', []],
  ['GFRC', ['F301']], ['R3F2', ['A310']], ['B3 平面', ['A303']], ['B5', ['A311']],
  ['地下1樓', []], ['4層', []]
];

test('LPI-57 樓層寫法互通且完整比對，保留完全相符的圖號', async t => {
  const drawings = {rows: floorFiles.map(filename => ({files: [{filename, ...parseDrawingName(filename)}]}))};
  for (const [input, numbers] of floorCases) {
    await t.test(input || '空字串', () => {
      assert.deepEqual(searchDrawings(drawings, input).map(file => file.number), numbers);
    });
  }
});

test('LPI-57 LINE 文字入口回覆相符的圖面和查無結果', async t => {
  const f = await fixture(t);
  await f.setup();
  for (const index of [0, 1, 4]) await f.file([first, category, floorFiles[index]]);
  await f.scan();
  await f.grant(alice, first);
  await f.index();
  assert.equal(content(await f.send('text', '3樓')),
    '找到 2 筆，請選編號。\n1. A301 三樓平面圖.pdf\n2. A302 3F剖面圖.pdf');
  assert.match(content(await f.send('text', '13層')), /A305 十三層夾層配置圖/);
  assert.equal(content(await f.send('text', '99樓')), '沒找到，請換關鍵字或重選圖類。');
});

test('LPI-57 檔名開頭就是樓層時仍查得到，也不混入相近樓層', () => {
  const files = ['B3F 平面圖.pdf', 'A1-3F 平面圖.pdf', 'A7 3FL 詳圖.pdf', 'A8 13F平面圖.pdf', 'B301 詳圖.pdf'];
  const category = {rows: files.map(filename => ({files: [{...parseDrawingName(filename), filename}]}))};
  const found = query => searchDrawings(category, query).map(file => file.filename);
  for (const query of ['B3', 'B3F', '地下三層']) assert.deepEqual(found(query), ['B3F 平面圖.pdf'], query);
  for (const query of ['3F', '3樓', '三層']) {
    assert.deepEqual(found(query), ['B3F 平面圖.pdf', 'A1-3F 平面圖.pdf', 'A7 3FL 詳圖.pdf'], query);
  }
  assert.deepEqual(found('13樓'), ['A8 13F平面圖.pdf']);
});

test('LPI-57 OneDrive 根目錄比對大小寫及路徑邊界，也比對資料夾名稱', () => {
  const {isOneDrivePath} = drawingQuery;
  const roots = {
    OneDrive: 'Q:\\Sync',
    OneDriveConsumer: 'Q:\\Personal',
    OneDriveCommercial: 'Q:\\Work Cloud'
  };
  assert.equal(isOneDrivePath('q:/SYNC/Documents', roots), true);
  assert.equal(isOneDrivePath('Q:\\Personal', roots), true);
  assert.equal(isOneDrivePath('Q:\\Work Cloud\\Docs', roots), true);
  assert.equal(isOneDrivePath('Q:\\SyncX\\Docs', roots), false);
  assert.equal(isOneDrivePath('Q:\\Local\\OneDrive\\Docs', roots), true);
  assert.equal(isOneDrivePath('Q:\\OneDrive - Nimbus\\Docs', {OneDrive: 'Q:\\Sync'}), true);
  assert.equal(isOneDrivePath('Q:\\Local\\onedrive\\Docs', {}), true);
  assert.equal(isOneDrivePath('Q:\\OneDrive - Nimbus\\Docs', {}), true);
  assert.equal(isOneDrivePath('Q:\\OneDriveX\\Docs', {}), false);
});

test('LPI-57 首次開啟遇到 OneDrive 時卡片提示且不建資料夾，改選本機後可開啟', async t => {
  const f = await fixture(t);
  const cloud = path.join(f.root, 'Nimbus Cloud');
  const documents = path.join(cloud, 'Documents');
  await mkdir(documents, {recursive: true});
  const options = {documents, oneDriveEnv: {OneDriveCommercial: cloud}};
  const render = state => drawingSettings(state, String, String, label => `<button>${label}</button>`);
  const toggle = enabled => f.controller.invoke('drawing.configure', {...options, enabled});
  const blocked = await toggle(true);
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.folder, '');
  assert.deepEqual(await readdir(documents), []);
  assert.match(render(blocked), /role="alert">[^<]*請先按「選擇圖說資料夾」改選本機位置/);
  const chosen = await f.controller.invoke('drawing.configure', {folder: f.documents, ...options});
  assert.equal(chosen.enabled, false);
  assert.equal(chosen.error, '');
  const enabled = await toggle(true);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.folder, await realpath(f.documents));
  assert.deepEqual(await readdir(documents), []);
});

test('LPI-57 允許使用者自行選 OneDrive，開關後卡片持續顯示提示', async t => {
  const f = await fixture(t);
  const cloud = path.join(f.root, 'Nimbus Cloud');
  await mkdir(cloud);
  const oneDriveEnv = {OneDriveConsumer: cloud};
  const chosen = await f.controller.invoke('drawing.configure', {folder: cloud, oneDriveEnv});
  const warning = /這個位置會同步到 OneDrive，圖說會上傳雲端。/;
  const render = state => drawingSettings(state, String, String, label => label);
  assert.equal(chosen.enabled, false);
  assert.match(render(chosen), warning);
  const enabled = await f.controller.invoke('drawing.configure', {enabled: true});
  assert.equal(enabled.enabled, true);
  assert.match(render(enabled), warning);
  const disabled = await f.controller.invoke('drawing.configure', {enabled: false});
  assert.match(render(disabled), warning);
  assert.match(render(await f.controller.invoke('drawing.status')), warning);
});

test('§8-03 同日同號保留全部，回覆完整檔名且每頁 6 個', async t => {
  const f = await fixture(t);
  await f.setup();
  for (let i = 0; i < 8; i++) await f.file([first, category, '2026-12-24', 'S202 示範平面_' + (i ? '未簽證版' + i : '簽證版') + '.pdf']);
  await f.scan();
  await f.grant(alice, first);
  await f.index();
  const found = await f.send('text', 's-202');
  assert.match(content(found), /找到 8 筆/);
  assert.equal(content(found).split('\n').length, 7);
  assert.match(content(found), /S202 示範平面_未簽證版1\.pdf/);
  const next = await f.send('postback', quick(found, '更多'));
  assert.equal(content(next).split('\n').length, 3);
  assert.match(content(next), /S202 示範平面_簽證版\.pdf/);
  assert.deepEqual(content(await f.send('postback', quick(next, '上一頁'))), content(found));
  const selected = await f.send('postback', quick(next, '7'));
  assert.ok(pdfUrl(selected));
  assert.equal(selected.at(-1).quickReply.items.some(item => item.action.label.includes('舊版')), false);
});

test('§8-04 零星更新按圖號取各自最新，日期格式及就近判斷', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, '1151222', 'S202 舊平面.pdf']);
  await f.file([first, category, '1151222', 'S203 未變更圖.pdf']);
  await f.file([first, category, '1151222', '註記20261223核對', '2026-12-24', 'S202 新平面.pdf']);
  const active = await scanDrawingCatalog(await prepareDrawingRoot(f.service.drawings.status().folder), when);
  const drawings = active.sites[0].categories[0];
  assert.deepEqual(searchDrawings(drawings, 'S202').map(row => [row.name, row.date]), [['新平面', '2026-12-24']]);
  assert.equal(searchDrawings(drawings, 'S203')[0].date, '2026-12-22');
  assert.equal(drawingDate('20260230'), null);
  assert.equal(drawingDate('註記20261223核對'), '2026-12-23');
});

test('§8-05 建築與建照同號分別取新舊，搜尋只留在選定圖類', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, '建築圖', '20261228', 'S202 建築平面.pdf']);
  await f.file([first, '建照圖', '1151225', 'S202 建照平面.pdf']);
  const active = await scanDrawingCatalog(await prepareDrawingRoot(f.service.drawings.status().folder), when);
  assert.deepEqual(active.sites[0].categories.map(type => searchDrawings(type, 'S202')[0].name).sort(),
    ['建照平面', '建築平面'].sort());
});

test('第 2 輪 1：未選圖類時搜尋全案場，跨圖類清單可翻頁及選圖', async t => {
  const f = await fixture(t);
  await f.setup(true);
  for (let i = 1; i <= 6; i++) await f.file([first, category, '20261224', 'S202 結構平面' + i + '.pdf']);
  await f.file([first, '建照圖', '20261230', 'S202 建照平面.pdf'], pdfB);
  await f.file([second, category, 'S202 乙案限定.pdf']);
  await f.scan();
  await f.grant(alice, first, second);
  const sites = await f.send('text', '查圖面');
  const types = await f.send('postback', card(sites, first));
  const found = await f.send('text', 'S202');
  assert.match(content(found), /找到 7 筆/);
  assert.match(content(found), /【建照圖】S202 建照平面\.pdf/);
  assert.match(content(found), /【結構圖】S202 結構平面/);
  assert.doesNotMatch(content(found), /乙案限定/);
  const next = await f.send('postback', quick(found, '更多'));
  assert.match(content(next), /【結構圖】/);
  assert.equal(content(await f.send('postback', quick(next, '上一頁'))), content(found));
  const picked = await f.send('postback', quick(found, '1'));
  assert.match(content(picked), /雲杉示範工地｜建照圖/);
  assert.deepEqual(Buffer.from(await (await f.request(pdfUrl(picked))).arrayBuffer()), pdfB);
  await f.send('postback', card(types, category));
  const withinType = await f.send('text', 'S202');
  assert.match(content(withinType), /找到 6 筆/);
  assert.doesNotMatch(content(withinType), /建照|【結構圖】/);
});

test('第 2 輪 1：待查文字跨案場卡翻頁後接續查詢，僅使用一次', async t => {
  const f = await fixture(t);
  await f.setup();
  const lastSite = 'Z 銀杏示範工地';
  const others = Array.from({length: 6}, (_, i) => 'A 示範案場 ' + i);
  await f.controller.invoke('drawing.add', {name: lastSite});
  for (const site of others) await f.controller.invoke('drawing.add', {name: site});
  await f.file([lastSite, '建照圖', 'S202 銀杏限定.pdf'], pdfB);
  await f.scan();
  await f.grant(alice, lastSite, ...others);
  await f.send('text', '查圖面');
  const cards = await f.send('text', 'S202');
  assert.equal(content(cards), '選擇案場');
  assert.equal(cards[0].contents.contents.length, 6);
  const next = await f.send('postback', quick(cards, '更多'));
  const found = await f.send('postback', card(next, lastSite));
  assert.match(content(found), /銀杏示範工地｜建照圖/);
  assert.deepEqual(Buffer.from(await (await f.request(pdfUrl(found))).arrayBuffer()), pdfB);
  const selected = await f.send('postback', card(next, lastSite));
  assert.equal(content(selected), lastSite + '｜選擇圖類');
  await f.send('postback', quick(selected, '換案場'));
  const pending = await f.send('text', 'S202');
  f.time(9 * 60000);
  const refreshed = await f.send('postback', quick(pending, '更多'));
  f.time(60000);
  assert.equal(content(await f.send('postback', card(refreshed, lastSite))), lastSite + '｜選擇圖類');
});

test('第 2 輪 1 反例：撤權並重授權後，舊的待查文字仍已清除', async t => {
  const f = await fixture(t);
  await f.setup(true);
  await f.file([second, category, 'S202 銀杏限定.pdf']);
  await f.scan();
  await f.grant(alice, first, second);
  await f.send('text', '查圖面');
  const cards = await f.send('text', 'S202');
  await f.grant(alice, first);
  const denied = await f.send('postback', card(cards, second));
  assert.match(content(denied), /無法查詢這個案場/);
  assert.ok(!pdfUrl(denied) && !JSON.stringify(denied).includes('銀杏限定'));
  await f.grant(alice, first, second);
  const restored = await f.send('postback', card(cards, second));
  assert.equal(content(restored), second + '｜選擇圖類');
  assert.ok(!pdfUrl(restored));
});

test('第 2 輪 1：換案場、結束、重新開始與待查文字到期都會清除', async t => {
  const f = await fixture(t);
  await f.setup(true);
  await f.file([first, category, 'S202 雲杉限定.pdf']);
  await f.scan();
  await f.grant(alice, first, second);
  async function remember() {
    const sites = await f.send('text', '查圖面');
    const types = await f.send('postback', card(sites, first));
    const change = quick(types, '換案場');
    await f.send('postback', change);
    return {change, cards: await f.send('text', 'S202')};
  }
  const remembered = await remember();
  const changed = await f.send('postback', remembered.change);
  assert.equal(content(await f.send('postback', card(changed, first))), first + '｜選擇圖類');
  const restarted = await remember();
  const newCards = await f.send('text', '查圖面');
  assert.match(content(await f.send('postback', card(restarted.cards, first))), /重新開始/);
  assert.equal(content(await f.send('postback', card(newCards, first))), first + '｜選擇圖類');
  const ended = await remember();
  await f.send('postback', quick(ended.cards, '結束查圖'));
  assert.match(content(await f.send('postback', card(ended.cards, first))), /重新開始/);
  const expired = await remember();
  f.time(10 * 60000);
  assert.match(content(await f.send('postback', card(expired.cards, first))), /重新開始/);
  const after = await f.send('text', '逾時後正常收件');
  assert.match(content(after), /查圖已在/);
  await f.service.core.drain();
  assert.equal(f.service.core.records().filter(row => row.kind === 'text' && row.status === 'saved').length, 1);
});

test('§8-09 50 張收件未完成時 webhook 仍能查圖，失敗轉圖仍回 PDF', async t => {
  let release, started;
  const firstDownload = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {download: async () => { started(); await gate; return new Response(image); },
    worker: (job, args, timeout) => job === 'preview' ? Promise.reject(Error('synthetic render failure')) : runDrawingWorker(job, args, timeout)});
  await f.setup();
  await f.file([first, category, 'S202 示範平面.pdf']);
  await f.scan();
  await f.grant(alice, first);
  const photos = Array.from({length: 50}, () => f.event('image', {}, direct(alice)));
  try {
    await f.post(...photos);
    void f.service.core.drain();
    await firstDownload;
    await f.index();
    const found = await f.send('text', 'S202');
    assert.ok(pdfUrl(found));
    assert.match(content(found), /預覽未能提供/);
    assert.equal(f.service.core.records().filter(row => row.status === 'saved').length, 0);
  } finally { release(); }
  await f.service.core.drain();
  assert.equal(f.service.core.records().filter(row => row.kind === 'image' && row.status === 'saved').length, 50);
  assert.equal(f.service.exportErrors().some(value => JSON.stringify(value).includes('S202')), false);
});

test('§8-10 未核准與查圖途中停用，含轉圖中途停用與舊索引連結', async t => {
  let announce, release;
  const began = new Promise(resolve => { announce = resolve; });
  const renderGate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {worker: async (job, args, timeout) => {
    if (job === 'preview') { announce(); await renderGate; }
    return runDrawingWorker(job, args, timeout);
  }});
  await f.setup();
  await f.file([first, category, 'S202 甲區專用平面.pdf']);
  await f.scan();
  assert.equal(content(await f.send('text', '查圖面', newcomer)), '尚未開通，請找管理者');
  assert.equal(f.service.core.getUser(newcomer).state, 'pending');
  await f.grant(alice, first);
  const index = await f.index();
  const query = f.event('text', 'S202');
  try {
    await f.post(query);
    await began;
    await f.controller.invoke('user.save', {id: alice, name: '虛構測試甲', nameMode: 'custom', state: 'disabled'});
  } finally { release(); }
  await f.service.drawings.waitForIdle();
  assert.equal(content(f.replies.get(query.replyToken)), '尚未開通，請找管理者');
  assert.equal((await f.request(index[0].originalContentUrl)).status, 404);
  assert.equal(content(await f.send('text', '查圖面')), '尚未開通，請找管理者');
  assert.equal(f.service.core.records().some(row => row.id === query.webhookEventId), false);
});

test('第 2 輪 2：兩人的預覽逐張轉圖，第二人等到自己的預覽和 PDF', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const renders = [];
  let active = 0, peak = 0;
  const f = await fixture(t, {worker: async (job, args, timeout) => {
    if (job !== 'preview') return runDrawingWorker(job, args, timeout);
    renders.push(args.name);
    peak = Math.max(peak, ++active);
    try {
      if (renders.length === 1) await gate;
      return await runDrawingWorker(job, args, timeout);
    } finally { active--; }
  }});
  await f.setup();
  await f.file([first, category, 'S202 自製平面.pdf']);
  await f.scan();
  for (const user of [alice, bob]) {
    await f.grant(user, first);
    await f.index(user);
  }
  const firstQuery = f.event('text', 'S202');
  const secondQuery = f.event('text', 'S202', direct(bob));
  try {
    await f.post(firstQuery);
    await waitFor(() => renders.length === 1);
    await f.post(secondQuery);
    await delay(100);
    assert.deepEqual(renders, ['虛構測試甲']);
    assert.equal(f.replies.has(secondQuery.replyToken), false);
  } finally { release(); }
  await f.service.drawings.waitForIdle();
  assert.equal(peak, 1);
  assert.deepEqual(renders, ['虛構測試甲', '虛構測試乙']);
  for (const query of [firstQuery, secondQuery]) {
    const messages = f.replies.get(query.replyToken);
    assert.equal(messages[0].type, 'image');
    assert.equal((await f.request(messages[0].previewImageUrl)).status, 200);
    assert.equal((await f.request(pdfUrl(messages))).status, 200);
  }
});

test('第 2 輪 2 反例：排隊中停用或撤權，無轉圖、預覽、連結', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const renders = [];
  const f = await fixture(t, {worker: async (job, args, timeout) => {
    if (job !== 'preview') return runDrawingWorker(job, args, timeout);
    renders.push(args.name);
    await gate;
    return {result: null};
  }});
  await f.setup();
  await f.file([first, category, 'S202 自製平面.pdf']);
  await f.scan();
  for (const user of [alice, bob, editor]) {
    await f.grant(user, first);
    await f.send('text', '查圖面', user);
  }
  const stopped = f.event('text', 'S202', direct(bob)), revoked = f.event('text', 'S202', direct(editor));
  try {
    await f.post(f.event('text', 'S202'));
    await waitFor(() => renders.length === 1);
    await f.post(stopped, revoked);
    await delay(100);
    assert.ok(!f.replies.has(stopped.replyToken) && !f.replies.has(revoked.replyToken));
    await f.controller.invoke('user.save', {id: bob, name: '虛構測試乙', nameMode: 'custom', state: 'disabled'});
    await f.grant(editor);
    await waitFor(() => f.replies.has(stopped.replyToken) && f.replies.has(revoked.replyToken));
    assert.equal(content(f.replies.get(stopped.replyToken)), '尚未開通，請找管理者');
    assert.equal(content(f.replies.get(revoked.replyToken)), '請管理者設定案場');
    await f.grant(editor, first);
  } finally { release(); }
  await f.service.drawings.waitForIdle();
  assert.deepEqual(renders, ['虛構測試甲']);
  for (const query of [stopped, revoked]) {
    const messages = f.replies.get(query.replyToken);
    assert.ok(!pdfUrl(messages) && messages.every(message => message.type === 'text'));
  }
});

test('第 2 輪 2：等待與轉圖共用 15 秒預算，過期的 LINE 回覆憑證不使用', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const budgets = [];
  const preview = {original: image, preview: image, pages: 1};
  const f = await fixture(t, {worker: async (job, args, timeout) => {
    if (job !== 'preview') return runDrawingWorker(job, args, timeout);
    budgets.push(timeout);
    if (budgets.length === 1) await gate;
    if (budgets.length === 2) f.time(7500);
    if (budgets.length === 3) f.time(60000);
    return {result: preview};
  }});
  await f.setup();
  await f.file([first, category, 'S202 自製平面.pdf']);
  await f.scan();
  for (const user of [alice, bob]) {
    await f.grant(user, first);
    await f.send('text', '查圖面', user);
  }
  const under = f.event('text', 'S202'), over = f.event('text', 'S202', direct(bob));
  try {
    await f.post(under);
    await waitFor(() => budgets.length === 1);
    await f.post(over);
    f.time(8000);
  } finally { release(); }
  await f.service.drawings.waitForIdle();
  assert.equal(f.replies.get(under.replyToken)[0].type, 'image');
  assert.ok(budgets[1] > 0 && budgets[1] <= 7000);
  const fallback = f.replies.get(over.replyToken);
  assert.equal(fallback.length, 1);
  assert.match(content(fallback), /預覽未能提供/);
  assert.equal((await f.request(pdfUrl(fallback))).status, 200);
  const old = f.event('text', 'S202');
  await f.post(old);
  await f.service.drawings.waitForIdle();
  assert.equal(budgets.length, 3);
  assert.equal(f.replies.has(old.replyToken), false);
});

test('第 2 輪 2：排隊等滿 15 秒先回 PDF，前一張結束後不補轉逾時項目', {timeout: 60000}, async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const renders = [];
  const f = await fixture(t, {worker: async (job, args, timeout) => {
    if (job !== 'preview') return runDrawingWorker(job, args, timeout);
    renders.push(args.name);
    await gate;
    return {result: null};
  }});
  await f.setup();
  await f.file([first, category, 'S202 自製平面.pdf']);
  await f.scan();
  for (const user of [alice, bob]) {
    await f.grant(user, first);
    await f.send('text', '查圖面', user);
  }
  const waiting = f.event('text', 'S202', direct(bob));
  try {
    await f.post(f.event('text', 'S202'));
    await waitFor(() => renders.length === 1);
    const start = performance.now();
    await f.post(waiting);
    await waitFor(() => f.replies.has(waiting.replyToken), 18000);
    assert.ok(performance.now() - start >= 14900);
    const messages = f.replies.get(waiting.replyToken);
    assert.equal(messages.length, 1);
    assert.equal((await f.request(pdfUrl(messages))).status, 200);
  } finally { release(); }
  await f.service.drawings.waitForIdle();
  assert.deepEqual(renders, ['虛構測試甲']);
});

test('§8-11 原檔逐位元一致，過期、改碼、路徑變更與捷徑皆拒絕', async t => {
  const f = await fixture(t);
  await f.setup();
  const file = await f.file([first, category, 'S202 示範平面.pdf']);
  const escape = await f.file([first, category, 'S203 外部位置.pdf']);
  const outside = path.join(f.root, 'outside.pdf');
  await writeFile(outside, pdfB);
  const opened = await prepareDrawingRoot(f.service.drawings.status().folder);
  await f.scan();
  await f.grant(alice, first);
  await f.index();
  const found = await f.send('text', 'S202'), pdf = pdfUrl(found);
  const original = await f.request(pdf);
  assert.equal(original.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), pdfA);
  assert.equal((await f.request(pdf.slice(0, -1) + (pdf.endsWith('A') ? 'B' : 'A'))).status, 404);
  assert.equal((await f.request('/drawings/')).status, 404);
  await assert.rejects(openDrawing(opened, {relative: path.relative(opened.folder, outside)}));
  const secondResult = await f.send('text', 'S203');
  await rename(escape, escape + '.saved');
  await rename(file, file + '.saved');
  if (process.platform === 'win32') await symlink(f.root, path.join(opened.folder, '外部捷徑'), 'junction');
  else await symlink(outside, escape);
  assert.equal((await f.request(pdfUrl(secondResult))).status, 404);
  assert.match(content(await f.send('text', 'S202')), /檔案已不在，請管理者重新掃描/);
  await rename(file + '.saved', file);
  assert.equal((await f.request(pdf)).status, 200);
  f.time(24 * 3600000);
  assert.equal((await f.request(pdf)).status, 404);
  const rescanned = await f.scan();
  assert.ok(rescanned.skipped > 0);
  assert.ok(!rescanned.sites.some(site => site.name === '外部捷徑'));
});

test('§8-12 掃描逐檔雜湊一致，掃描失敗保留上次索引', async t => {
  const f = await fixture(t);
  await f.setup();
  const folder = f.service.drawings.status().folder;
  const a = await f.file([first, category, 'S202 自製結構.pdf']), b = await f.file([first, category, '說明.txt'], Buffer.from('synthetic'));
  async function tree() {
    const names = (await readdir(folder, {recursive: true})).sort();
    return [names, quietRgb(await readFile(a)), quietRgb(await readFile(b))];
  }
  const before = await tree(), state = await f.scan();
  assert.deepEqual(await tree(), before);
  await rename(folder, folder + '-moved');
  await f.controller.invoke('drawing.scan');
  await f.service.drawings.waitForIdle();
  assert.match(f.service.drawings.status().error, /已保留上次目錄/);
  assert.deepEqual(f.service.drawings.status().sites, state.sites);
  await rename(folder + '-moved', folder);
  assert.deepEqual(await tree(), before);
});

test('§8-13 預設關不建目錄，保留原收件設定和三格選單', async t => {
  const f = await fixture(t);
  f.service.core.setUser(alice, {name: '虛構測試甲', state: 'approved'});
  const snapshot = f.service.core.settings.getGlobal();
  assert.equal(f.service.drawings.status().enabled, false);
  assert.equal(f.service.richMenu.areas.length, 3);
  await assert.rejects(stat(path.join(f.appData, 'drawings')), {code: 'ENOENT'});
  const incoming = f.event('text', '查圖面');
  await f.post(incoming);
  await f.service.core.drain();
  assert.equal(f.service.core.records()[0].status, 'saved');
  assert.equal(f.replies.has(incoming.replyToken), false);
  assert.deepEqual(f.service.core.settings.getGlobal(), snapshot);
});

test('LPI-58 圖文選單和打字的查圖入口逐字相同，重送事件只回一次', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 示範平面.pdf']);
  await f.scan();
  await f.grant(alice, first);
  const typed = await f.send('text', '查圖面');
  const clicked = f.event('postback', 'drawing:start');
  const duplicate = {...clicked, replyToken: 'duplicate-drawing', deliveryContext: {isRedelivery: true}};
  await f.post(clicked, duplicate);
  await f.service.drawings.waitForIdle();
  // Each entry creates a new session. Only its opaque action token may differ.
  const visible = messages => JSON.stringify(messages).replace(/dq:[^:"]+:/g, 'dq:session:');
  assert.ok(typed[0].contents);
  assert.equal(visible(f.replies.get(clicked.replyToken)), visible(typed));
  await f.post(duplicate);
  await f.service.drawings.waitForIdle();
  assert.equal(f.replies.has(duplicate.replyToken), false);
});

test('LPI-58 功能關閉時舊按鈕只回關閉提示，跨開關重送也只回一次', async t => {
  const f = await fixture(t);
  const clicked = f.event('postback', 'drawing:start');
  await f.post(clicked, {...clicked, replyToken: 'duplicate-disabled'});
  await f.service.core.drain();
  await f.service.drawings.waitForIdle();
  assert.equal(content(f.replies.get(clicked.replyToken)), '圖面查詢目前沒有開啟。');
  assert.equal(f.replies.has('duplicate-disabled'), false);
  await f.setup();
  await f.post({...clicked, replyToken: 'duplicate-after-enable', deliveryContext: {isRedelivery: true}});
  await f.service.drawings.waitForIdle();
  assert.equal(f.replies.has('duplicate-after-enable'), false);
});

test('LPI-58 未核准及停用使用者的查圖按鈕沿用未開通提示', async t => {
  const f = await fixture(t);
  await f.setup();
  f.service.core.setUser(bob, {state: 'disabled'});
  for (const user of [newcomer, bob]) {
    assert.equal(content(await f.send('postback', 'drawing:start', user)), '尚未開通，請找管理者');
  }
});

test('LPI-58 已核准但未指定案場時，按鈕只請使用者找管理者設定案場', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 示範平面.pdf']);
  await f.scan();
  assert.equal(content(await f.send('postback', 'drawing:start')), '請管理者設定案場');
});

test('LPI-58 拍照時查圖、查圖時拍照，都能收件並加浮水印', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 示範平面.pdf']);
  await f.scan();
  await f.grant(alice, first);
  async function savedImage(){
    const photo = f.event('image', {});
    await f.post(photo);
    await f.service.core.drain();
    const record = f.service.core.record(photo.webhookEventId);
    assert.equal(record.status, 'saved');
    assert.ok((await stat(record.original_path)).size > 0);
    assert.ok((await stat(record.watermark_path)).size > 0);
  }
  await f.send('postback', 'photo:start');
  assert.ok((await f.send('postback', 'drawing:start'))[0].contents);
  await savedImage();
  await f.send('postback', 'photo:start');
  await savedImage();
});

test('LPI-58 開啟查圖時使用說明多一句，關閉時保留原文', async t => {
  const f = await fixture(t);
  const original = '按拍傳照片啟動模式，再按開啟相機。收到時間不代表拍攝時間；模式中轉傳與相簿照片也會加印。圖片連結 24 小時失效。連線不保證 24 小時不中斷。';
  f.service.core.setUser(alice, {state: 'approved'});
  async function help(){
    const event = f.event('postback', 'help');
    await f.post(event);
    await f.service.core.drain();
    return content(f.replies.get(event.replyToken));
  }
  assert.equal(await help(), original);
  await f.setup();
  assert.equal(await help(), original + '\n在 LINE 一對一按「查圖面」或輸入「查圖面」，即可查詢已開放的圖面。');
  await f.controller.invoke('drawing.configure', {enabled: false});
  assert.equal(await help(), original);
});

test('§8-15 1,000 個檔名及未辨識數量精確，含索引預先生成', async t => {
  const f = await fixture(t);
  await f.setup();
  const unrecognized = [];
  for (let i = 0; i < 1000; i++) {
    const label = i % 50 ? 'S' + (1000 + i) + ' 示範平面.pdf' : '補充圖面 ' + i + '.pdf';
    await f.file([first, category, '2026-12-24', label]);
    if (i % 50 === 0) unrecognized.push(path.join(first, category, '2026-12-24', label));
  }
  const root = await prepareDrawingRoot(f.service.drawings.status().folder), begin = performance.now();
  const index = await scanDrawingCatalog(root, when);
  const scanMs = performance.now() - begin, renderBegin = performance.now();
  const {result, memory} = await runDrawingWorker('scan', {root, now: when, preferred: 'Noto Sans TC'}, 120000);
  assert.equal(index.sites[0].categories[0].numberCount, 980);
  assert.deepEqual(index.unidentified.toSorted(), unrecognized.toSorted());
  assert.equal(result.images.length, 17);
  t.diagnostic(JSON.stringify({scanMs: Math.round(scanMs), scanAndIndexMs: Math.round(performance.now() - renderBegin), rssMiB: Math.round(memory.rss / 1024 ** 2)}));
});

test('§8-16 從 webhook 開始，略過單案場、回正確索引與雙尺寸 JPEG', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, '2026-12-24', 'S202 地下四層.pdf']);
  await f.file([first, category, '2026-12-30', 'S305 屋頂版配筋平面.pdf']);
  await f.file([first, category, '2026-11-01', '東側樓梯剖面補充圖.pdf']);
  await f.scan();
  await f.grant(alice, first);
  const index = await f.index();
  assert.equal(index.length, 2);
  assert.match(content(index), /雲杉示範工地｜結構圖\n直接打圖號或圖名，例如 S202/);
  const indexLarge = Buffer.from(await (await f.request(index[0].originalContentUrl)).arrayBuffer());
  const indexSmall = Buffer.from(await (await f.request(index[0].previewImageUrl)).arrayBuffer());
  assert.equal((await loadImage(indexLarge)).width, 1440);
  assert.ok(indexLarge.length <= 10 * 1024 ** 2 && indexSmall.length <= 1024 ** 2);
  const found = await f.send('text', '地下肆層');
  assert.equal(found[0].type, 'image');
  assert.match(content(found), /共 2 頁，請開 PDF/);
  const renderLarge = Buffer.from(await (await f.request(found[0].originalContentUrl)).arrayBuffer());
  const renderSmall = Buffer.from(await (await f.request(found[0].previewImageUrl)).arrayBuffer());
  const rendered = await loadImage(renderLarge);
  assert.deepEqual([rendered.width, rendered.height], [4096, 3165]);
  assert.ok(renderLarge.length <= 10 * 1024 ** 2 && renderSmall.length <= 1024 ** 2);
  if (process.env.DRAWING_EVIDENCE_DIR) {
    await writeFile(path.join(process.env.DRAWING_EVIDENCE_DIR, 'drawing-index.jpg'), indexLarge);
    await writeFile(path.join(process.env.DRAWING_EVIDENCE_DIR, 'drawing-preview.jpg'), renderLarge);
  }
});

async function pictureContext(bytes) {
  const picture = await loadImage(bytes);
  const ctx = createCanvas(picture.width, picture.height).getContext('2d');
  ctx.drawImage(picture, 0, 0);
  return ctx;
}

function referenceInk(ctx, {x, y, width, height, baseline}, font, label, color) {
  const white = color === '#ffffff';
  const expected = createCanvas(width, height).getContext('2d');
  expected.fillStyle = white ? '#15558c' : '#e5eef8';
  expected.fillRect(0, 0, width, height);
  expected.fillStyle = color;
  expected.font = font;
  expected.textBaseline = 'middle';
  expected.fillText(label, 0, baseline);
  const actual = ctx.getImageData(x, y, width, height).data;
  const reference = expected.getImageData(0, 0, width, height).data;
  let common = 0, union = 0;
  for (let pixel = 0; pixel < actual.length; pixel += 4) {
    const painted = white ? actual[pixel] > 145 : actual[pixel] < 130;
    const wanted = white ? reference[pixel] > 145 : reference[pixel] < 130;
    if (painted || wanted) union++;
    if (painted && wanted) common++;
  }
  return common / union;
}

test('第 2 輪 3：全未辨識及混合圖類的圖卡與索引副標使用正確數量', async t => {
  const font = 'Microsoft JhengHei';
  const f = await fixture(t, {worker: (job, args, timeout) => runDrawingWorker(job, {...args, preferred: font}, timeout)});
  await f.setup();
  for (const name of ['補充樓梯示意.pdf', '補充屋頂示意.pdf']) await f.file([first, category, '20261230', name]);
  for (const name of ['S202 平面.pdf', '補充平面.pdf']) await f.file([first, '建照圖', '20261230', name]);
  await f.scan();
  await f.grant(alice, first);
  const types = await f.send('text', '查圖面');
  for (const [type, detail, other] of [
    [category, '2 個檔案，未辨識圖號', '0 個圖號'],
    ['建照圖', '1 個圖號\n另有 1 個未辨識圖號', '1 個圖號']
  ]) {
    assert.equal(cardDetail(types, type), detail + '\n最近更新 2026-12-30');
    const index = await f.send('postback', card(types, type));
    const ctx = await pictureContext(Buffer.from(await (await f.request(index[0].originalContentUrl)).arrayBuffer()));
    const wanted = '第 1／1 張　' + detail.replace('\n', '　') + '　最近更新 2026-12-30';
    const wrong = '第 1／1 張　' + other + '　最近更新 2026-12-30';
    const face = await watermarkFont(font, false, wanted);
    const region = {x: 49, y: 100, width: 900, height: 44, baseline: 22};
    const hit = referenceInk(ctx, region, '30px "' + face.rendererFamily + '"', wanted, '#ffffff');
    const miss = referenceInk(ctx, region, '30px "' + face.rendererFamily + '"', wrong, '#ffffff');
    assert.ok(hit > 0.9 && hit > miss + 0.2, JSON.stringify({type, hit, miss}));
  }
  const found = await f.send('text', '補充平面');
  assert.ok(pdfUrl(found));
});

test('第 2 輪 4：從 webhook 取得粗體索引，無粗體字型仍能取得一般體索引', async t => {
  let preferred = 'Microsoft JhengHei';
  const f = await fixture(t, {worker: (job, args, timeout) => runDrawingWorker(job, {...args, preferred}, timeout)});
  await f.setup();
  await f.file([first, category, '20261230', 'S202 地下四層平面.pdf']);
  // Installed fonts differ between Windows editions, so pick any face without a bold weight.
  const needed = 'S202 地下四層平面 雲杉示範工地｜結構圖 索引表第 1／1 張　共個圖號　最近更新 2026-12-30橘點＝近 30 天有新圖　×2＝同日同圖號有 2 個檔　請打圖號或圖名未辨識—…';
  let regularOnly;
  for (const family of await installedChineseFonts()) {
    const face = await watermarkFont(family, true, needed).catch(() => null);
    if (face && !face.isBold && !face.font.variationAxes?.wght) { regularOnly = family; break; }
  }
  assert.ok(regularOnly, '需要一款沒有粗體的已安裝中文字型');
  for (const [family, hasBold] of [[preferred, true], [regularOnly, false]]) {
    preferred = family;
    await f.scan();
    await f.grant(alice, first);
    const index = await f.index();
    const original = await f.request(index[0].originalContentUrl);
    assert.equal(original.status, 200);
    assert.equal((await f.request(index[0].previewImageUrl)).status, 200);
    const ctx = await pictureContext(Buffer.from(await original.arrayBuffer()));
    const label = 'S202 地下四層平面 雲杉示範工地｜結構圖 索引表';
    const bold = await watermarkFont(family, true, label), normal = await watermarkFont(family, false, label);
    assert.equal(bold.isBold, hasBold);
    const samples = [
      ['S202', 34, {x: 60, y: 178, width: 120, height: 54, baseline: 27}, '#123f6b'],
      ['地下四層平面', 33, {x: 185, y: 178, width: 380, height: 54, baseline: 27}, '#1e2d3c'],
      ['雲杉示範工地｜結構圖 索引表', 57, {x: 49, y: 24, width: 1000, height: 82, baseline: 41}, '#ffffff']
    ];
    for (const [value, size, region, color] of samples) {
      const regular = referenceInk(ctx, region, size + 'px "' + normal.rendererFamily + '"', value, color);
      if (hasBold) {
        const thick = referenceInk(ctx, region, 'bold ' + size + 'px "' + bold.rendererFamily + '"', value, color);
        assert.ok(thick > 0.9 && thick > regular + 0.15, JSON.stringify({value, thick, regular}));
      } else {
        assert.ok(regular > 0.9, JSON.stringify({value, regular}));
      }
    }
  }
});

test('§8-18 重新掃描產生新索引圖且新增圖號有橘點', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, '20261101', 'S203 先前圖.pdf']);
  await f.scan();
  await f.grant(alice, first);
  const older = await f.index();
  const a = Buffer.from(await (await f.request(older[0].originalContentUrl)).arrayBuffer());
  await f.file([first, category, '20261230', 'S201 近期圖.pdf']);
  await f.scan();
  assert.equal((await f.request(older[0].originalContentUrl)).status, 404);
  const newer = await f.index();
  const b = Buffer.from(await (await f.request(newer[0].originalContentUrl)).arrayBuffer());
  assert.notEqual(quietRgb(a), quietRgb(b));
  for (const [bytes, expectOrange] of [[a, false], [b, true]]) {
    const picture = await loadImage(bytes), canvas = createCanvas(picture.width, picture.height);
    const context = canvas.getContext('2d');
    context.drawImage(picture, 0, 0);
    const [red, green, blue] = context.getImageData(43, 205, 1, 1).data;
    assert.equal(red > 150 && green < 140 && blue < 100, expectOrange);
  }
  assert.ok(pdfUrl(await f.send('text', 'S201')));
});

test('§8-19 首次開啟建立 Windows 文件下的資料夾與六個類別，既有同名案場不碰 PDF', async t => {
  const f = await fixture(t);
  const folder = path.join(f.documents, 'LINE圖說資料');
  f.service.core.settings.updateGlobal({destination: f.documents});
  await assert.rejects(stat(folder), {code: 'ENOENT'});
  await f.setup();
  const categories = await readdir(path.join(folder, first));
  assert.equal(new Set(categories).size, 6);
  assert.ok(categories.includes('建照圖'));
  const prior = await f.file([first, category, 'S202 既有圖面.pdf']);
  await f.controller.invoke('drawing.add', {name: first});
  assert.deepEqual(await readFile(prior), pdfA);
  await assert.rejects(f.controller.invoke('drawing.add', {name: '../移出'}), /有效的/);
  await assert.rejects(f.controller.invoke('drawing.configure', {folder: '\\\\synthetic.invalid\\share'}), /本機或外接/);
});

test('§8-20 索引列中每個圖號及未辨識圖名皆可查到', async t => {
  const f = await fixture(t);
  await f.setup();
  for (const filename of ['S202 自製圖.pdf', 'S-203 示範剖面.pdf', 'L1-1-PL 補充圖.pdf', '自製未編號圖.pdf']) {
    await f.file([first, category, filename]);
  }
  const result = await scanDrawingCatalog(await prepareDrawingRoot(f.service.drawings.status().folder), when);
  const drawings = result.sites[0].categories[0];
  for (const row of drawings.rows) assert.equal(searchDrawings(drawings, row.number || row.name)[0].filename, row.files[0].filename);
});

test('§8-21 兩案場都有 S202，從兩次 webhook 查到各自原檔與正確標題', async t => {
  const f = await fixture(t);
  await f.setup(true);
  await f.file([first, category, 'S202 雲杉平面.pdf'], pdfA);
  await f.file([second, category, 'S202 銀杏平面.pdf'], pdfB);
  await f.scan();
  await f.grant(alice, first);
  await f.grant(bob, second);
  for (const [user, site, bytes] of [[alice, first, pdfA], [bob, second, pdfB]]) {
    assert.ok(content(await f.index(user)).includes(site));
    const found = await f.send('text', 'S202', user);
    assert.ok(content(found).includes(site));
    assert.ok(!content(found).includes(site === first ? second : first));
    assert.deepEqual(Buffer.from(await (await f.request(pdfUrl(found))).arrayBuffer()), bytes);
  }
});

test('§8-22 只授權甲案場，從 webhook 送出舊乙案場按鈕仍無圖名或連結', async t => {
  const f = await fixture(t);
  await f.setup(true);
  await f.file([first, category, 'S202 雲杉平面.pdf'], pdfA);
  await f.file([second, category, 'S202 銀杏平面.pdf'], pdfB);
  await f.scan();
  await f.grant(alice, first, second);
  const two = await f.send('text', '查圖面');
  const stale = card(two, second);
  const secondTypes = await f.send('postback', stale);
  const oldType = card(secondTypes, category);
  await f.grant(alice, first);
  for (const old of [stale, oldType]) {
    const denied = await f.send('postback', old);
    assert.match(content(denied), /無法查詢這個案場/);
    assert.ok(!JSON.stringify(denied).includes(second));
    assert.ok(!pdfUrl(denied));
  }
  const again = await f.send('text', '查圖面');
  assert.ok(content(again).includes(first));
  assert.ok(!JSON.stringify(again).includes(second));
});

test('§8-23 未指定案場與撤銷指定即時生效，改名必須重新指定', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 雲杉平面.pdf']);
  await f.scan();
  assert.equal(content(await f.send('text', '查圖面', alice)), '請管理者設定案場');
  await f.grant(alice, first);
  await f.index();
  const found = await f.send('text', 'S202');
  const oldPdf = pdfUrl(found);
  await f.grant(alice);
  assert.equal(content(await f.send('text', 'S202')), '請管理者設定案場');
  assert.equal((await f.request(oldPdf)).status, 404);
  await f.grant(alice, first);
  const folder = f.service.drawings.status().folder;
  await rename(path.join(folder, first), path.join(folder, '楓樹示範工地'));
  const renamed = await f.scan();
  assert.deepEqual(renamed.sites.map(site => site.name), ['楓樹示範工地']);
  assert.equal(content(await f.send('text', '查圖面')), '請管理者設定案場');
  const state = await f.controller.invoke('state');
  assert.equal(state.users.find(user => user.id === alice).drawingSites[0].name, first);
});

test('§8-24 根目錄、案場層的 PDF 不入索引，後台顯示放錯位置', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file(['S102 根目錄.pdf']);
  await f.file([first, 'S103 案場層.pdf']);
  await f.file([first, category, 'S202 正常圖.pdf']);
  const state = await f.scan();
  assert.deepEqual(state.misplaced.toSorted(), ['S102 根目錄.pdf', path.join(first, 'S103 案場層.pdf')].toSorted());
  await f.grant(alice, first);
  await f.index();
  for (const number of ['S102', 'S103']) assert.match(content(await f.send('text', number)), /^沒找到/);
});

test('§5.4 逾時第一句照常存檔、告知時間，不推播，結束後一般文字照收', async t => {
  const f = await fixture(t);
  await f.setup();
  await f.file([first, category, 'S202 正常圖.pdf']);
  await f.scan();
  await f.grant(alice, first);
  await f.index();
  f.time(9 * 60000);
  assert.match(content(await f.send('text', '未命中圖號')), /沒找到/);
  f.time(9 * 60000);
  const before = f.replies.size;
  await pause();
  assert.equal(f.replies.size, before);
  const live = await f.send('text', '仍在查圖');
  assert.match(content(live), /沒找到/);
  f.time(10 * 60000);
  const firstText = f.event('text', '逾時後的正常收件');
  const secondText = f.event('text', '下一句正常收件');
  await f.post(firstText, secondText);
  await f.service.drawings.waitForIdle();
  await f.service.core.drain();
  assert.equal(content(f.replies.get(firstText.replyToken)), '查圖已在 10:28 結束，請再輸入「查圖面」。');
  assert.equal(f.replies.has(secondText.replyToken), false);
  assert.deepEqual(f.service.core.records().filter(row => row.kind === 'text').map(row => row.status), ['saved', 'saved']);
  const index = await f.index();
  const closed = f.event('postback', quick(index, '結束查圖'));
  const after = f.event('text', '結束後立刻收件');
  await f.post(closed, after);
  await f.service.drawings.waitForIdle();
  await f.service.core.drain();
  assert.match(content(f.replies.get(closed.replyToken)), /查圖已在 10:28 結束/);
  assert.equal(f.service.core.record(after.webhookEventId).status, 'saved');
});

test('PDFium 方向有一致證據才旋轉，量測每張時間與工作程序 RSS', async t => {
  const f = await fixture(t);
  await f.setup();
  const root = await prepareDrawingRoot(f.service.drawings.status().folder);
  const samples = [
    ['S101 水平.pdf', syntheticDrawing('SYNTHETIC UPRIGHT FLOOR PLAN'), 0],
    ['S102 頁面旋轉.pdf', syntheticDrawing('SYNTHETIC UPRIGHT FLOOR PLAN', {rotate: 90}), 270],
    ['S103 文字側轉.pdf', syntheticDrawing('SYNTHETIC SIDEWAYS FLOOR PLAN', {angle: 90}), 90],
    ['S104 無文字方向.pdf', syntheticDrawing('', {rotate: 90, text: false}), 0]
  ];
  for (const [filename, pdf] of samples) await f.file([first, category, '20261230', filename], pdf);
  const catalog = await scanDrawingCatalog(root, when);
  const diagnostics = [];
  for (const [filename, , rotation] of samples) {
    const file = catalog.sites[0].categories[0].rows.find(row => row.files[0].filename === filename).files[0];
    const begin = performance.now();
    const {result, memory} = await runDrawingWorker('preview', {
      root, file, name: '虛構測試甲', timestamp: '2027-01-01 10:00 (UTC+8)', preferred: 'Noto Sans TC'
    }, 15000);
    diagnostics.push({filename, ms: Math.round(performance.now() - begin), rssMiB: Math.round(memory.rss / 1024 ** 2),
      externalMiB: Math.round(memory.external / 1024 ** 2)});
    assert.equal(Math.round(result.rotation * 180 / Math.PI), rotation);
  }
  t.diagnostic(JSON.stringify(diagnostics));
});
