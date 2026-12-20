// 同步在樣式表前讀取，首次繪製就使用本機偏好。儲存區不可用時仍可切換。
(() => {
  const key = 'photo-inbox.display.theme';
  const valid = value => ['light', 'dark', 'warm'].includes(value);
  const root = document.documentElement;
  let saved;
  try { saved = localStorage.getItem(key); } catch {}
  root.dataset.theme = valid(saved) ? saved : 'light';

  document.addEventListener('DOMContentLoaded', () => {
    const group = document.querySelector('.themes');
    group.querySelector('[value="' + root.dataset.theme + '"]').checked = true;
    group.addEventListener('change', ({target}) => {
      if (!target.checked || !valid(target.value)) return;
      // 避免滑過中的按鈕沿用舊底色，與新文字顏色短暫混色。
      root.classList.add('changing-theme');
      root.dataset.theme = target.value;
      requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('changing-theme')));
      try { localStorage.setItem(key, target.value); } catch {}
    });
  });
})();