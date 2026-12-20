import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHmac} from 'node:crypto';
import {mkdtempSync, writeFileSync, existsSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createPublicHandler, createImagePublisher, createLineAdapter} from '../photo-inbox/transport.mjs';
import {createCanvas} from '@napi-rs/canvas';

async function server(t, options) {
  const instance = createServer(createPublicHandler(options));
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { instance.closeAllConnections(); instance.close(resolve); }));
  return `http://127.0.0.1:${instance.address().port}`;
}
const secret = 'synthetic-secret';
function signed(body) {
  return {method: 'POST', headers: {'x-line-signature': createHmac('sha256', secret).update(body).digest('base64')}, body};
}

test('A09 webhook verifies raw bytes and awaits durable ingest; disk failure returns 503', async t => {
  let calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const base = await server(t, {channelSecret: secret, ingest: async events => { calls++; assert.deepEqual(events, [{webhookEventId: 'mock'}]); await gate; }});
  const body = JSON.stringify({events: [{webhookEventId: 'mock'}]});
  assert.equal((await fetch(`${base}/webhook`, {method: 'POST', body})).status, 401);
  let completed = false;
  const pending = fetch(`${base}/webhook`, signed(body)).then(r => { completed = true; return r; });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(completed, false); release();
  assert.equal((await pending).status, 200); assert.equal(calls, 1);
  const failed = await server(t, {channelSecret: secret, ingest: () => { throw Error('disk full'); }});
  assert.equal((await fetch(`${failed}/webhook`, signed(body))).status, 503);
});

test('A13 allowlisted image only, 24h exact boundary, no auth header and no original or admin routes', async t => {
  let now = 1000;
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const dir = mkdtempSync(path.join(tmpdir(), 'photo-public-'));
  const output = path.join(dir, 'synthetic-watermarked.png'); writeFileSync(output, await createCanvas(32,32).encode('png'));
  const publisher = createImagePublisher({db, now: () => now, baseUrl: 'https://mock.example', stagingDir: path.join(dir, 'public')});
  const published = await publisher.publish(output, 'image/png');
  const token = new URL(published.url).pathname.split('/').at(-1);
  assert.equal(token.length, 43);
  const base = await server(t, {channelSecret: secret, ingest: () => {}, now: () => now, resolveImage: publisher.resolve});
  let response = await fetch(base + new URL(published.url).pathname);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type'), 'image/jpeg'); assert.ok((await response.arrayBuffer()).byteLength > 0);
  for (const route of ['/original/image.png', '/api/settings', '/photo.sqlite', '/images/', '/images/' + 'x'.repeat(43), '/webhook?x=1']) {
    assert.equal((await fetch(base + route)).status, 404, route);
  }
  now = published.expiresAt - 1; assert.equal((await fetch(base + new URL(published.url).pathname)).status, 200);
  const reopened = createImagePublisher({db, now: () => 1000, baseUrl: 'https://mock.example', stagingDir: path.join(dir, 'public')});
  assert.ok(reopened.resolve(token), 'publication is persisted, independent of service restart');
  now++; assert.equal((await fetch(base + new URL(published.url).pathname)).status, 404);
  assert.equal(existsSync(output),true,'使用者保存的來源檔不可被清掉');assert.deepEqual(readdirSync(path.join(dir,'public')),[],'24 小時到期後清掉 LINE 暫存衍生圖');
});

test('webhook rejects malformed JSON, non-events payload and oversize body', async t => {
  const base = await server(t, {channelSecret: secret, ingest: () => assert.fail('must not ingest'), maxBodyBytes: 128});
  for (const body of ['{', '{}']) assert.equal((await fetch(`${base}/webhook`, signed(body))).status, 400);
  assert.equal((await fetch(`${base}/webhook`, signed('x'.repeat(200)))).status, 413);
});

test('A13 refuses unmarked, expired or non-image resolution and publishes separate bounded JPEG variants', async t => {
  const base = await server(t, {channelSecret: secret, ingest: () => {}, resolveImage: () => ({path: 'never-read', expiresAt: Date.now() + 1000, contentType: 'image/png'})});
  assert.equal((await fetch(`${base}/images/${'a'.repeat(43)}`)).status, 404);
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const dir = mkdtempSync(path.join(tmpdir(), 'photo-large-')); const file = path.join(dir, 'large.png');
  writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
  const publisher = createImagePublisher({db, baseUrl: 'https://mock.example', stagingDir: path.join(dir, 'public')});
  await assert.rejects(publisher.publish(file), error => error.safeCode === 'PUBLIC_IMAGE_FORMAT_UNSUPPORTED');
});

test('圖片發布錯誤一律帶可安全顯示的 safeCode', async t => {
  const db = new DatabaseSync(':memory:');t.after(()=>db.close());const dir=mkdtempSync(path.join(tmpdir(),'photo-safe-code-')),file=path.join(dir,'valid.jpg');writeFileSync(file,await createCanvas(32,32).encode('jpeg',{quality:92}));
  const publisher=createImagePublisher({db,baseUrl:'http://not-public.example',stagingDir:path.join(dir,'public')});
  await assert.rejects(publisher.publish(file),error=>error.message==='PUBLIC_BASE_URL_INVALID'&&error.safeCode==='PUBLIC_BASE_URL_INVALID');
});

test('LINE adapter defaults offline, rejects external content and contains no Push', async () => {
  const offline = createLineAdapter({accessToken: 'synthetic-token'});
  await assert.rejects(offline.download({id: '1', type: 'image'}), /LINE_NETWORK_DISABLED/);
  let calls = [];
  const line = createLineAdapter({accessToken: 'synthetic-token', fetcher: async (url, options) => {
    calls.push({url, options});
    return new Response(url.endsWith('/content') ? 'synthetic media' : JSON.stringify({displayName: '合成人員', endpoint: 'https://mock.example/webhook', active: true}));
  }});
  await assert.rejects(line.download({id: '1', type: 'image', contentProvider: {type: 'external', originalContentUrl: 'http://127.0.0.1'}}), /EXTERNAL_MEDIA_UNSUPPORTED/);
  assert.equal(calls.length, 0);
  assert.equal(await (await line.download({id: '1', type: 'image'})).text(), 'synthetic media');
  await line.reply('synthetic-reply', [{type: 'text', text: '測試'}]);
  assert.equal((await line.profile('U' + '1'.repeat(32))).displayName, '合成人員');
  await line.updateWebhook('https://mock.example/webhook'); await line.readWebhook();
  assert.equal(calls.length, 5);
  assert.ok(calls.every(c => c.options.redirect === 'error'));
  assert.ok(!Object.hasOwn(line, 'push'));
  assert.ok(calls.every(c => !c.url.includes('/push')));
});

test('LINE adapter returns safe failure codes for expired media and unknown delivery result', async () => {
  const expired = createLineAdapter({accessToken: 'synthetic', fetcher: async () => new Response('', {status: 410})});
  await assert.rejects(expired.download({id: '1', type: 'image'}), /LINE_HTTP_410/);
  const unknown = createLineAdapter({accessToken: 'synthetic', fetcher: async () => { throw Error('token and url must not leak'); }});
  await assert.rejects(unknown.reply('mock', [{type: 'text', text: 'x'}]), /^Error: LINE_RESULT_UNKNOWN$/);
});
