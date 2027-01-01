import {ask,setupAppearance} from './appearance-ui.mjs';
import {reportButton,showIssueReport} from './report-view.mjs';
import {autoStartStatusHint} from './auto-start-view.mjs';
import {connectionSeverity} from './summary.mjs';
import {quotaWarning} from './quota-warning.mjs';
import {createImportView} from './import-view.mjs';
import {createReleaseView} from './release-view.mjs';
import {drawingSettings,drawingGrants,drawingMenuHint} from './drawing-view.mjs';
const api=window.photoInbox,$=s=>document.querySelector(s),copy=v=>structuredClone(v);
await setupAppearance(api);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let data,page='首頁',draft,orientation='landscape',previewTimer,previewSeq=0,dragId,settingsDraft,dirty=false,actionBusy=false,receiptLoadSeq=0,receiptData={rows:[],page:1,pages:1,total:0,pageSize:10},receiptFilters={scope:'',day:'',kind:'',result:''};
const pages=['首頁','收件瀏覽','使用者核准','群組管理','全體設定','浮水印設計器','使用說明／關於','匯入照片'];
const stateNames={pending:'待核准',approved:'已核准',disabled:'停用',saved:'已存檔',failed:'存檔失敗',watermark_failed:'浮水印失敗',rejected:'已拒收',ignored:'已忽略',processing:'處理中',done:'完成',sent:'已回覆',not_attempted:'未嘗試回覆',not_joined:'未加入',missing_token:'無可用 Reply',expired:'Reply 已逾時',image_unavailable:'圖片沒有回傳 LINE；檔案已存電腦',PUBLIC_IMAGE_TOO_LARGE:'圖片太大，沒有回傳 LINE；檔案已存電腦',PUBLIC_IMAGE_PREVIEW_TOO_LARGE:'預覽圖太大，沒有回傳 LINE；檔案已存電腦',PUBLIC_BASE_URL_INVALID:'LINE 圖片連結尚未就緒；檔案已存電腦',PUBLIC_IMAGE_NOT_READY:'浮水印檔案尚未就緒，沒有回傳 LINE；檔案已存電腦',PUBLIC_IMAGE_FORMAT_UNSUPPORTED:'圖片格式無法回傳 LINE；檔案已存電腦',PUBLIC_IMAGE_PROCESSING_FAILED:'LINE 回傳圖片處理失敗；檔案已存電腦',PUBLIC_IMAGE_STAGING_UNAVAILABLE:'LINE 回傳圖片暫存區無法使用；檔案已存電腦',PUBLIC_IMAGE_CLEANUP_FAILED:'LINE 回傳圖片暫存清理失敗；檔案已存電腦',IMAGE_PUBLISHER_UNAVAILABLE:'LINE 圖片回傳服務尚未就緒；檔案已存電腦'};
Object.assign(stateNames,{IMAGE_PIXEL_LIMIT:'照片像素過大，未存檔'});
const name=v=>stateNames[v]||v||'未載',date=v=>v?new Date(v).toLocaleString('zh-TW',{hour12:false}):'尚無資料';
const badge=(text,warn=false,failed=false)=>`<span class="pill ${failed?'error':warn?'warn':''}">${esc(text)}</span>`;
const connectionErrors={TUNNEL_START_FAILED:'對外通道無法啟動，正在自動重試。',TUNNEL_EXITED:'對外通道已中斷，正在自動重試。',TUNNEL_START_TIMEOUT:'對外通道啟動逾時，正在自動重試。',WEBHOOK_URL_UNAVAILABLE:'對外通道還沒接上，正在自動重試。',LINE_HTTP_401:'收件網址設定需要處理，請核對 LINE 憑證。',LINE_HTTP_403:'收件網址設定需要處理，請核對 LINE 憑證與權限。',LINE_CREDENTIAL_MISSING:'收件網址設定需要處理，請先輸入 LINE 憑證。',ACCOUNT:'收件網址設定需要處理，請核對 LINE 帳號。',WEBHOOK_OCCUPIED:'收件網址設定需要處理，這個 LINE 帳號已設有其他收件網址。'};
function tunnelName(connection){if(connection.tunnel==='running')return '執行中';if(connection.tunnel==='starting')return '連線中';if(connection.tunnel==='retrying')return `重試中（第 ${connection.retryAttempt} 次，下次 ${date(connection.retryAt)}）`;if(connection.tunnel==='disabled')return '已停用';return '未啟動';}
function webhookRetryTime(connection){return `第 ${connection.webhookRetryAttempt} 次，下次 ${new Date(connection.webhookRetryAt).toLocaleTimeString('zh-TW',{hour12:false})}`;}
function connectionExplanation(connection){
 if(connection.webhookRetryAttempt)return `收件網址還沒確認，會自動再試（${webhookRetryTime(connection)}）。`;
 return connectionErrors[connection.error]||'收件網址設定需要處理，請依錯誤代碼檢查。';
}
function connectionError(connection){if(!connection.error)return '';return `<p class="alert${connection.webhookRetryAttempt?'':' critical'}">Webhook 錯誤代碼：${esc(connection.error)}。${esc(connectionExplanation(connection))}</p>`;}
function webhookStatus(connection){
 const labels={configured:'已設定',updating:'設定中',reconnecting:'正在重新連線',failed:'需要處理'};
 const waiting=connection.webhookRetryAttempt,label=waiting?`等待自動重試（${webhookRetryTime(connection)}）`:labels[connection.webhook]||'未設定';
 return `<div class="status-row">Webhook ${badge(label,connection.webhook!=='configured',!waiting&&(!!connection.error||connection.webhook==='unreachable'))}</div>${connectionError(connection)}`;
}
// 動畫只由使用者動作觸發。切換配色和定時查詢不經過這裡。
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
const effects=new Set();
function play(element,frames,duration){
 if(!element||reduceMotion.matches||document.hidden)return;
 const effect=element.animate(frames,{duration,easing:'ease-out'});
 effects.add(effect);
 effect.onfinish=effect.oncancel=()=>effects.delete(effect);
}
function syncMotion(){
 document.documentElement.classList.toggle('background',document.hidden);
 if(document.hidden||reduceMotion.matches)for(const effect of effects)effect.cancel();
}
document.addEventListener('visibilitychange',syncMotion);
reduceMotion.addEventListener('change',syncMotion);
syncMotion();
$('header').insertAdjacentHTML('beforeend','<span class="petal" aria-hidden="true"></span>');

function notice(text,error=false,success=false){
 const box=$('#notice');
 box.getAnimations().forEach(effect=>effect.cancel());
 box.textContent=text;
 box.className=error?'error':'';
 if(success&&!error)play(box,{opacity:[.9,1]},150);
 if(error)play(box,{boxShadow:['inset 0 0 0 2px transparent','inset 0 0 0 2px currentColor']},140);
}
async function runButton(button,action){
 if(button.ariaBusy==='true')return;
 button.ariaBusy='true';
 try{await action();}catch{/* invoke 已顯示原錯誤 */}
 finally{button.removeAttribute('aria-busy');}
}
async function invoke(op,p){try{return await api.invoke(op,p);}catch(e){notice(e.message.replace(/^Error invoking remote method '[^']+': Error: /,''),true);throw e;}}
function button(text,action,cls=''){return `<button type="button" data-action="${action}" class="${cls}">${text}</button>`;}
function input(label,key,value,type='text',attrs=''){return `<label>${label}<input type="${type}" data-key="${key}" value="${esc(value)}" ${attrs}></label>`;}
function check(label,key,value){return `<label class="check"><input type="checkbox" data-key="${key}" ${value?'checked':''}>${label}</label>`;}
function select(label,key,value,options){return `<label>${label}<select data-key="${key}">${options.map(o=>{const [v,l]=Array.isArray(o)?o:[o,o];return `<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(l)}</option>`;}).join('')}</select></label>`;}
function set(obj,key,value){const parts=key.split('.');const last=parts.pop();for(const p of parts)obj=obj[p];obj[last]=value;}
async function loadReceipts(nextPage=receiptData.page){const seq=++receiptLoadSeq,next=await invoke('receipts.list',{...receiptFilters,page:nextPage,pageSize:10});if(seq!==receiptLoadSeq)return false;receiptData=next;return true;}
const importView=createImportView({invoke,esc,date});
const releaseView=createReleaseView({invoke,updateSummary:()=>{if(data)updateSummaryBanner();}});
api.onReleaseUpdate?.(value=>releaseView.receive(value));
importView.setRender((complete=false,historyOnly=false)=>{
 if(historyOnly&&page==='匯入照片'&&$('.import-panel')){
  // 只替換歷史區，避免完成後的第二次回傳打斷慶祝或重設輸入焦點。
  const fragment=document.createElement('template');
  fragment.innerHTML=importView.markup(data.groups);
  const next=fragment.content.querySelector('#import-history');
  const old=$('#import-history');
  if(!next)old?.remove();
  else if(old)old.replaceWith(next);
  else $('#content').append(next);
  return;
 }
 if(page!=='匯入照片')return;
 const previous=$('#import-job progress');
 render();
 const progress=$('#import-job progress');
 if(previous&&progress&&previous.dataset.job===progress.dataset.job&&progress.position>previous.position){
  play(progress,{transform:['scaleX('+previous.position/progress.position+')','scaleX(1)']},170);
 }
 if(complete)celebrate();
});

function celebrate(){
 const title=$('#import-job.completed h2');
 if(!title||document.hidden||reduceMotion.matches)return;
 play(title,{opacity:[.92,1]},160);
 const spray=document.createElement('span');
 spray.className='spray';
 spray.ariaHidden='true';
 title.append(spray);
 for(const [x,y] of [[-28,-18],[-12,-30],[9,-26],[26,-16],[32,4],[-30,6]]){
  const petal=document.createElement('i');
  spray.append(petal);
  play(petal,[{opacity:0},{opacity:1,offset:.2},{opacity:0,transform:'translate('+x+'px,'+y+'px) rotate(125deg)'}],760);
 }
}
async function reload(){data=await invoke('state');releaseView.initialize(data.release);if(page==='收件瀏覽')await loadReceipts();render();}
async function navigate(next){
 const changed=page!==next;
 if(dirty&&!await ask('尚有未儲存的變更，確定離開？'))return;dirty=false;page=next;notice('');if(page==='浮水印設計器')draft=copy(data.templates.find(t=>t.id===data.global.defaultTemplateId));if(page==='收件瀏覽')await loadReceipts(1);if(page!==next)return;if(page==='匯入照片')void importView.refreshHistory().catch(()=>{});render();window.scrollTo(0,0);
 if(changed){
  const float=$('header').getAnimations().find(a=>a.animationName==='drift');
  if(float?.playState==='finished'&&!document.hidden)float.play();
  play($('#title'),{opacity:[.9,1]},140);
  for(const card of document.querySelectorAll('#content > .card:not(:has(.alert,.error,.warn,[role=alert],table,#update-status)):not(.incomplete)')){
   play(card,{opacity:[.92,1]},140);
  }
 }
}
$('#nav').innerHTML=pages.map((p,i)=>`<button data-page="${p}"><span class="badge-num">0${i+1}</span>${p}</button>`).join('');
$('#nav').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)void runButton(b,()=>navigate(b.dataset.page));});
$('#refresh').onclick=({currentTarget})=>runButton(currentTarget,async()=>{if(dirty&&!await ask('重新整理會放棄未儲存的變更，確定？'))return;dirty=false;draft=null;return reload();});
function render(){
 const content=$('#content');
 const samePage=$('#title').textContent===page;
 const active=document.activeElement;
 const restore=samePage&&content.contains(active)&&active.matches('button,input,select,#import-job');
 const y=window.scrollY;
 const empty=samePage&&$('.empty')?.getAnimations().find(a=>a.animationName==='drift')?.currentTime;
 $('#title').textContent=page;$('#eyebrow').textContent=page==='浮水印設計器'?'樣板與照片預覽':'管理總覽';
 document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));
 const functions={'首頁':home,'收件瀏覽':receipts,'使用者核准':users,'群組管理':groups,'全體設定':settings,'浮水印設計器':designer,'使用說明／關於':about,'匯入照片':()=>importView.markup(data.groups)};
 $('#content').innerHTML='<div id="destination-status">'+destinationStatus()+((page==='首頁'||page==='全體設定')?button('重新檢查','destination.recheck'):'')+'</div>'+functions[page]();
 if(page==='全體設定'){
  $('#content').insertAdjacentHTML('afterbegin','<section class="card"><h2>外觀</h2><button id="open-appearance">管理我的外觀</button> <small>離線配色、圖片與按鈕名稱，最多五組</small></section>');
  $('#open-appearance').onclick=e=>{e.stopPropagation();$('#appearance-name').click();};
 }
 if(page==='全體設定')document.querySelector('[data-action="folder.choose"]').insertAdjacentHTML('afterend',' '+button('開啟檔案位置','destination.open'));
 if(empty!==false&&empty!=null&&$('.empty')){
  const replacement=$('.empty').getAnimations().find(a=>a.animationName==='drift');
  if(replacement)replacement.currentTime=empty;
 }
 releaseView.render();
 if(restore){
  const replacement=[...content.querySelectorAll(active.localName)].find(el=>
   el.id===active.id&&JSON.stringify(el.dataset)===JSON.stringify(active.dataset)&&
   (el.id||Object.keys(el.dataset).length));
  replacement?.focus({preventScroll:true});
 }
 if(samePage&&y)window.scrollTo(0,y);
 const header=$('header');
 header.classList.toggle('compact',['全體設定','使用者核准','浮水印設計器'].includes(page));
 header.classList.toggle('about',page==='使用說明／關於');
 updateSummaryBanner();
 if(page==='浮水印設計器')schedulePreview();
}
function updateSummaryBanner(){
 // 保留詳細警示與按鈕順序，短視窗也能先看到異常。
 const s=data.status, problems=[];
 if(s.receiving.paused)problems.push('暫停存檔');
 if(s.quota.blocked)problems.push('暫存已滿');
 else if(quotaWarning(s.quota))problems.push('暫存空間快滿');
 if(s.storage.warning)problems.push('請檢查存檔空間');
 if(!s.running)problems.push(data.loginMode?'登入收件尚未啟動':'背景服務未啟動');
 const severity=connectionSeverity(s);
 // 收件網址正在設定或等待自動重試，不需要使用者動手。
 const settingWebhook=s.running&&s.connection.tunnel==='running'&&s.connection.credentials!=='rejected'&&(s.connection.webhookRetryAttempt||s.connection.webhook==='updating');
 if(settingWebhook)problems.push(s.connection.webhookRetryAttempt?'收件網址還沒確認，會自動再試':'正在設定收件網址，請稍候');
 else if(severity==='critical' && s.running){
  if(s.connection.credentials==='rejected')problems.push('LINE 憑證被拒，請檢查憑證');
  else if(s.connection.tunnel==='retrying')problems.push('通道中斷，正在重試');
  else problems.push('請檢查連線');
 }else if(severity==='warn')problems.push(s.connection.tunnel==='starting'?'連線中，請稍候':'請檢查連線');
 if(data.autoStart?.error)problems.push('登入啟動狀態異常');
 if(releaseView.failed()||data.update?.result?.status==='failed'||(data.release&&data.update?.result?.status==='rolled_back'))problems.push('上次更新失敗');
 if(s.richMenu?.state!=='ready')problems.push('圖文選單未建立');
 if(data.errorCount)problems.push('錯誤 '+data.errorCount+' 筆');
 if($('#import-job.incomplete'))problems.push('匯入未完成');
 if($('.import-panel .alert'))problems.push('匯入異常');
 const summary=$('#summary');
 const critical=(severity==='critical'&&!settingWebhook)||s.receiving.paused||s.quota.blocked||data.errorCount||$('#import-job.incomplete');
 summary.className=problems.length?(critical?'critical':'warn'):'normal';
 const waiting=(settingWebhook||severity==='warn'&&s.connection.tunnel==='starting')&&problems.length===1;
 const text=problems.length?(waiting?'':'需要處理｜')+problems.join('、'):page==='首頁'?'收件服務正常':'';
 if($('#summary').textContent!==text)$('#summary').textContent=text;
}
function metricTime(value){
 if(!value)return date(value);
 return '<time>'+date(value).split(' ').map(part=>'<span>'+esc(part)+'</span>').join(' ')+'</time>';
}
function home(){const s=data.status,space=s.storage,errors=data.recentErrors,quotaNotice=quotaWarning(s.quota);return `
 <section id="release-panel" class="card" hidden></section>
 ${richMenuStatus(s.richMenu)}
 <div class="cards"><section class="card"><div class="metric-label">最後收到資料</div><div class="metric-value">${metricTime(s.lastReceived)}</div><small>最後成功存檔：${date(s.lastSaved)}</small></section><section class="card"><div class="metric-label">目的地剩餘空間</div><div class="metric-value">${space.available===null?'無法讀取':(space.available/1024**3).toFixed(1)+' GB'}</div>${badge(space.warning?'空間需注意':'空間充足',space.warning)}<small>低於 10 GB 或 10% 即告警</small>${space.warning?'<div class="alert">收件目的地空間不足或無法讀取，請檢查磁碟及存取權限。</div>':''}</section><section class="card"><div class="metric-label">需要查看的錯誤</div><div class="metric-value">${data.errorCount}<span class="hint"> 筆</span></div>${button('匯出錯誤紀錄','errors.export')}<small>匯出不含照片或訊息內容。</small></section></div>
 <div class="grid2"><section class="card"><h2>連線與執行狀態</h2>${data.loginMode?'<p>登入後收件 · 關視窗仍收件，登出、結束程式或睡眠會停止。</p>'+(!data.credentials.stored?'<p>請先到「全體設定」輸入專用帳號憑證。</p>':'')+esc(data.credentials.paused?'已停用收件，請核對原網址。':data.credentials.problem):data.update?.installed?'<p>開機就收件 · 登出仍可收件，睡眠會中斷。</p>':''}<div class="status-row">背景收件服務 ${badge(s.receiving.paused?'已暫停（存檔位置）':s.running?'執行中':'未啟動',false,s.receiving.paused||!s.running)}</div><div class="status-row">Quick Tunnel ${badge(tunnelName(s.connection),s.connection.tunnel==='starting',!['running','starting'].includes(s.connection.tunnel))}</div><div class="status-row">LINE 憑證 ${badge(s.connection.credentials==='accepted'?'已核對':'未連線',s.connection.credentials!=='accepted',s.connection.credentials==='rejected')}</div>${webhookStatus(s.connection)}${button('重新設定 Webhook','webhook.reconfigure')}<p class="hint">${data.loginMode?'登入版與後台一起運作。關閉視窗只會縮到通知區。':'本機後台已開啟。關閉視窗會收至通知區，不會停止獨立背景服務。'}</p></section><section class="card"><h2>目前收件設定</h2><div class="status-row">拍照模式 <b>${data.global.mode.minutes==='next'?'只算下一張':data.global.mode.minutes+' 分鐘'}／${data.global.mode.count??'不限'} 張</b></div><div class="status-row">全體預設 <b>${esc(data.templates.find(t=>t.id===data.global.defaultTemplateId)?.name)}</b></div><p class="hint">本機暫存 ${(s.quota.used/1024**2).toFixed(1)} MB／1 GB</p>${quotaNotice?`<div class="alert ${quotaNotice.level}">${esc(quotaNotice.text)}</div>`:''}</section></div>
 <section class="card"><div class="row between"><h2>版本 ${esc(data.version)}</h2><div class="row">${button("檢查更新","update.check")} ${data.loginMode?"":" "+button("更新","update.install")}</div></div><p id="update-status" class="hint">${data.loginMode?(data.release?"登入版正式更新由 GitHub 提供。":"新版查詢未啟用"):data.update?.installed?"更新來源："+esc(data.update.source||"管理者事先核定並限制權限的本機更新包")+"。":"開發預覽版未安裝。"} ${updateSummary()}</p></section><section class="card"><div class="row between"><h2>最近錯誤</h2><div class="row">${reportButton(data.reportIssueEnabled)} ${button('查看全部收件','go.receipts')}</div></div><small>匯出包含錯誤／狀態代碼、時間、版本及匿名識別，不含照片或訊息內容；無法辨識的原文以「其他錯誤」取代。</small>${errors.length?`<table><thead><tr><th>收到時間</th><th>存檔狀態</th><th>錯誤／回覆</th></tr></thead><tbody>${errors.map(r=>`<tr><td>${date(r.received)}</td><td>${name(r.status)}</td><td>${esc(r.error||name(r.reply_status))}</td></tr>`).join('')}</tbody></table>`:'<div class="empty">目前沒有錯誤紀錄</div>'}</section>`;}
function selected(value,current){return value===current?' selected':'';}
function receipts(){return `<section class="card"><div class="toolbar"><select class="filter" id="scope"><option value=""${selected('',receiptFilters.scope)}>全部來源</option><option value="group"${selected('group',receiptFilters.scope)}>群組</option><option value="user"${selected('user',receiptFilters.scope)}>一對一</option><option value="manual"${selected('manual',receiptFilters.scope)}>手動匯入</option></select><input class="filter" type="date" id="receipt-date" aria-label="收到或匯入日期" value="${esc(receiptFilters.day)}"><select class="filter" id="kind"><option value=""${selected('',receiptFilters.kind)}>全部類型</option>${['text','image','file','video'].map((v,i)=>`<option value="${v}"${selected(v,receiptFilters.kind)}>${['文字','照片','檔案','影片'][i]}</option>`).join('')}</select><select class="filter" id="result"><option value=""${selected('',receiptFilters.result)}>全部狀態</option><option value="saved"${selected('saved',receiptFilters.result)}>成功</option><option value="failed"${selected('failed',receiptFilters.result)}>失敗</option></select></div><div class="scroll-table"><table><thead><tr><th>收到／匯入時間與來源</th><th>類型／存檔</th><th>原圖／原件</th><th>浮水印</th><th>Reply／錯誤</th></tr></thead><tbody id="receipts-body">${receiptRows(receiptData.rows)}</tbody></table></div><div class="pager"><button type="button" data-receipt-page="${receiptData.page-1}" ${receiptData.page<=1?'disabled':''}>上一頁</button><strong>第 ${receiptData.page}／${receiptData.pages} 頁</strong><span>共 ${receiptData.total} 件</span><button type="button" data-receipt-page="${receiptData.page+1}" ${receiptData.page>=receiptData.pages?'disabled':''}>下一頁</button></div></section>`;}
function receiptRows(rows){return rows.map(r=>`<tr${r.kind==='image'?' class="photo-row"':''}><td>${r.scope==='manual'?`匯入時間 ${date(r.imported_at)}<small>手動匯入 · ${esc(r.group_name)} ／ ${esc(r.album)}</small>`:`${date(r.received)}<small>${r.scope==='group'?'群組':'一對一'} · ${esc(data.users.find(u=>u.id===r.source)?.name||data.groups.find(g=>g.id===r.source)?.name||r.source)}</small>`}</td><td>${esc(r.kind)}<br>${badge(name(r.status),r.status==='processing',!!r.error||['failed','watermark_failed'].includes(r.status))}</td><td><div class="path">${esc(r.original_path||'未保存')}</div>${r.original_path?`<div class="row"><button data-open="${esc(r.id)}" data-variant="original_path">開啟原件</button> <button data-location="${esc(r.id)}" data-variant="original_path">開啟檔案位置</button></div>`:''}</td><td><div class="path">${esc(r.watermark_path||'未產生')}</div>${r.watermark_path&&r.status==='saved'?`<button data-open="${esc(r.id)}" data-variant="watermark_path">開啟浮水印</button>`:''}</td><td>${r.scope==='manual'?'—':esc(name(r.reply_status))}<small>${esc(r.error||r.reason||'').replaceAll('_','_<wbr>')}</small>${r.destination_reason?`<small>原位置格式不合格，${r.original_path?'已改存到':'改存待補存：'} ${esc(r.destination_actual)}</small>`:''}${r.retryable?'<small>可重試；目前僅查看，不自動發送 LINE</small>':''}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">沒有符合條件的收件</td></tr>';}
document.addEventListener('change',e=>{
 if(e.target.matches('.name-mode'))e.target.closest('tr').querySelector('.user-name').readOnly=e.target.value==='line';
});
function users(){return `<section class="card"><h2>使用者核准</h2><p class="hint">對方傳訊或按選單後會同步暱稱，按「重新整理」查看。自訂名稱不會被覆寫。核准前不保存照片及文字內容；停用會立即取消拍照模式。核准後不補收先前內容。</p><table><thead><tr><th>顯示名稱／識別</th><th>狀態</th><th>個人設定</th><th>管理</th></tr></thead><tbody>${data.users.map(u=>`<tr data-user="${esc(u.id)}"><td><select class="name-mode" aria-label="名稱來源"><option value="line" ${u.nameMode==='line'?'selected':''}>跟隨 LINE 暱稱</option><option value="custom" ${u.nameMode==='custom'?'selected':''}>自訂名稱</option></select><input aria-label="顯示名稱" class="user-name" ${u.nameMode==='line'?'readonly':''} value="${esc(u.name)}"><small>${esc(u.id)}</small></td><td>${badge(name(u.state),u.state!=='approved')}</td><td><button data-pref="${esc(u.id)}">檢視個人設定</button><pre class="hint pref"></pre>${drawingGrants(u,data.drawing,esc,button)}</td><td><div class="row"><select class="user-state">${['pending','approved','disabled'].map(v=>`<option value="${v}" ${u.state===v?'selected':''}>${name(v)}</option>`).join('')}</select><button data-user-save="${esc(u.id)}">儲存</button></div></td></tr>`).join('')||'<tr><td colspan="4" class="empty">尚無使用者，首次私訊後會列在待核准</td></tr>'}</tbody></table></section>`;}
function groups(){return `<section class="card"><h2>新增已知群組</h2><div class="form-grid">${input('群組識別','group.id','')}${input('顯示名稱','group.name','')}</div>${button('新增群組（預設停用）','group.new')}<p class="hint">填入識別不代表已加入。啟用前請確認團隊已同意存檔；不會自動邀請、發文測試或補收歷史。</p></section><section class="card"><table><thead><tr><th>顯示名稱／識別</th><th>加入／通知</th><th>收件</th><th>操作</th></tr></thead><tbody>${data.groups.map(g=>`<tr data-group="${esc(g.id)}"><td><input class="group-name" aria-label="群組顯示名稱" value="${esc(g.name)}"><small>${esc(g.id)}</small></td><td>${g.joined?'已加入':'未加入／已離開'}<small>通知：${esc(name(g.notice))}</small></td><td><label class="check"><input type="checkbox" class="group-enabled" ${g.enabled?'checked':''}>啟用收件</label></td><td><button data-group-save="${esc(g.id)}">儲存</button></td></tr>`).join('')||'<tr><td colspan="4" class="empty">尚無群組</td></tr>'}</tbody></table></section>`;}
function settings(){settingsDraft=copy(data.global);const autoStartHint=autoStartStatusHint(data.autoStart);return `<div class="grid2"><section class="card"><h2>新收件設定</h2>${input('存檔位置','destination',settingsDraft.destination)}<div class="row">${button('選擇資料夾','folder.choose')}</div><h3>檔名組合</h3><div class="row">${['date','time','sender','group','sequence','original'].map((p,i)=>`<label class="check"><input type="checkbox" data-part="${p}" ${settingsDraft.naming.parts.includes(p)?'checked':''}>${['日期','時間','傳送者','群組','序號','原始檔名'][i]}</label>`).join('')}</div>${check('檔案訊息保留原始檔名','naming.preserveFileName',settingsDraft.naming.preserveFileName)}<h3>拍照模式</h3><div class="form-grid">${select('時間','mode.minutes',settingsDraft.mode.minutes,[['next','只算下一張'],[5,'5 分鐘'],[10,'10 分鐘'],[30,'30 分鐘']])}${select('張數','mode.count',settingsDraft.mode.count??'unlimited',[[1,'1 張'],[5,'5 張'],[10,'10 張'],['unlimited','不限']])}</div>${select('全體預設樣板','defaultTemplateId',settingsDraft.defaultTemplateId,data.templates.map(t=>[t.id,t.name]))}${check('自動檢查新版','autoCheckUpdates',settingsDraft.autoCheckUpdates!==false)}<p class="hint">${data.release?"勾選後會連到 GitHub 查詢版本，每 24 小時最多自動查一次。":"本版尚未啟用線上更新。即使勾選，也不會連到 GitHub 查新版。"}</p><div class="toolbar">${button('存前預覽','settings.preview')}${button('儲存設定','settings.save','primary')}</div><div id="settings-preview" class="path"></div></section><div>${drawingSettings(data.drawing,esc,date,button,data.status.richMenu)}<section class="card"><h2>Windows 登入</h2>${check(data.loginMode?'登入 Windows 後自動收件':'開機登入時自動打開後台','autoStart',data.autoStart?.enabled)}${autoStartHint?`<p class="hint">${esc(autoStartHint)}；可切換開關重試。</p>`:''}<p class="hint">${data.loginMode?'只限目前帳號。關閉視窗會縮到通知區，選「結束收件與後台」或登出就停止。勾選後下次登入自動啟動。':'使用目前 Windows 使用者的登入排程工作，以最高權限啟動後直接縮到通知區；不會登記 HKCU Run。背景收件服務維持原本的 Windows 服務自動啟動。'}</p></section><section class="card"><h2>LINE 憑證更換</h2><p class="hint">憑證以 Windows 保護機制加密，畫面不讀回原值。儲存不代表已接通 LINE。</p>${input('Channel secret','secret','','password','autocomplete="off"')}${input('Access token','token','','password','autocomplete="off"')}<div class="row">${button('加密儲存憑證','credentials.save')} ${data.loginMode?(data.credentials.restartRequired?button('套用並重開小幫手','login.apply'):'')+(data.credentials.canRestore?button('停止收件並還原原網址','login.restore'):''):button('套用新憑證並重啟服務','service.restart')}</div><p class="hint">狀態：${data.credentials.stored?'已有本機加密憑證':'尚未設定'}／未驗證連線</p></section><section class="card"><h2>變更生效範圍</h2><p class="hint">新收件使用新位置與檔名；進行中模式、已入列事件沿用接收時的設定；只有原位置格式不合格時，才改用修好後的全體位置並保留改存紀錄。已保存檔案不搬移、不更名、不重製。</p></section></div></div>`;}
const positions=[['top-left','左上'],['top-center','上中'],['top-right','右上'],['middle-left','左中'],['middle-center','正中'],['middle-right','右中'],['bottom-left','左下'],['bottom-center','下中'],['bottom-right','右下'],['free','自由拖放']];
function restoreFields(){const missing=(data.fieldDefaults||[]).filter(field=>!draft.fields.some(current=>current.id===field.id));return missing.length?`${select('已刪除欄位','restoreFieldId',missing[0].id,missing.map(field=>[field.id,field.label]))}${button('＋ 加回欄位','field.restore')}`:'<span class="hint">沒有可加回的內建欄位</span>';}
function designer(){draft??=copy(data.templates.find(t=>t.id===data.global.defaultTemplateId));const t=draft,a=t.appearance,l=t.logo;return `<div class="alert info">修改後請按「儲存樣板」。只影響後續新資料，原圖與既有浮水印保留。</div><div class="toolbar">${select('目前樣板','templateId',t.id,data.templates.map(v=>[v.id,v.name+(v.id===data.global.defaultTemplateId?'（全體預設）':'')]))}${button('建立','template.new')}${button('複製','template.clone')}${button('刪除','template.delete','danger')}${button('設為全體預設','template.default')}${button('匯入','template.import')}${button('匯出','template.export')}${button('儲存樣板','template.save','primary')}</div><div class="designer"><div class="designer-panel" role="region" aria-label="樣板設定" tabindex="0"><section class="card"><h2>樣板內容與權限</h2><p class="designer-hint hint">向下捲動可調整欄位、外觀與 LOGO。</p>${input('樣板名稱','name',t.name)}${check('開放 LINE 使用者選用','open',t.open)}${select('收到時間格式','timeFormat',t.timeFormat||'YYYY-MM-DD HH:mm:ss',[['YYYY-MM-DD HH:mm:ss','2026-11-28 09:02:03'],['YYYY-MM-DD','2026-11-28'],['YYYYMMDD HHmmss','20261128 090203']])}<div class="row between"><h3>欄位順序</h3><div class="row">${button('＋ 自訂文字欄位','field.add')} ${restoreFields()}</div></div><p class="hint">拖曳 ⋮⋮ 調整順序，也可使用上下移動按鈕。</p><div id="fields">${t.fields.map(field).join('')}</div></section><section class="card"><h2>外觀與大小</h2><div class="form-grid">${select('位置','appearance.position',a.position,positions)}${input('邊距（px）','appearance.margin',a.margin,'number','min="0" max="1000"')}${select('已安裝中文字型','appearance.fontFamily',a.fontFamily,data.fonts)}${input('字級','appearance.fontSize',a.fontSize,'number','min="1" max="300"')}${input('字色','appearance.color',a.color,'color')}${input('行距','appearance.lineSpacing',a.lineSpacing,'number','min="1" max="5" step="0.1"')}${check('粗體','appearance.bold',a.bold)}${select('底框','appearance.background',a.background,[['none','無底框'],['block','半透明色塊'],['table','小白板表格']])}${input('底框顏色','appearance.backgroundColor',a.backgroundColor,'color')}${input('底框透明度（0～1）','appearance.backgroundOpacity',a.backgroundOpacity,'number','min="0" max="1" step="0.05"')}${input('整體透明度（0～1）','appearance.opacity',a.opacity,'number','min="0" max="1" step="0.05"')}${select('依照片寬度縮放','appearance.scale',typeof a.scale==='number'?'percent':a.scale,[['small','小'],['medium','中'],['large','大'],['percent','自訂百分比']])}${input('縮放百分比','scalePercent',typeof a.scale==='number'?a.scale:100,'number','min="1" max="400"')}${input('最大寬度比例（0.1～1）','appearance.maxWidthRatio',a.maxWidthRatio??.5,'number','min="0.1" max="1" step="0.05"')}${input('最大高度比例（0.1～1）','appearance.maxHeightRatio',a.maxHeightRatio??.5,'number','min="0.1" max="1" step="0.05"')}</div><p class="hint">0.5 代表照片一半。超長文字會換行、縮小；LOGO 與文字會一起套用位置與寬高上限。自由位置可直接拖曳右側照片。</p></section><section class="card"><h2>這個樣板的 LOGO</h2><div class="row">${button('選擇 PNG LOGO','logo.choose')}${button('清除 LOGO','logo.clear')}</div><p class="hint">${l.data?'已載入 PNG；請在欄位勾選 LOGO 顯示。':'建議使用透明背景 PNG，最大 8 MB。'} LOGO 固定排列在浮水印文字左邊。</p><div class="form-grid">${input('寬度（照片 %）','logo.width',l.width,'number','min="1" max="100"')}${input('透明度（0～1）','logo.opacity',l.opacity,'number','min="0" max="1" step="0.05"')}</div></section></div><section class="card preview-panel"><div class="row between"><h2>即時預覽</h2><div class="row preview-tabs"><button data-orientation="landscape" class="${orientation==='landscape'?'active':''}">橫式</button><button data-orientation="portrait" class="${orientation==='portrait'?'active':''}">直式</button></div></div><div class="preview-stage"><img id="preview" alt="合成範例照片浮水印預覽" draggable="false"></div><div id="preview-meta" class="preview-meta">正在產生預覽…</div><p class="hint">使用合成範例照片。收到時間不代表拍攝時間；工程文字由使用者設定，不代表已經查證。</p></section></div>`;}
function field(f,i){const system=['receivedAt','sender','logo'].includes(f.id);return `<div class="field" data-field="${esc(f.id)}"><div class="field-head"><span class="grip" draggable="true" aria-label="拖拉欄位">⋮⋮</span><strong>${esc(f.label)}</strong><button data-move="${i}" data-delta="-1" aria-label="上移欄位">↑</button><button data-move="${i}" data-delta="1" aria-label="下移欄位">↓</button><button data-delete-field="${esc(f.id)}" class="danger">刪除</button></div><div class="checks">${check('顯示',`fields.${i}.enabled`,f.enabled)}${check('顯示欄位名稱',`fields.${i}.showLabel`,f.showLabel)}${check('允許個人開關',`fields.${i}.allowUserToggle`,f.allowUserToggle)}${!system?check('允許使用者填值',`fields.${i}.allowUserValue`,f.allowUserValue):''}</div><div class="form-grid">${input('欄位名稱',`fields.${i}.label`,f.label)}${!system?input('預設值',`fields.${i}.defaultValue`,f.defaultValue):''}</div></div>`;}
function updateSummary(){
 const r=data.update?.result;
 if(!r)return '';
 if(r.status==='success')return esc(r.fromVersion?'上次更新：'+r.fromVersion+' → '+r.toVersion:'目前安裝版本：'+r.toVersion);
 const receiving=data.status.running&&!data.status.receiving.paused&&!data.status.quota.blocked;
 return esc('上次嘗試更新至 '+r.toVersion+' 失敗，已還原 '+r.version+
  (data.release&&receiving&&r.version===data.version?'。目前仍是 '+r.version+'，收件照常':''));
}
function loginAbout(){
 return `<section class="card instructions"><h2>登入後收件 · 使用前須知</h2>
 <p>使用小幫手無須購買，可自由贊助。版本 ${esc(data.version)} · 作者：琉璃</p>
 <h3>只在這個帳號登入時收件</h3>
 <p>登入後自動收件可在「全體設定」開關。關視窗會縮到通知區，結束小幫手或登出就停止。關機、睡眠、斷網或臨時通道中斷可能永久漏收。</p>
 <p>收件預設在專用資料夾的 Photos。設定、索引與加密憑證在 Data。請備份照片，並保留程式資料夾。</p>
 <h3>先試傳，再啟用群組</h3>
 <p>在全體設定輸入專用帳號憑證。若已有收件網址，請確認舊程式已停用再同意。可停止收件並還原有備份的舊網址，LINE 的開關與選單仍需自行核對。</p>
 <p>套用後回首頁確認連線，再核准個人並試傳照片。群組請先取得成員同意。拍照模式也會處理相簿照片，浮水印標示收到時間。請保留原始紀錄。</p>
 <p>錯誤紀錄僅供本機查閱，請勿上傳含私人資料的檔案。</p>
 <h3>登入版線上更新</h3>
 <p>${data.release?'首頁出現「有新版」時可按「下載並更新」。':'新版查詢未啟用。請使用完整新版壓縮包內的 Choose.exe。'} 下載時可取消，收件照常。核對完成後後台會結束，更新視窗會顯示進度。請勿關機，完成後新版後台會自動開啟。</p>
 <p>全體設定可關閉「自動檢查新版」，也可手動檢查。自動檢查每 24 小時最多一次；「這版先不要」可略過這一版。只有按「下載並更新」並確認才會安裝。</p>
 <p>若更新中斷，請用開始功能表的登入版捷徑復原。若桌面捷徑打不開，改用開始功能表捷徑或完整更新包內的 Choose.exe。復原後請在首頁確認版本與收件狀態。</p>
 <p class="hint">服務版未開放線上更新。</p>
 <div class="row">${button('檢查更新','update.check')}</div>
 <div class="row">${button("開啟使用前須知","document.notice")} ${button("LINE 官方帳號申請與設定教學","document.tutorial")}</div></section>`;
}
function about(){if(data.loginMode)return loginAbout();return `<section class="card instructions"><h2>使用前須知</h2><ul><li>收件時電腦必須保持開機連網；電腦關機、睡眠或斷網期間沒收到的照片，恢復連線後不一定補得回來；LINE 媒體會在一段時間後刪除，官方未保證保存天數。</li><li>連線不保證 24 小時不中斷。Quick Tunnel 是 Cloudflare 提供的測試與開發用臨時通道，沒有可用性保證。</li><li>「憑證」指這個 LINE 官方帳號的 Channel secret 與 Channel access token；在「全體設定」的「LINE 憑證更換」填入 Channel secret、Access token，儲存只代表已加密保存。請到「首頁」確認 Quick Tunnel「執行中」、LINE 憑證「已核對」、Webhook「已設定」及「圖文選單已建立」。「已核對」只表示 Access token 已通過 LINE 查詢，不能證明 Channel secret 正確；請再從 LINE 實際傳送照片，確認後台有收到並存檔。</li><li>程式安裝、照片收件與內部資料是不同位置，不要選成同一個資料夾。程式與收件建議先存本機；NAS／公司共用硬碟或同步資料夾須先由管理員確認開機後背景服務本身能寫入。收件預設為 Windows 文件資料夾下的 LINE收件；一般版的設定、加密憑證與索引位於本機 ProgramData。D 槽獨立版則放在專用目錄 Data，個人外觀放在 Profiles。</li><li>安裝、更新及移除請由本機管理員操作。日常以一般 Windows 帳號開後台尚未完成實機確認；若無法開啟，請聯絡本機管理員，不要自行放寬權限。</li><li>「收到時間」不證明拍攝時間；LINE 提供的原圖不一定是相機原檔。</li><li>拍照模式中，相簿及轉傳照片也會加浮水印，無法可靠辨識是否剛拍。</li><li>回傳浮水印照片用的暫時網址有效期為 24 小時，並非 LINE 原圖的下載期限。網址過期不會刪除收件資料夾內已存的原圖與浮水印照片。請備份並注意磁碟空間。</li><li>移除預設保留收件資料、設定與 LINE 金鑰。只有另勾「同時清除設定與 LINE 金鑰」並再次確認，才清除設定、索引與金鑰；照片仍在原資料夾，但重裝後「收件瀏覽」不會列出舊照片。</li><li>群組啟用前，安裝團隊須先取得成員同意。群組提醒不等於已取得同意。</li><li>請依檔案來源完整性及公司 IT 政策處理 Windows 警告；不要關閉安全政策。</li></ul><h3>問題回報</h3><p>回報頁是公開的，送出前請先看一遍；不要貼金鑰、姓名、電話或未遮住的截圖。</p>${reportButton(data.reportIssueEnabled)}<h3>錯誤紀錄匯出</h3><p>可在首頁匯出錯誤紀錄。匯出包含錯誤／狀態代碼、時間、版本及匿名識別，不含照片或訊息內容；無法辨識的原文以「其他錯誤」取代。先在本機查看，只提供已移除個資的必要錯誤代碼。</p><div class="row">${button("開啟使用前須知","document.notice")} ${button("LINE 官方帳號申請與設定教學","document.tutorial")}</div><h3>更新方式</h3><p>${data.release?"本版可查詢 GitHub 正式版。":"本版尚未啟用線上更新。"}「檢查更新」不是公開版的一鍵下載。「更新」只使用管理員核定的本機更新包。若為 D 槽獨立模式，只用相符的 -D 專用安裝包，不使用一般版更新。</p><p>一般版未核定更新包時，請先備份，再從 GitHub Releases 下載核定的新版本。核對來源與完整性，壓縮檔需先解壓。請本機管理員執行新版安裝檔，不必先解除安裝。正常更新會保留設定與 LINE 金鑰。舊版須先手動安裝一次已啟用線上更新的版本。</p><p>一般版啟用線上更新後，「全體設定」的「自動檢查新版」預設開啟。開後台時會向 GitHub 查詢正式版，每 24 小時最多自動查一次。只傳送連線必要資料，不傳 LINE 資料、照片、電腦名稱、公司或使用者名稱。要關閉，取消勾選後按「儲存設定」。</p><p>首頁出現「有新版」時，按「這版先不要」可略過本版，仍可按「檢查更新」再看。按「下載並更新」並確認後才會下載。下載時可按「取消」，收件照常。核對大小、SHA-256 與發行簽章通過後才安裝。安裝會暫停收件，請勿中斷。</p><p>查詢或下載失敗可稍後再試。安裝後重新開啟後台，確認版本與收件狀態。若無法確認是否已還原，請保留錯誤紀錄並找管理員。</p><h3>版本與作者</h3><p>LINE 拍照收件小幫手 ${esc(data.version)} · 作者：琉璃</p><p class="hint">${data.update?.installed?"更新須由管理者事先核定來源及完整性。":"開發預覽版未安裝。"} ${updateSummary()}</p><div class="row">${button("檢查更新","update.check")} ${button("更新","update.install")}</div></section>`;}
function schedulePreview(){clearTimeout(previewTimer);const seq=++previewSeq;previewTimer=setTimeout(async()=>{if(page!=='浮水印設計器')return;try{const out=await invoke('preview',{template:copy(draft),orientation});if(seq!==previewSeq||page!=='浮水印設計器')return;$('#preview').src=out.data;$('#preview-meta').textContent=`${out.width} × ${out.height} px · 浮水印 ${Math.round(out.bounds.width)} × ${Math.round(out.bounds.height)} px · 最大寬／高 ${Math.round((draft.appearance.maxWidthRatio??.5)*100)}%／${Math.round((draft.appearance.maxHeightRatio??.5)*100)}%`;}catch{if(seq===previewSeq&&$('#preview-meta'))$('#preview-meta').textContent='預覽失敗，請檢查設定。';}},180);}
$('#content').addEventListener('input',e=>{const el=e.target,k=el.dataset.key;
 if(page==='匯入照片'){importView.update(el);return;}
 if(page==='收件瀏覽'){receiptFilters={scope:$('#scope').value,day:$('#receipt-date').value,kind:$('#kind').value,result:$('#result').value};void loadReceipts(1).then(changed=>changed&&render()).catch(()=>{});return;}
 if(!k&&!el.dataset.part)return;
 if(page==='浮水印設計器'){
  if(k==='templateId'||k==='restoreFieldId')return;
  let v=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;
  if(k==='scalePercent'){draft.appearance.scale=v;}else if(k==='appearance.scale'&&v==='percent'){draft.appearance.scale=Number($('[data-key="scalePercent"]').value);}else set(draft,k,v);
  dirty=true;schedulePreview();
 }else if(page==='全體設定'&&!['secret','token','autoStart'].includes(k)){
  if(el.dataset.part)settingsDraft.naming.parts=[...document.querySelectorAll('[data-part]:checked')].map(el=>el.dataset.part);
  else {let v=el.type==='checkbox'?el.checked:el.value;if(k==='mode.minutes')v=v==='next'?v:Number(v);if(k==='mode.count')v=v==='unlimited'?null:Number(v);set(settingsDraft,k,v);}dirty=true;
 }
});
$('#content').addEventListener('change',async e=>{if(e.target.dataset.key==='templateId'){
 if(dirty&&!await ask('切換樣板會放棄未儲存變更，確定？')){e.target.value=draft.id;return;}dirty=false;draft=copy(data.templates.find(t=>t.id===e.target.value));render();}});
$('#content').addEventListener('change',async e=>{if(e.target.dataset.key!=='autoStart')return;const checkbox=e.target;checkbox.disabled=true;try{data.autoStart=await invoke('autoStart.set',{enabled:checkbox.checked});checkbox.checked=data.autoStart.enabled;notice(data.loginMode?(data.autoStart.enabled?'下次登入自動收件。':'已取消登入自動收件。'):data.autoStart.enabled?'已登記開機登入時自動打開後台。':'已取消開機自動打開後台。',false,true);}catch{checkbox.checked=!checkbox.checked;}finally{checkbox.disabled=false;}});
$('#content').addEventListener('click',async e=>{const b=e.target.closest('button');if(!b||b.disabled)return;if(b.dataset.release){await releaseView.act(b).catch(()=>{});return;}if(actionBusy)return;if(b.dataset.import){await importView.act(b);return;}actionBusy=true;b.ariaBusy='true';notice('');try{
 if(b.dataset.orientation){orientation=b.dataset.orientation;document.querySelectorAll('[data-orientation]').forEach(x=>x.classList.toggle('active',x===b));schedulePreview();return;}
 if(b.dataset.move){const i=Number(b.dataset.move),j=i+Number(b.dataset.delta);if(j<0||j>=draft.fields.length)return;[draft.fields[i],draft.fields[j]]=[draft.fields[j],draft.fields[i]];dirty=true;render();return;}
 if(b.dataset.deleteField){const i=draft.fields.findIndex(f=>f.id===b.dataset.deleteField);if(i<0)return;if(!await ask(`確定刪除『${draft.fields[i].label}』？`))return;draft.fields.splice(i,1);dirty=true;render();return;}
 if(b.dataset.open){await invoke('file.open',{id:b.dataset.open,variant:b.dataset.variant});return;}
 if(b.dataset.location){await invoke('file.location',{id:b.dataset.location,variant:b.dataset.variant});return;}
 if(b.dataset.receiptPage){await loadReceipts(Number(b.dataset.receiptPage));render();return;}
 if(b.dataset.pref){const u=data.users.find(u=>u.id===b.dataset.pref);b.parentElement.querySelector('.pref').textContent=JSON.stringify({個人覆寫:u.preferences,有效樣板:u.effective.template?.name,有效欄位:u.effective.values,有效模式:u.effective.mode},null,2);return;}
 if(b.dataset.userSave){const tr=b.closest('tr');await invoke('user.save',{id:b.dataset.userSave,nameMode:tr.querySelector('.name-mode').value,name:tr.querySelector('.user-name').value,state:tr.querySelector('.user-state').value});await reload();notice('使用者設定已儲存。',false,true);return;}
 if(b.dataset.groupSave){const tr=b.closest('tr');await invoke('group.save',{id:b.dataset.groupSave,name:tr.querySelector('.group-name').value,enabled:tr.querySelector('.group-enabled').checked});await reload();notice('群組設定已儲存。',false,true);return;}
 const a=b.dataset.action;if(!a)return;
 if(a.startsWith('drawing.')){await drawingAction(a,b);return;}
 if(a==='report.preview'){await showIssueReport(invoke);return;}
 if(a==='update.check'){notice('正在核對更新版本與完整性…');const update=await invoke(a);notice(update.message+(update.version?'（'+update.version+'）':'')+(update.releaseMessage?'。'+update.releaseMessage:''));return;}
 if(a==='update.install'){if(!await ask('安裝管理者核定的更新？安裝程式會安全暫停服務、保留設定與資料；完成後後台會關閉，請重新開啟新版。'))return;notice('正在核對更新包、暫停背景服務並安裝…請保持此畫面，勿強制中斷。');const result=await invoke(a);notice('更新完成：'+result.version+'，背景服務健康狀態已確認；後台即將關閉，請重新開啟新版。',false,true);return;}
 if(a==='richMenu.rebuild'){
  notice('正在核對圖文選單…');
  const {status:{richMenu}}=await invoke(a);
  data={...data,status:{...data.status,richMenu}};
  refreshReceiving();
  const ready=richMenu?.state==='ready';
  notice(ready?'圖文選單已建立並核對。':'圖文選單未建立：'+(richMenu?.reason||'請檢查憑證與連線'),!ready,true);
  return;
 }
 if(a==='webhook.reconfigure'){notice('正在設定收件網址…');data=await invoke(a);render();const connection=data.status.connection,ok=connection.webhook==='configured',waiting=connection.webhookRetryAttempt||connection.webhook==='reconnecting';notice(ok?'Webhook 已設定並讀回核對。':connectionExplanation(connection)+'錯誤代碼：'+(connection.error||'WEBHOOK_UPDATE_FAILED'),!ok&&!waiting,ok);return;}
 if(a==='document.notice'||a==='document.tutorial'){await invoke(a);notice('已開啟'+(a==='document.notice'?'使用前須知':'LINE 官方帳號申請與設定教學')+'。',false,true);return;}
 if(a==='go.receipts'){await navigate('收件瀏覽');return;}
 if(a==='group.new'){await invoke('group.save',{id:$('[data-key="group.id"]').value,name:$('[data-key="group.name"]').value,enabled:false});await reload();notice('已新增群組，尚未加入，收件停用。',false,true);return;}
 if(a==='folder.choose'){const folder=await invoke(a);if(folder){settingsDraft.destination=folder;$('[data-key="destination"]').value=folder;dirty=true;}return;}
  if(a==='destination.open'){await invoke(a);notice('已開啟目前生效的收件資料夾。',false,true);return;}
 if(a==='destination.recheck'){data=await invoke(a);refreshReceiving();notice(data.status.receiving.paused?'存檔位置仍無法使用':'存檔位置已恢復',data.status.receiving.paused,true);return;}
 if(a==='settings.preview'){$('#settings-preview').textContent=await invoke(a,settingsDraft);return;}
 if(a==='settings.save'){await invoke('settings.preview',settingsDraft);if(!await ask('確定套用新收件設定？舊檔不會更動。'))return;const autoCheckChanged=(data.global.autoCheckUpdates!==false)!==(settingsDraft.autoCheckUpdates!==false);await invoke(a,settingsDraft);dirty=false;await reload();notice(autoCheckChanged?'設定已儲存。':'設定已儲存，只影響新資料。',false,true);return;}
 if(a==='login.apply'){if(await ask('要重新開啟小幫手並連接專用帳號嗎？'))await invoke(a);return;}
 if(a==='login.restore'){const r=await invoke(a);await reload();notice(r.cancelled?'已取消。':'已核對原網址。請再確認 LINE 開關和圖文選單。');return;}
 if(a==='service.restart'){if(!await ask('套用已儲存的新憑證並重新啟動背景服務？收件會短暫暫停，既有資料保留。'))return;notice('正在重新啟動背景服務，請稍候…');const restarted=await invoke(a);await reload();notice('背景服務已重啟，新憑證已套用；LINE 與圖文選單狀態仍須分別確認。',false,true);return;}
 if(a==='credentials.save'){const saved=await invoke(a,{secret:$('[data-key="secret"]').value,token:$('[data-key="token"]').value});$('[data-key="secret"]').value='';$('[data-key="token"]').value='';await reload();notice(saved.cancelled?'已取消，未更換設定。':data.loginMode?'已加密儲存。請按「套用並重開小幫手」。':saved.restartRequired?'憑證已加密儲存；請按「套用新憑證並重啟服務」才會使用新憑證，連線尚未驗證。':'憑證已加密儲存，連線尚未驗證。');return;}
 if(a==='field.add'){draft.fields.push({id:'custom-'+crypto.randomUUID(),label:'自訂欄位',showLabel:true,defaultValue:'',enabled:true,allowUserValue:false,allowUserToggle:false});dirty=true;render();return;}
 if(a==='field.restore'){const id=$('[data-key="restoreFieldId"]')?.value,restored=(data.fieldDefaults||[]).find(field=>field.id===id);if(restored&&!draft.fields.some(field=>field.id===id)){draft.fields.push(copy(restored));dirty=true;render();}return;}
 if(a==='logo.choose'){const v=await invoke(a);if(v){draft.logo.data=v;const field=draft.fields.find(f=>f.id==='logo');if(field)field.enabled=true;dirty=true;render();}return;}
 if(a==='logo.clear'){draft.logo.data=null;const field=draft.fields.find(f=>f.id==='logo');if(field)field.enabled=false;dirty=true;render();return;}
 if(a==='template.save'){if(!draft.fields.length){notice('至少要保留一個欄位',true);return;}if(draft.fields.some(field=>field.id==='sender')){notice('拍攝者欄位已停用',true);return;}draft=await invoke(a,draft);dirty=false;data=await invoke('state');render();notice('樣板已儲存。',false,true);return;}
 if(a.startsWith('template.')){
  if(dirty&&!await ask('此操作使用已儲存的樣板，放棄未儲存的變更？'))return;
  if(a==='template.delete'&&!await ask('刪除這個樣板？既有照片與處理中設定保留。'))return;
  const result=await invoke(a,{id:draft.id});dirty=false;data=await invoke('state');draft=copy(a==='template.new'||a==='template.clone'||a==='template.import'?result||data.templates[0]:data.templates.find(t=>t.id===draft.id)||data.templates[0]);render();notice('樣板操作完成。',false,true);return;
 }
 if(a==='errors.export'){const saved=await invoke(a);if(saved)notice('錯誤紀錄已匯出，可以把這個檔案交給 AI 看原因；貼之前可以先打開看一下。',false,true);}
 }catch{/* invoke already displays safe error */}finally{actionBusy=false;b.removeAttribute("aria-busy");}});
$('#content').addEventListener('dragstart',e=>{const f=e.target.closest('[data-field]');if(f){dragId=f.dataset.field;e.dataTransfer.setData('text/plain',dragId);f.classList.add('dragging');}});
$('#content').addEventListener('dragover',e=>{if(e.target.closest('[data-field]'))e.preventDefault();});
$('#content').addEventListener('drop',e=>{const f=e.target.closest('[data-field]');if(!f||!dragId)return;e.preventDefault();const from=draft.fields.findIndex(x=>x.id===dragId),to=draft.fields.findIndex(x=>x.id===f.dataset.field);if(from<0||to<0)return;draft.fields.splice(to,0,draft.fields.splice(from,1)[0]);dirty=true;dragId=null;render();});
$('#content').addEventListener('dragend',()=>{dragId=null;document.querySelectorAll('.dragging').forEach(el=>el.classList.remove('dragging'));});
$('#content').addEventListener('pointerdown',e=>{if(e.target.id!=='preview')return;const img=e.target,box=img.getBoundingClientRect(),a=draft.appearance;const move=event=>{a.position='free';a.x=Math.max(0,Math.min(1,(event.clientX-box.left)/box.width));a.y=Math.max(0,Math.min(1,(event.clientY-box.top)/box.height));dirty=true;$('[data-key="appearance.position"]').value='free';schedulePreview();};img.setPointerCapture(e.pointerId);move(e);img.onpointermove=move;img.onpointerup=()=>{img.onpointermove=null;img.onpointerup=null;};});
void reload();

async function drawingAction(action, buttonElement){
 if(action==='drawing.grant'){
  const row=buttonElement.closest('[data-user]');
  const sites=[...row.querySelectorAll('[data-drawing-site]:checked')].map(box=>box.value);
  await invoke(action,{id:row.dataset.user,sites});
  await reload();
  notice('案場權限已儲存。',false,true);
  return;
 }
 const update=state=>{
  if(!state)return;
  data.drawing=state;
  const view=$('#drawing-settings');
  if(view)view.outerHTML=drawingSettings(state,esc,date,button,data.status.richMenu);
 };
 if(action==='drawing.toggle'){
  await invoke(action,{enabled:!data.drawing.enabled});
  const next=await invoke('state');
  data={...data,status:next.status};
  update(next.drawing);
  updateSummaryBanner();
  return;
 }
 if(action==='drawing.choose'){
  update(await invoke(action));
  return;
 }
 if(action==='drawing.add'){
  update(await invoke(action,{name:$('#drawing-site-name').value}));
  notice('案場資料夾已備妥。放入 PDF 後請按「重新掃描」。',false,true);
  return;
 }
 if(action==='drawing.scan'){
  let state=await invoke(action);
  update(state);
  for(let attempt=0;state.scanning&&attempt<160;attempt++){
   await new Promise(resolve=>setTimeout(resolve,1000));
   state=await invoke('drawing.status');
  }
  update(state);
  if(!state.error&&!state.scanning)notice('圖面目錄已更新。',false,true);
 }
}

function destinationStatus(){
 if(page!=='首頁'&&page!=='全體設定')return '';
 const {receiving,quota,storage,staged}=data.status;
 const label=receiving.paused?'存檔位置待確認':storage.warning?'存檔位置需檢查':'存檔位置';
 const info=`<div class="destination-info"><strong>${label}</strong><div class="path">${esc(data.global.destination)}</div>`;
 const alerts=(receiving.paused?`<div class="alert" role="alert">${esc(receiving.error)}。背景收件已暫停存檔，附件仍收進本機暫存。已暫存 ${staged} 筆，恢復後補存；每 15 秒重新檢查原目的地。</div>`:'')+(quota.blocked?'<div class="alert" role="alert">本機暫存已達上限（1 GB），已停止接受新附件。請恢復原存檔位置並重新檢查，釋放暫存空間。</div>':'');
 return info+alerts+'</div>';
}
function richMenuStatus(menu){
 const ready=menu?.state==='ready';
 return `<section class="card" id="rich-menu-status"><h2>${ready?'圖文選單已建立':'圖文選單未建立'}</h2><p class="${ready?'hint':'alert'}">${esc(ready?(menu.layout===4?'四格':'三格')+'圖片與所有使用者的預設選單已核對。':menu?.reason||'尚未建立，請檢查憑證與連線。')}</p>${button('重新建立圖文選單','richMenu.rebuild')}<small>新版預設確認後，只清理本程式的舊版選單；保留自建選單，重跑不重複建立。</small></section>`;
}
function refreshReceiving(){
 updateSummaryBanner();
 if(page==='首頁')render();
 else if(page==='全體設定'){
  $('#destination-status').innerHTML=destinationStatus()+button('重新檢查','destination.recheck');
  const hint=$('#drawing-menu-hint');
  if(hint)hint.outerHTML=drawingMenuHint(data.status.richMenu,esc,button);
 }
}
setInterval(async()=>{if(actionBusy||!data)return;const previous=data;try{const next=await api.invoke('state');if(actionBusy||data!==previous)return;const changed=JSON.stringify([next.status.receiving,next.status.quota.blocked,next.status.staged,next.status.richMenu,next.status.connection])!==JSON.stringify([data.status.receiving,data.status.quota.blocked,data.status.staged,data.status.richMenu,data.status.connection]);data=next;updateSummaryBanner();if(changed)refreshReceiving();}catch{}},2000);
