export function drawingMenuHint(menu, esc, button) {
  const reason = menu?.state === 'failed' || menu?.state === 'disabled' || menu?.stage === 'credentials';
  return `<div id="drawing-menu-hint">${menu?.needsRebuild ? `<p class="alert" role="status">選單還沒更新，請按『重新建立圖文選單』</p>
    ${reason && menu.reason ? `<p class="hint">${esc(menu.reason)}</p>` : ''}
    <div class="row">${button('重新建立圖文選單','richMenu.rebuild')}</div>` : ''}</div>`;
}

export function drawingSettings(state, esc, date, button, menu) {
  if (!state) return '';
  const files = (title, items, hint = '') => items.length ? `<details><summary>${title} ${items.length} 個</summary>${hint ? `<p class="hint">${hint}</p>` : ''}<ul>${items.map(file => `<li class="path">${esc(file)}</li>`).join('')}</ul></details>` : `<p class="hint">${title} 0 個</p>`;
  return `<section id="drawing-settings" class="card"><h2>圖面查詢</h2>
    <p class="hint">拿到連結的人不用登入就能開，轉傳後外部人員也能看。連結最長 24 小時。</p>
    <div class="row"><strong>${state.enabled ? '已開啟' : '已關閉'}</strong>${button(state.enabled ? '關閉圖面查詢' : '開啟圖面查詢','drawing.toggle',state.enabled ? '' : 'primary')}</div>
    ${drawingMenuHint(menu, esc, button)}
    <p class="path">${esc(state.folder || '預設位置為 Windows「文件」下的 LINE圖說資料')}</p>
    <div class="row">${button('選擇圖說資料夾','drawing.choose')}</div>
    ${state.oneDrive ? '<p class="alert">這個位置會同步到 OneDrive，圖說會上傳雲端。</p>' : ''}
    ${state.enabled ? `<p class="hint">管理者放入 PDF 後按「重新掃描」。在使用者核准頁指定案場，使用者即可在 LINE 一對一按「查圖面」或輸入「查圖面」。</p>
    <label>案場名稱 <input id="drawing-site-name" maxlength="80" placeholder="例如 雲杉示範工地"></label>
    <div class="row">${button('新增案場','drawing.add')}${button(state.scanning ? '正在掃描…' : '重新掃描','drawing.scan')}</div>
    <p class="hint">${state.scannedAt === null ? '尚未完成掃描' : `上次掃描 ${esc(date(state.scannedAt))}，共 ${state.sites.length} 個案場`}</p>
    <p class="hint">略過 ${state.skipped} 個檔案或連結</p>
    ${files('未辨識', state.unidentified)}${files('放錯位置', state.misplaced, '請將 PDF 移到「案場／圖類」資料夾內。')}` : ''}
    ${state.error ? `<p class="alert" role="alert">${esc(state.error)}</p>` : ''}</section>`;
}

export function drawingGrants(user, state, esc, button) {
  if (!state?.enabled || user.state !== 'approved') return '';
  const selected = new Set(user.drawingSites.map(site => site.site));
  const stale = user.drawingSites.filter(grant => !state.sites.some(site => site.id === grant.site));
  return `<fieldset><legend>可查案場</legend>
    ${state.sites.map(site => `<label class="check"><input type="checkbox" value="${esc(site.id)}" data-drawing-site ${selected.has(site.id) ? 'checked' : ''}>${esc(site.name)}</label>`).join('') || '<small>完成掃描後即可指定。</small>'}
    ${stale.length ? `<p class="alert">這些案場已改名或移除，請重新指定。${stale.map(site => esc(site.name)).join('、')}</p>` : ''}
    ${state.sites.length || stale.length ? button('儲存案場權限','drawing.grant') : ''}</fieldset>`;
}
