import {createHmac, timingSafeEqual, randomBytes} from 'node:crypto';
import {createReadStream, statSync, mkdirSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {createCanvas, loadImage} from '@napi-rs/canvas';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const PUBLIC_TTL = 24 * 60 * 60 * 1000;
const PREVIEW_LIMIT = 1024 * 1024;
const ORIGINAL_LIMIT = 10 * 1024 * 1024;

const safeError = (code, extra = {}) => Object.assign(new Error(code), {code, safeCode: code, ...extra});

export function createTemporaryLinks({now = Date.now, baseUrl, route}) {
  function base() {
    let root;
    try { root = new URL(typeof baseUrl === 'function' ? baseUrl() : baseUrl); }
    catch { throw safeError('PUBLIC_BASE_URL_INVALID'); }
    if (root.protocol !== 'https:' || root.username || root.password || root.pathname !== '/' || root.search || root.hash) throw safeError('PUBLIC_BASE_URL_INVALID');
    return root;
  }
  return {
    base,
    issue(root = base(), expiresAt = now() + PUBLIC_TTL) {
      const token = randomBytes(32).toString('base64url');
      return {token, url: new URL('/' + route + '/' + token, root).href, expiresAt};
    }
  };
}

export function verifySignature(raw, signature, secret) {
  if (!secret || typeof signature !== 'string') return false;
  const expected = createHmac('sha256', secret).update(raw).digest('base64');
  const supplied = Buffer.from(signature);
  return supplied.length === Buffer.byteLength(expected) && timingSafeEqual(supplied, Buffer.from(expected));
}

// 此模組沒有 Push 方法。預設拒絕實際網路；測試必須明確注入模擬 fetcher。
export function createLineAdapter({accessToken, fetcher, allowNetwork = false} = {}) {
  if (!fetcher && allowNetwork) fetcher = fetch;
  async function request(url, options = {}) {
    if (!fetcher) throw safeError('LINE_NETWORK_DISABLED');
    if (!accessToken) throw safeError('LINE_CREDENTIAL_MISSING');
    let response;
    try {
      response = await fetcher(url, {...options, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: {...options.headers, Authorization: `Bearer ${accessToken}`}});
    } catch {
      throw safeError('LINE_RESULT_UNKNOWN');
    }
    if (!response.ok) throw safeError(`LINE_HTTP_${response.status}`, {status: response.status});
    return response;
  }
  // 標頭已到但內容中斷、逾時或無法解析時，結果同樣不明；統一代碼，守門內外的讀回才會一致。
  async function requestJson(url) {
    const response = await request(url);
    try { return await response.json(); }
    catch { throw safeError('LINE_RESULT_UNKNOWN'); }
  }
  const endpoint = 'https://api.line.me/v2/bot/channel/webhook/endpoint';
  const menuPath = id => {
    if (!/^richmenu-[A-Za-z0-9_-]{1,160}$/.test(id || '')) throw Error('RICH_MENU_ID_INVALID');
    return `https://api.line.me/v2/bot/richmenu/${id}`;
  };
  return {
    async botInfo() { return requestJson('https://api.line.me/v2/bot/info'); },
    async listRichMenus() { return (await request('https://api.line.me/v2/bot/richmenu/list')).json(); },
    async createRichMenu(menu) {
      return (await request('https://api.line.me/v2/bot/richmenu', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(menu)})).json();
    },
    async richMenuImage(id) {
      menuPath(id);
      const response = await request(`https://api-data.line.me/v2/bot/richmenu/${id}/content`);
      return Buffer.from(await response.arrayBuffer());
    },
    async uploadRichMenuImage(id, bytes) {
      menuPath(id);
      await request(`https://api-data.line.me/v2/bot/richmenu/${id}/content`, {method: 'POST', headers: {'Content-Type': 'image/png'}, body: bytes});
    },
    async defaultRichMenu() { return (await request('https://api.line.me/v2/bot/user/all/richmenu')).json(); },
    async setDefaultRichMenu(id) {
      menuPath(id);
      await request(`https://api.line.me/v2/bot/user/all/richmenu/${id}`, {method: 'POST'});
    },
    async deleteRichMenu(id) { await request(menuPath(id), {method: 'DELETE'}); },
    async download(message) {
      if (!['image', 'video', 'file'].includes(message?.type) || !/^\d+$/.test(message.id || '')) throw safeError('MEDIA_MESSAGE_INVALID');
      if (message.contentProvider && message.contentProvider.type !== 'line') throw safeError('EXTERNAL_MEDIA_UNSUPPORTED');
      const response = await request(`https://api-data.line.me/v2/bot/message/${message.id}/content`);
      if (!response.body) throw safeError('MEDIA_BODY_MISSING');
      return response;
    },
    async reply(replyToken, messages) {
      if (typeof replyToken !== 'string' || !replyToken || !Array.isArray(messages) || !messages.length) throw safeError('REPLY_INPUT_INVALID');
      await request('https://api.line.me/v2/bot/message/reply', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({replyToken, messages})});
    },
    async profile(userId) {
      if (!/^U[a-fA-F0-9]{32}$/.test(userId || '')) throw Error('PROFILE_ID_INVALID');
      return (await request(`https://api.line.me/v2/bot/profile/${userId}`)).json();
    },
    async updateWebhook(url) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/webhook') throw Error('WEBHOOK_URL_INVALID');
      await request(endpoint, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({endpoint: parsed.href})});
    },
    async readWebhook() { return requestJson(endpoint); }
  };
}

async function encodeJpegForLine(filePath, {maxBytes, maxLongEdge = Infinity, initialQuality = 92, initialScale = 1}) {
  let source;
  try { source = await loadImage(readFileSync(filePath)); }
  catch { throw safeError('PUBLIC_IMAGE_FORMAT_UNSUPPORTED'); }
  if (!source.width || !source.height) throw safeError('PUBLIC_IMAGE_FORMAT_UNSUPPORTED');
  let ratio = Math.min(1, initialScale, maxLongEdge / Math.max(source.width, source.height));
  for (let resize = 0; resize < 8; resize++) {
    const width = Math.max(1, Math.floor(source.width * ratio)), height = Math.max(1, Math.floor(source.height * ratio));
    const canvas = createCanvas(width, height), context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'; context.drawImage(source, 0, 0, width, height);
    for (const quality of [initialQuality, 85, 78, 70, 60, 50, 40]) {
      let bytes;
      try { bytes = await canvas.encode('jpeg', {quality}); }
      catch { throw safeError('PUBLIC_IMAGE_PROCESSING_FAILED'); }
      if (bytes.length <= maxBytes) return {bytes, width, height, quality};
    }
    ratio *= 0.82;
  }
  throw safeError(maxBytes === PREVIEW_LIMIT ? 'PUBLIC_IMAGE_PREVIEW_TOO_LARGE' : 'PUBLIC_IMAGE_TOO_LARGE');
}

export function createImagePublisher({db, now = Date.now, baseUrl, stagingDir}) {
  const temporary = createTemporaryLinks({now, baseUrl, route: 'images'});
  db.exec(`CREATE TABLE IF NOT EXISTS photo_publications(token TEXT PRIMARY KEY,path TEXT NOT NULL,content_type TEXT NOT NULL,expires_at INTEGER NOT NULL);`);
  if (stagingDir) mkdirSync(stagingDir, {recursive: true});
  const managed = file => {
    if (!stagingDir) return false;
    const relative = path.relative(path.resolve(stagingDir), path.resolve(file));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  };
  function cleanupExpired() {
    const expired = db.prepare('SELECT path FROM photo_publications WHERE expires_at<=?').all(now());
    for (const row of expired) if (managed(row.path)) try { unlinkSync(row.path); } catch (error) { if (error.code !== 'ENOENT') throw safeError('PUBLIC_IMAGE_CLEANUP_FAILED'); }
    db.prepare('DELETE FROM photo_publications WHERE expires_at<=?').run(now());
    return expired.length;
  }
  function resolve(token) {
    if (!TOKEN.test(token)) return null;
    cleanupExpired();
    const row = db.prepare('SELECT * FROM photo_publications WHERE token=?').get(token);
    if (!row || now() >= row.expires_at) return null;
    return {path: row.path, expiresAt: row.expires_at, contentType: row.content_type, watermarked: true};
  }
  cleanupExpired();
  return {
    async publish(filePath, contentType = 'image/jpeg') {
      if (!['image/png', 'image/jpeg'].includes(contentType)) throw safeError('PUBLIC_IMAGE_FORMAT_UNSUPPORTED');
      const root = temporary.base();
      let info;
      try { info = statSync(filePath); } catch { throw safeError('PUBLIC_IMAGE_NOT_READY'); }
      if (!info.isFile() || info.size === 0) throw safeError('PUBLIC_IMAGE_NOT_READY');
      if (!stagingDir) throw safeError('PUBLIC_IMAGE_STAGING_UNAVAILABLE');
      cleanupExpired();
      const expiresAt = now() + PUBLIC_TTL;
      const original = temporary.issue(root, expiresAt), preview = temporary.issue(root, expiresAt);
      const originalToken = original.token, previewToken = preview.token;
      const previewPath = path.join(stagingDir, previewToken + '.jpg'), created = [];
      let originalPath = filePath;
      try {
        const preview = await encodeJpegForLine(filePath, {maxBytes: PREVIEW_LIMIT, maxLongEdge: 1024, initialQuality: 85});
        writeFileSync(previewPath, preview.bytes, {flag: 'wx'}); created.push(previewPath);
        if (contentType !== 'image/jpeg' || info.size > ORIGINAL_LIMIT) {
          const initialScale = contentType === 'image/jpeg' && info.size > ORIGINAL_LIMIT ? Math.min(0.95, Math.sqrt(ORIGINAL_LIMIT / info.size) * 0.95) : 1;
          const original = await encodeJpegForLine(filePath, {maxBytes: ORIGINAL_LIMIT, initialQuality: 92, initialScale});
          originalPath = path.join(stagingDir, originalToken + '.jpg'); writeFileSync(originalPath, original.bytes, {flag: 'wx'}); created.push(originalPath);
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          const insert = db.prepare('INSERT INTO photo_publications VALUES(?,?,?,?)');
          insert.run(originalToken, originalPath, 'image/jpeg', expiresAt); insert.run(previewToken, previewPath, 'image/jpeg', expiresAt); db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      } catch (error) {
        for (const file of created) try { unlinkSync(file); } catch {}
        if (error?.safeCode) throw error;
        throw safeError('PUBLIC_IMAGE_PROCESSING_FAILED');
      }
      return {url: original.url, previewUrl: preview.url, expiresAt};
    },
    resolve,
    cleanupExpired
  };
}

// 此 listener 不提供管理 API，也不使用靜態目錄。ingest 必須在可靠提交佇列後才 resolve。
export function createPublicHandler({channelSecret, ingest, authorizeDestination, resolveImage = () => null, resolveDrawing, now = Date.now, maxBodyBytes = 1024 * 1024, accepting = () => true}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fail = status => { if (!res.headersSent) { res.statusCode = status; res.end(); } else res.destroy(); };
    try {
      // 不做 URL 正規化，避免 /../webhook 或編碼後的目錄穿越被折疊。
      if (req.method === 'POST' && req.url === '/webhook') {
        if (!accepting()) { fail(503); return; }
        const chunks = []; let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > maxBodyBytes) { fail(413); return; }
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks);
        if (!verifySignature(raw, req.headers['x-line-signature'], channelSecret)) { fail(401); return; }
        let body;
        try { body = JSON.parse(raw.toString('utf8')); } catch { fail(400); return; }
        if (!body || !Array.isArray(body.events)) { fail(400); return; }
        try {
          await authorizeDestination?.(body.destination, {empty: body.events.length === 0});
          if (body.events.length) await ingest(body.events);
        } catch { fail(503); return; }
        res.statusCode = 200; res.end(); return;
      }
      const drawing = req.method === 'GET' && /^\/drawings\/([A-Za-z0-9_-]{43})$/.exec(req.url);
      if (drawing && resolveDrawing) {
        let item;
        try { item = await resolveDrawing(drawing[1]); } catch { fail(404); return; }
        if (!item) { fail(404); return; }
        res.setHeader('Content-Type', item.contentType);
        res.setHeader('Content-Length', item.bytes?.length ?? item.size);
        if (item.handle) {
          res.setHeader('Content-Disposition', 'inline; filename="drawing.pdf"');
          await pipeline(item.handle.createReadStream(), res);
        } else res.end(item.bytes);
        return;
      }
      const match = req.method === 'GET' && /^\/images\/([A-Za-z0-9_-]{43})$/.exec(req.url);
      if (match) {
        const image = await resolveImage(match[1]);
        if (!image || image.watermarked !== true || !Number.isFinite(image.expiresAt) || now() >= image.expiresAt || !['image/png', 'image/jpeg'].includes(image.contentType)) { fail(404); return; }
        const info = statSync(image.path);
        if (!info.isFile() || !info.size) { fail(404); return; }
        res.setHeader('Content-Type', image.contentType);
        res.setHeader('Content-Length', info.size);
        await pipeline(createReadStream(image.path), res); return;
      }
      fail(404);
    } catch { fail(500); }
  };
}
