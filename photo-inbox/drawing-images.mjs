import {createCanvas, ImageData} from '@napi-rs/canvas';
import {installedChineseFonts, watermarkFont} from './watermark-font.mjs';
import {drawingCountLabel, openDrawing} from './drawing-catalog.mjs';

export const originalImageLimit = 10 * 1024 ** 2;
export const previewImageLimit = 1024 ** 2;
const drawingCacheLimit = 500 * 1024 ** 2;
const indexLimit = Math.floor(drawingCacheLimit / 2);
const maxPdfPreviewBytes = 128 * 1024 ** 2;

async function fontFor(preferred, content) {
  if (preferred) {
    try { return {...await watermarkFont(preferred, false, content), family: preferred}; }
    catch { /* Look for another installed face with coverage. */ }
  }
  for (const family of await installedChineseFonts()) {
    if (family === preferred) continue;
    try { return {...await watermarkFont(family, false, content), family}; }
    catch { /* Try another installed face that covers these characters. */ }
  }
  throw Error('圖面索引需要可顯示圖名的已安裝字型');
}

async function indexBoldFont(family, content) {
  try {
    const face = await watermarkFont(family, true, content);
    if (face.isBold || face.font.variationAxes?.wght?.max >= 700) return face.rendererFamily;
  } catch { /* Use the verified regular face if bold cannot be loaded or lacks glyphs. */ }
}

function fit(ctx, family, value, maxWidth, size, minimum = size, bold = false) {
  let fontSize = size;
  for (; fontSize >= minimum; fontSize--) {
    ctx.font = (bold ? 'bold ' : '') + fontSize + 'px "' + family + '"';
    if (ctx.measureText(value).width <= maxWidth) return value;
  }
  const chars = Array.from(value);
  let low = 0, high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (ctx.measureText(chars.slice(0, middle).join('') + '…').width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return chars.slice(0, low).join('') + '…';
}

async function jpeg(canvas, limit) {
  let image = canvas;
  for (let resize = 0; resize < 6; resize++) {
    for (const quality of [89, 82, 72, 60, 45]) {
      const bytes = await image.encode('jpeg', {quality});
      if (bytes.length <= limit) return bytes;
    }
    image = resized(image, Math.max(1, Math.floor(Math.max(image.width, image.height) * 0.8)));
  }
  throw Error('圖面圖片超過大小上限');
}

function resized(image, longEdge) {
  const scale = Math.min(1, longEdge / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const canvas = createCanvas(Math.max(1, Math.floor(image.width * scale)), Math.max(1, Math.floor(image.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function indexImage({title, rows, count, updated, page, pages, preferred}) {
  const legend = '橘點＝近 30 天有新圖　×2＝同日同圖號有 2 個檔　請打圖號或圖名';
  const subtitle = '第 ' + page + '／' + pages + ' 張　' + count + '　最近更新 ' + updated;
  const headings = title + '未辨識…' + rows.map(row => row.number + row.name).join('');
  const face = await fontFor(preferred, headings + subtitle + legend);
  const family = face.rendererFamily, boldFamily = await indexBoldFont(face.family, headings);
  const height = Math.ceil(rows.length / 2), yStart = 176, rowHeight = 58;
  const canvas = createCanvas(1440, yStart + height * rowHeight + 104);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c9d9e9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#f5f8fc';
  ctx.beginPath();
  ctx.roundRect(14, 14, 1412, canvas.height - 28, 24);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = '#15558c';
  ctx.fillRect(14, 14, 1412, 142);
  ctx.restore();
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fit(ctx, boldFamily ?? family, title, 1320, 57, 38, Boolean(boldFamily)), 49, 65);
  ctx.fillText(fit(ctx, family, subtitle, 1320, 30), 49, 122);
  ctx.fillStyle = '#c9d9e9';
  ctx.fillRect(719, yStart, 2, height * rowHeight);
  for (const [i, row] of rows.entries()) {
    const column = Math.floor(i / height), line = i % height;
    const x = 28 + column * 706, y = yStart + line * rowHeight;
    if (line % 2 === 0) {
      ctx.fillStyle = '#e5eef8';
      ctx.fillRect(x, y, 677, rowHeight);
    }
    const middle = y + rowHeight / 2;
    if (row.recent) {
      ctx.fillStyle = '#cc5e00';
      ctx.beginPath();
      ctx.arc(x + 15, middle, 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#123f6b';
    const number = fit(ctx, boldFamily ?? family, row.number || '未辨識', 270, 34, 22, Boolean(boldFamily));
    ctx.fillText(number, x + 32, middle);
    const offset = Math.max(157, ctx.measureText(number).width + 48);
    const tail = row.files.length > 1 ? ' ×' + row.files.length : '';
    ctx.font = '28px "' + family + '"';
    const tailWidth = ctx.measureText(tail).width;
    ctx.fillStyle = '#1e2d3c';
    const name = fit(ctx, boldFamily ?? family, row.name, 653 - offset - tailWidth, 33, 22, Boolean(boldFamily));
    ctx.fillText(name, x + offset, middle);
    const nameWidth = ctx.measureText(name).width;
    ctx.fillStyle = '#9b4800';
    ctx.font = '28px "' + family + '"';
    ctx.fillText(tail, x + offset + nameWidth, middle);
  }
  ctx.fillStyle = '#123f6b';
  ctx.fillText(fit(ctx, family, legend, 1320, 28), 49, canvas.height - 55);
  return {original: await jpeg(canvas, originalImageLimit), preview: await jpeg(resized(canvas, 1024), previewImageLimit)};
}

export async function buildDrawingIndexes(catalog, preferred) {
  const images = [];
  let total = 0;
  for (const site of catalog.sites) {
    for (const type of site.categories) {
      type.pages = Math.ceil(type.rows.length / 60);
      const count = drawingCountLabel(type, '　');
      for (let page = 0; page < type.pages; page++) {
        const image = await indexImage({
          title: site.name + '｜' + type.name + ' 索引表', rows: type.rows.slice(page * 60, page * 60 + 60),
          count, updated: type.updated, page: page + 1, pages: type.pages, preferred
        });
        total += image.original.length + image.preview.length;
        if (total > indexLimit) throw Error('圖面索引圖片超過暫存上限');
        images.push({key: type.id + ':' + page, ...image});
      }
    }
  }
  return {catalog, images, total};
}

function textRotation(page) {
  // The pinned PDFium wrapper exposes the WASM page internally but has no public
  // glyph-angle API. Treat a missing API, short sample, or mixed direction as unknown.
  const module = page.module;
  if (!module?._FPDFText_GetCharAngle || !Number.isInteger(page.pageIdx)) return 0;
  const text = module._FPDFText_LoadPage(page.pageIdx);
  if (!text) return 0;
  try {
    const count = module._FPDFText_CountChars(text);
    const step = Math.max(1, Math.ceil(count / 1200)), counts = [0, 0, 0, 0];
    let samples = 0;
    for (let i = 0; i < count; i += step) {
      const cp = module._FPDFText_GetUnicode(text, i);
      if (cp <= 0 || cp > 0x10ffff || !/[\p{L}\p{N}]/u.test(String.fromCodePoint(cp))) continue;
      samples++;
      const angle = module._FPDFText_GetCharAngle(text, i) * 2 / Math.PI;
      const nearest = Math.round(angle);
      if (angle >= 0 && Math.abs(angle - nearest) < 0.08) counts[nearest % 4]++;
    }
    const most = Math.max(...counts);
    if (most < 12 || most / samples < 0.85) return 0;
    const pageQuarter = module._FPDFPage_GetRotation(page.pageIdx);
    return ((8 - counts.indexOf(most) - pageQuarter) % 4) * Math.PI / 2;
  } finally {
    module._FPDFText_ClosePage(text);
  }
}

export async function renderDrawingPreview({root, file, name, timestamp, preferred}) {
  const {handle, size} = await openDrawing(root, file);
  let bytes;
  try {
    if (size > maxPdfPreviewBytes) return null;
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  const {PDFiumLibrary} = await import('@hyzyla/pdfium');
  const pdfium = await PDFiumLibrary.init();
  let document;
  try {
    document = await pdfium.loadDocument(bytes);
    const pages = document.getPageCount(), page = document.getPage(0);
    const {originalWidth, originalHeight} = page.getOriginalSize();
    const longEdge = Math.max(originalWidth, originalHeight);
    if (!(longEdge > 0 && originalWidth > 0 && originalHeight > 0)) return null;
    const {width, height, data} = await page.render({
      width: Math.max(1, Math.round(4096 * originalWidth / longEdge)),
      height: Math.max(1, Math.round(4096 * originalHeight / longEdge))
    });
    const source = createCanvas(width, height);
    source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height), 0, 0);
    const rotation = textRotation(page);
    const swap = Math.abs(Math.sin(rotation)) > 0.5;
    const canvas = rotation ? createCanvas(swap ? height : width, swap ? width : height) : source;
    const ctx = canvas.getContext('2d');
    if (rotation) {
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(rotation);
      ctx.drawImage(source, -width / 2, -height / 2);
      ctx.restore();
    }
    const stamp = name + '｜' + timestamp;
    const {rendererFamily: family} = await fontFor(preferred, stamp + '…');
    const size = Math.max(12, Math.min(42, Math.floor(canvas.height / 40)));
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    const label = fit(ctx, family, stamp, canvas.width * 0.68, size, 12);
    const margin = Math.ceil(size * 0.55);
    const labelWidth = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.fillRect(canvas.width - labelWidth - margin * 3, canvas.height - size - margin * 3, labelWidth + margin * 2, size + margin * 2);
    ctx.fillStyle = 'rgba(30,45,60,0.55)';
    ctx.fillText(label, canvas.width - margin * 2, canvas.height - margin * 2);
    return {original: await jpeg(canvas, originalImageLimit), preview: await jpeg(resized(canvas, 1024), previewImageLimit), pages, rotation};
  } finally {
    document?.destroy();
    pdfium.destroy();
  }
}
