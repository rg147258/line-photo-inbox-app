import {ask} from './appearance-ui.mjs';
export function createReleaseView({invoke,updateSummary}){
 let state,working=false;
 const megabytes=bytes=>(bytes/1048576).toFixed(1);
 const activePhases=['preparing','downloading','verifying','installing'];

 function render(){
  const panel=document.querySelector('#release-panel');
  if(!panel)return;
  const {offer,progress}=state??{};
  const phase=progress?.phase;
  panel.hidden=!offer&&!progress;
  const layout=JSON.stringify([offer?.version,offer?.notes,phase,progress?.message,progress?.version]);
  if(panel.dataset.layout!==layout){
   const focused=panel.contains(document.activeElement);
   const action=document.activeElement?.dataset.release;
   const showOffer=offer&&!activePhases.includes(phase)&&phase!=='completed';
   panel.innerHTML=(showOffer?`
    <h2 class="release-version"></h2><p class="release-notes"></p>
    <div class="row"><button type="button" class="primary" data-release="install">下載並更新</button>
    <button type="button" data-release="ignore">這版先不要</button></div>`:'')+
    (phase?'<p class="release-status" tabindex="-1" role="status"></p>':'')+
    (phase==='downloading'?'<progress aria-label="更新下載進度"></progress><p class="hint release-bytes"></p>':'')+
    (phase==='preparing'||phase==='downloading'?'<button type="button" data-release="cancel">取消</button>':'');
   if(showOffer){
    panel.querySelector('.release-version').textContent='有新版 '+offer.version;
    panel.querySelector('.release-notes').textContent=offer.notes;
   }
   if(phase){
    const status=panel.querySelector('.release-status');
    status.className+=' '+(phase==='failed'?'alert':'hint');
    status.textContent={
     preparing:'準備下載更新',downloading:'下載中',verifying:'核對中，請稍候',
     installing:'正在交接更新，收件將暫停。完成後後台會自動開啟。',
     cancelled:'已取消下載，收件照常',completed:'已更新至 '+progress.version+'，請重新開啟後台',
     failed:progress.message,
    }[phase]??'';
   }
   if(focused)(panel.querySelector('[data-release="'+action+'"]')??panel.querySelector('[data-release="cancel"]')??panel.querySelector('.release-status')??document.querySelector('[data-action="update.check"]'))?.focus({preventScroll:true});
   panel.dataset.layout=layout;
  }
  if(phase==='downloading'){
   const bar=panel.querySelector('progress');
   bar.max=progress.total;
   bar.value=progress.downloaded;
   const percent=Math.floor(100*bar.position);
   panel.querySelector('.release-bytes').textContent=`${percent}%（${megabytes(progress.downloaded)}／${megabytes(progress.total)} MB）`;
  }
 }

 return {
  receive(value){state=value;render();updateSummary();},
  initialize(value){state??=value;},
  render,
  failed:()=>state?.progress?.phase==='failed',
  async act(control){
   const action=control.dataset.release,version=state?.offer?.version;
   if(action==='cancel'){
    if(control.ariaBusy==='true')return;
    control.ariaBusy='true';
    try{await invoke('release.cancel');}finally{control.removeAttribute('aria-busy');}
    return;
   }
   if(working||!version)return;
   if(action==='install'&&!await ask('確定更新至 '+version+'？下載時會照常收件，安裝時會暫停收件幾分鐘。完成後後台會自動開啟。'))return;
   working=true;
   control.ariaBusy='true';
   try{await invoke('release.'+action,{version});}
   finally{working=false;control.removeAttribute('aria-busy');}
  },
 };
}
