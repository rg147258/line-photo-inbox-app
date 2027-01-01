import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, rename, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';
import {drawingDate, openDrawing, prepareDrawingRoot, scanDrawingCatalog, searchDrawings} from '../photo-inbox/drawing-catalog.mjs';
import {runDrawingWorker} from '../photo-inbox/drawing-query.mjs';
import {syntheticDrawing} from './fixtures/synthetic-drawing.mjs';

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
const pdfUrl = messages => /PDF：([^ \r\n]+)/.exec(content(messages))?.[1];
const direct = (userId = alice) => ({type: 'user', userId});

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
