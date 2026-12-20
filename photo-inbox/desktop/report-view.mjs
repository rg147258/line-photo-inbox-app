export function reportButton(enabled){return enabled?'<button type="button" data-action="report.preview">回報問題</button>':'';}
export async function showIssueReport(invoke){
 const report=await invoke('report.preview'),dialog=document.createElement('dialog');
 dialog.id='issue-report';dialog.setAttribute('aria-labelledby','issue-report-title');
 dialog.innerHTML='<h2 id="issue-report-title">回報問題</h2><p>將帶出的完整內容：</p><pre id="issue-report-text"></pre><p>回報頁是公開的，送出前請先看一遍。請不要貼金鑰、姓名、電話或未遮住的截圖。</p><p id="issue-report-status" role="status"></p><div class="row"><button type="button" id="issue-report-open">打開回報頁</button><button type="button" id="issue-report-copy">複製內容</button><button type="button" id="issue-report-cancel">取消</button></div>';
 dialog.querySelector('pre').textContent=report.text;document.body.append(dialog);
 for(const [id,op] of [['open','report.open'],['copy','report.copy']])dialog.querySelector('#issue-report-'+id).onclick=async({currentTarget})=>{
  currentTarget.ariaBusy="true";
  const controls=[...dialog.querySelectorAll('button')];controls.forEach(b=>b.disabled=true);
  try{await invoke(op);dialog.querySelector('#issue-report-status').textContent=id==='copy'?'已複製內容，可貼到 LINE 或 Email 給作者。':'已請預設瀏覽器開啟回報頁，請自行確認內容並送出。';}
  catch{dialog.querySelector('#issue-report-status').textContent=id==='open'?'瀏覽器打不開，請按［複製內容］傳給作者。':'複製失敗，請重試。';}
  finally{currentTarget.removeAttribute("aria-busy");controls.forEach(b=>b.disabled=false);}
 };
 const cancel=async()=>{
  const button=dialog.querySelector('#issue-report-cancel');
  if(button.disabled)return;
  const controls=dialog.querySelectorAll('button');
  button.ariaBusy='true';
  controls.forEach(b=>b.disabled=true);
  try{await invoke('report.cancel');dialog.close();dialog.remove();}
  catch(error){dialog.querySelector('#issue-report-status').textContent=error.message;}
  finally{button.removeAttribute('aria-busy');controls.forEach(b=>b.disabled=false);}
 };
 dialog.querySelector('#issue-report-cancel').onclick=()=>void cancel();
 dialog.addEventListener('cancel',e=>{e.preventDefault();if(!dialog.querySelector('button').disabled)void cancel();});
 dialog.showModal();
}
