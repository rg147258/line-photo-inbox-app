const outcomes = {running:'正在匯入',completed:'匯入完成',partial:'匯入有未完成項目',cancelled:'已取消匯入',interrupted:'上次匯入中斷'};
const outcome = row => row.state==='completed' && row.duplicate>0 && row.duplicate===row.total
  ? '沒有新增，照片都已經存在' : outcomes[row.state];
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function createImportView({invoke, esc, date}){
  const form = {source:'',group:'',album:'',recursive:false};
  let pendingButton = null;
  let preview = null, job = null, history = [], busy = null, offset = 0, duplicateOffset = 0, issue = '';
  let render = () => {};
  const btn = (action,text,primary=false,disabled=false) =>
    `<button type="button" data-import="${action}" ${busy===action?'aria-busy="true"':''} ${primary?'class="primary"':''} ${disabled?'disabled':''}>${text}</button>`;
  const counts = (row,planned=false) => `<dl class="import-counts">
    <div><dt>共</dt><dd>${row.total} 張</dd></div>
    <div><dt>${planned?'預計新增':'新增'}</dt><dd>${planned?row.pending:row.added}</dd></div>
    <div class="${row.duplicate===0?'zero':''}"><dt>重複</dt><dd>${row.duplicate}</dd></div>
    <div class="${row.unsupported===0?'zero':''}"><dt>不支援</dt><dd>${row.unsupported}</dd></div>
    <div class="${row.failed===0?'zero':''}"><dt>失敗</dt><dd>${row.failed}</dd></div>
    ${!planned&&(row.cancelled||row.pending)?`<div><dt>未完成</dt><dd>${row.cancelled+row.pending}</dd></div>`:''}
  </dl>`;

  function markup(groups){
    const running = job?.state === 'running';
    const issues = job ? job.failed + job.unsupported + job.cancelled + job.pending : 0;
    const finished = job && !running;
    const canRetry = finished && (job.failed || job.pending);
    const done = job ? job.total - job.pending - job.cancelled : 0;
    const progressTotal = job?.target ?? done;
    return `<section class="card import-panel">
      <h2>從本機資料夾匯入</h2>
      <p class="hint">LINE 群組相簿請先在 LINE 電腦版按「儲存全部」，再選擇存放照片的資料夾。</p>
      <fieldset ${busy||running||preview?'disabled':''}>
        <legend>來源與歸檔</legend>
        <div class="row">${btn('choose','選擇資料夾')} <span class="path import-path">${esc(form.source||'尚未選擇來源')}</span></div>
        <div class="form-grid">
          <label>群組名稱<input data-import-field="group" maxlength="50" list="import-groups" value="${esc(form.group)}" required></label>
          <datalist id="import-groups">${[...new Set(groups.map(group=>group.name).filter(Boolean))].map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
          <label>相簿名稱<input data-import-field="album" maxlength="50" value="${esc(form.album)}" required></label>
        </div>
        <label class="check"><input type="checkbox" data-import-field="recursive" ${form.recursive?'checked':''}>包含子資料夾</label>
        ${btn('scan','掃描並預覽',!preview&&!running&&!canRetry)}
      </fieldset>
      ${busy?`<p role="status">${preview?'正在開始匯入…':'正在處理…'}</p>`:''}
      ${issue?`<p class="alert" role="alert">${esc(issue)}</p>`:''}
    </section>
    ${preview?`<section class="card" id="import-preview">
      <h2>匯入預覽</h2>${counts(preview,true)}
      ${!preview.total?'<p>資料夾沒有可匯入的照片。</p>':''}
      ${preview.unsupportedReasons.length?`<ul>${preview.unsupportedReasons.map(reason=>`<li>${esc(reason)}</li>`).join('')}</ul>`:''}
      ${preview.pending?`<p>會存到 <span class="path import-path">${esc(preview.directory)}</span></p>`:''}
      <div class="row">${btn('start','匯入',true,busy||!preview.total)} ${btn('cancel','取消',false,busy)}</div>
    </section>`:''}
    ${job?`<section class="card ${running?'running':job.state==='completed'?'completed':'incomplete'}" id="import-job" tabindex="-1">
      <h2>${outcome(job)}</h2>
      ${running?`<div role="status"><label>匯入進度 ${Math.min(progressTotal,job.processed??0)}／${progressTotal}<span class="progress-track"><progress data-job="${esc(job.id)}" value="${job.processed??0}" max="${Math.max(1,progressTotal)}"></progress></span></label></div>`:''}
      ${counts(job)}
      ${job.error?`<p class="alert" role="alert">${esc(job.error)}</p>`:''}
      ${running||job.added?`<p>存放位置 <span class="path import-path">${esc(job.directory)}</span></p>`:''}
      <div class="row">${running?btn('cancel','取消匯入',false,busy):''}
      ${canRetry?btn('retry','只重試失敗的',!preview,busy):''}</div>
      ${finished&&issues?`<h3>未完成明細</h3><div class="scroll-table"><table><thead><tr><th>檔名</th><th>結果</th><th>原因</th></tr></thead>
      <tbody>${job.issues.map(row=>`<tr><td>${esc(row.name)}</td><td>${esc(row.status)}</td><td>${esc(row.reason||'匯入已取消')}</td></tr>`).join('')}</tbody></table></div>
      ${issues>30?`<div class="pager">${btn('previous','上一頁',false,!offset)}<span>第 ${Math.floor(offset/30)+1} 頁</span>${btn('next','下一頁',false,offset+30>=issues)}</div>`:''}`:''}
      ${finished&&job.duplicate?`<h3>已經存在，這次沒有複製</h3>
      <div class="scroll-table"><table><thead><tr><th>檔名</th><th>已存在的位置</th></tr></thead>
      <tbody>${job.duplicates.map(row=>`<tr><td>${esc(row.name)}</td><td>${esc(row.location||'舊紀錄未保存位置')}</td></tr>`).join('')}</tbody></table></div>
      ${job.duplicate>30?`<div class="pager">${btn('duplicatePrevious','上一頁',false,!duplicateOffset)}<span>第 ${Math.floor(duplicateOffset/30)+1} 頁</span>${btn('duplicateNext','下一頁',false,duplicateOffset+30>=job.duplicate)}</div>`:''}`:''}
    </section>`:''}
    ${history.length?`<section class="card" id="import-history"><h2>最近的匯入</h2><div class="scroll-table">
      <table><thead><tr><th>時間</th><th>群組／相簿</th><th>結果</th><th>明細</th></tr></thead><tbody>
      ${history.map(row=>`<tr><td>${date(row.started)}</td><td>${esc(row.group_name)} ／ ${esc(row.album)}</td>
        <td>${outcome(row)}<small>新增 ${row.added}・重複 ${row.duplicate}・失敗 ${row.failed}・不支援 ${row.unsupported}</small></td>
        <td><button type="button" data-import="history" ${busy==='history'&&pendingButton===String(row.id)?'aria-busy="true"':''} data-batch="${esc(row.id)}">查看</button></td></tr>`).join('')}</tbody></table></div></section>`:''}`;
  }

  async function refreshHistory(){history=await invoke('import.history');render(false,true);}
  async function scan(op, args){
    const task = await invoke(op,args);
    for (;;) {
      const result = await invoke('import.preview',{id:task.id});
      if (!result.pending) return result.value;
      await delay(150);
    }
  }

  async function watch(id,startedHere=false){
    try {
      while (job?.id===id && job.state==='running') {
        await delay(200);
        if (job?.id!==id) break;
        job = await invoke('import.status',{id,offset:0});
        render(startedHere&&job.id===id&&job.state==='completed'&&job.added>0);
      }
      await refreshHistory();
    } catch {
      issue='無法取得匯入進度，請從最近的匯入查看最新結果';
      render();
      await refreshHistory().catch(()=>{});
    }
  }

  async function act(button){
    const action=button.dataset.import;
    if(busy) return;
    issue='';
    pendingButton=button.dataset.batch;
    busy=action;render();
    try{
      if(action==='choose'){const source=await invoke('import.choose');if(source)form.source=source;}
      if(action==='scan'){job=null;preview=await scan('import.scan',form);}
      if(action==='start'){
        job=await invoke('import.start',{id:preview.id});
        preview=null;offset=duplicateOffset=0;
        void watch(job.id,true);
      }
      if(action==='cancel'){
        await invoke('import.cancel',{id:(preview??job).id});
        preview=null;
      }
      if(action==='retry'){preview=await scan('import.retry',{id:job.id});job=null;}
      if(action==='history'){offset=duplicateOffset=0;job=await invoke('import.status',{id:button.dataset.batch,offset});if(job.state==='running')void watch(job.id);}
      if(action==='previous'||action==='next'){
        offset+=action==='next'?30:-30;
        job=await invoke('import.status',{id:job.id,offset,duplicateOffset});
      }
      if(action==='duplicatePrevious'||action==='duplicateNext'){
        duplicateOffset+=action==='duplicateNext'?30:-30;
        job=await invoke('import.status',{id:job.id,offset,duplicateOffset});
      }
    }catch(error){
      issue=error.message.replace(/^Error invoking remote method '[^']+': Error: /,'');
    }finally{
      busy=null;render(action==='start'&&job?.state==='completed'&&job.added>0);
      if(action==='start')document.querySelector('#import-job')?.focus();
    }
  }
  function update(input){
    const field=input.dataset.importField;
    if(field)form[field]=input.type==='checkbox'?input.checked:input.value;
  }
  return {markup,act,update,refreshHistory,setRender(callback){render=callback;}};
}
