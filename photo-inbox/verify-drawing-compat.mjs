import assert from 'node:assert/strict';
import {createHash, createHmac} from 'node:crypto';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createCanvas} from '@napi-rs/canvas';
import {createPhotoService} from './service.mjs';
import {syntheticDrawing} from '../test/fixtures/synthetic-drawing.mjs';

const baseline = process.argv[2], output = process.argv[3];
if (!baseline || !output) throw Error('請提供 v1.0.0 原始碼資料夾及證據輸出檔案');
const {createPhotoService: original} = await import(pathToFileURL(path.resolve(baseline, 'photo-inbox/service.mjs')));
const secret = 'synthetic-compatibility-secret', accountId = 'synthetic-official-account';
const user = 'U' + 'a'.repeat(32), group = 'C' + 'b'.repeat(32);
const clock = Date.parse('2027-01-01T02:00:00Z');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canvas = createCanvas(640, 480);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#336688';
ctx.fillRect(0, 0, 640, 480);
const image = canvas.toBuffer('image/png'), pdf = syntheticDrawing();

async function run(make, appData, destination, {upgrade = false, initialize = true} = {}) {
  const replies = new Map(), menus = new Map(), images = new Map();
  let menuId, stagedMenu;
  const service = make({
    appData, destination, channelSecret: secret, accountId, now: () => clock, publicBaseUrl: 'https://synthetic.invalid',
    line: {
      botInfo: async () => ({userId: 'U' + 'e'.repeat(32)}),
      download: async message => new Response(message.type === 'file' ? pdf : image),
      reply: async (token, messages) => replies.set(token, messages),
      profile: async () => ({displayName: '虛構測試甲'}),
      listRichMenus: async () => ({richmenus: [...menus.values()]}),
      createRichMenu: async menu => {
        const richMenuId = 'richmenu-synthetic';
        stagedMenu = menu;
        menus.set(richMenuId, {...menu, richMenuId});
        return {richMenuId};
      },
      richMenuImage: async id => images.get(id),
      uploadRichMenuImage: async (id, bytes) => { images.set(id, bytes); },
      defaultRichMenu: async () => menuId ? {richMenuId: menuId} : {},
      setDefaultRichMenu: async id => { menuId = id; },
      deleteRichMenu: async id => { menus.delete(id); }
    }
  });
  try {
    if (initialize) {
      service.core.setUser(user, {name: '虛構測試甲', state: 'approved'});
      service.core.settings.updateGlobal({mode: {minutes: 10, count: 5}});
    }
    if (upgrade) return {settings: service.core.settings.getGlobal(), user: service.core.getUser(user)};
    const {port} = await service.start({quickTunnel: false});
    const root = 'http://127.0.0.1:' + port;
    const menuStatus = await service.ensureRichMenu();
    assert.equal(menuStatus.state, 'ready', menuStatus.reason);
    async function send(id, spec, source = {type: 'user', userId: user}) {
      const event = {webhookEventId: id, replyToken: id, timestamp: clock, source, ...spec};
      const body = JSON.stringify({destination: accountId, events: [event]});
      const response = await fetch(root + '/webhook', {method: 'POST', body,
        headers: {'x-line-signature': createHmac('sha256', secret).update(body).digest('base64')}});
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      await service.core.drain();
    }
    const message = (type, fields) => ({type: 'message', message: {type, ...fields}});
    const postback = data => ({type: 'postback', postback: {data}});
    const groupSource = {type: 'group', groupId: group, userId: user};
    await send('file', message('file', {id: '1001', fileName: '自製圖說.pdf'}));
    await send('capture', postback('photo:start'));
    await send('photo', message('image', {id: '1002'}));
    await send('join', {type: 'join'}, groupSource);
    service.core.setGroup(group, {name: '合成工務群組', enabled: true});
    await send('group-photo', message('image', {id: '1003'}), groupSource);
    await send('ordinary', message('text', {id: '1004', text: '一般文字收件'}));
    await send('drawing-disabled', message('text', {id: '1005', text: '查圖面'}));
    const record = async id => {
      const row = service.core.record(id);
      return {
        kind: row.kind, status: row.status, error: row.error, reason: row.reason, reply: row.reply_status,
        original: hash(await readFile(row.original_path)),
        stamp: row.watermark_path ? hash(await readFile(row.watermark_path)) : null,
        originalName: path.basename(row.original_path)
      };
    };
    const stamped = replies.get('photo')[0];
    assert.equal(stamped.type, 'image');
    const replyImage = async url => {
      const res = await fetch(root + new URL(url).pathname);
      assert.equal(res.status, 200);
      return hash(Buffer.from(await res.arrayBuffer()));
    };
    return {
      '收件 PDF': await record('file'),
      '浮水印照片': {record: await record('photo'), start: replies.get('capture'),
        original: await replyImage(stamped.originalContentUrl), preview: await replyImage(stamped.previewImageUrl)},
      '群組照片': {record: await record('group-photo'), join: replies.get('join')},
      '三格選單': {areas: service.richMenu.areas, dimensionsAndActions: {
        ...stagedMenu, name: stagedMenu.name.replace(/^(LINEPhotoInbox\/)[0-9a-f]{32}\//, '$1synthetic-installation/')
      }, status: menuStatus.state,
        image: hash(images.get('richmenu-synthetic'))},
      '一般文字': {ordinary: await record('ordinary'), drawingDisabled: await record('drawing-disabled')}
    };
  } finally { await service.close(); }
}

const temporary = await mkdtemp(path.join(tmpdir(), 'lpi-drawing-compat-'));
const file = name => path.join(temporary, name);
for (const name of ['original-receipts', 'current-receipts', 'upgrade-receipts']) await mkdir(file(name));
const before = await run(original, file('original-db'), file('original-receipts'));
const after = await run(createPhotoService, file('current-db'), file('current-receipts'));
const compare = (old, updated) => {
  for (const key of Object.keys(old)) assert.deepEqual(updated[key], old[key], key);
};
compare(before, after);
const intentional = structuredClone(after);
intentional['三格選單'].areas.pop();
assert.throws(() => compare(before, intentional), /三格選單/);
const oldUpgrade = await run(original, file('upgrade-db'), file('upgrade-receipts'), {upgrade: true});
const newUpgrade = await run(createPhotoService, file('upgrade-db'), file('upgrade-receipts'), {upgrade: true, initialize: false});
assert.deepEqual(newUpgrade, oldUpgrade);
const result = {baseline: 'v1.0.0', comparisons: Object.keys(before), upgrade: '相同', intentionalMismatch: '已拒絕'};
await writeFile(output, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
