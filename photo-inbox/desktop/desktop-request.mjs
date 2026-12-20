import path from 'node:path';
import {fileURLToPath} from 'node:url';

// 後台只需要這五張圖，其他素材（含手機選單）不對渲染器開放。
export const desktopImages = Object.freeze([
  'app.png', '手持手機.webp', '角色.webp', '花朵.webp', '枝葉.webp'
]);
const allowed = new Set(desktopImages.map(name => path.resolve(import.meta.dirname, '../assets', name)));

export function allowsDesktopRequest(url) {
  try {
    const file = fileURLToPath(url);
    return path.dirname(file) === import.meta.dirname || allowed.has(file);
  } catch {
    return false;
  }
}
