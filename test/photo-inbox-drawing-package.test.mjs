import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {verifyPdfiumDistribution} from '../photo-inbox/installer/verify-licenses.mjs';
import {pdfiumPayloadFiles, verifyExpandedPayload} from '../photo-inbox/installer/verify-payload.mjs';
import * as payload from '../photo-inbox/installer/verify-payload.mjs';

const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

test('LPI-58 安裝清單包含兩張圖，四格圖列為必要檔案', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'lpi-menu-payload-'));
  const source = path.join(parent, 'product'), expanded = path.join(parent, 'expanded');
  const required = ['app/photo-inbox/assets/rich-menu.png', 'app/photo-inbox/assets/rich-menu-drawing.png'];
  assert.deepEqual(payload.richMenuPayloadFiles, required);
  await mkdir(path.join(source, 'assets'), {recursive: true});
  await mkdir(path.join(expanded, 'app', 'photo-inbox', 'assets'), {recursive: true});
  const manifest = {};
  for (const file of required) {
    const relative = 'assets/' + path.basename(file);
    assert.ok(payload.includeProductFile(relative));
    const bytes = await readFile(new URL('../photo-inbox/' + relative, import.meta.url));
    await writeFile(path.join(source, relative), bytes);
    await writeFile(path.join(expanded, file), bytes);
    manifest[file] = checksum(bytes);
  }
  const manifestFile = path.join(expanded, 'payload-sha256.json');
  await writeFile(manifestFile, JSON.stringify(manifest));
  assert.equal(await verifyExpandedPayload({source, expanded, manifest, required}), 2);
  // A self-consistent manifest that omitted the drawing asset must still fail.
  const partial = path.join(parent, 'partial');
  await mkdir(path.join(partial, path.dirname(required[0])), {recursive: true});
  await cp(path.join(expanded, required[0]), path.join(partial, required[0]));
  const incomplete = {[required[0]]: manifest[required[0]]};
  await writeFile(path.join(partial, 'payload-sha256.json'), JSON.stringify(incomplete));
  await assert.rejects(verifyExpandedPayload({source, expanded: partial, manifest: incomplete, required}),
    /PAYLOAD_REQUIRED_FILE_MISSING: app\/photo-inbox\/assets\/rich-menu-drawing\.png/);
});

test('PDFium 安裝檢查接受本機 3.0.1 原檔，拒絕錯版與變造授權', async () => {
  const app = await mkdtemp(path.join(tmpdir(), 'lpi-pdfium-license-'));
  const packageRoot = path.join(app, 'node_modules', '@hyzyla', 'pdfium');
  await cp(new URL('../node_modules/@hyzyla/pdfium/', import.meta.url), packageRoot, {recursive: true});
  const product = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  await verifyPdfiumDistribution({app, product, lock});
  const wrong = {...product, dependencies: {...product.dependencies, '@hyzyla/pdfium': '0.0.0'}};
  await assert.rejects(verifyPdfiumDistribution({app, product: wrong, lock}), /PDFIUM_PACKAGE_MISMATCH/);
  await writeFile(path.join(packageRoot, 'THIRD_PARTY_NOTICES.md'), 'synthetic missing notices');
  await assert.rejects(verifyPdfiumDistribution({app, product, lock}), /PDFIUM_CONTENT_MISMATCH: THIRD_PARTY_NOTICES/);
});

test('PDFium payload 完整通過，自洽清單漏掉 WASM 時仍拒絕', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'lpi-pdfium-payload-'));
  const source = path.join(parent, 'product');
  await mkdir(source);
  async function sample(label, omitted) {
    const expanded = path.join(parent, label), manifest = {};
    for (const file of pdfiumPayloadFiles) {
      if (file === omitted) continue;
      const bytes = await readFile(new URL('../' + file.slice('app/'.length), import.meta.url));
      const target = path.join(expanded, file);
      await mkdir(path.dirname(target), {recursive: true});
      await writeFile(target, bytes);
      manifest[file] = checksum(bytes);
    }
    await writeFile(path.join(expanded, 'payload-sha256.json'), JSON.stringify(manifest));
    return verifyExpandedPayload({source, expanded, manifest, required: pdfiumPayloadFiles});
  }
  assert.equal(await sample('full'), pdfiumPayloadFiles.length);
  await assert.rejects(sample('broken', 'app/node_modules/@hyzyla/pdfium/dist/pdfium.wasm'), /PAYLOAD_REQUIRED_FILE_MISSING/);
});
