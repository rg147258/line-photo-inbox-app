import {bases,buttons,keys,slots,issues,palette,validate,toAI,similarStatus} from './appearance.mjs';

export function ask(message,seconds=0){
  return new Promise(resolve=>{
    const d=document.createElement('dialog');
    d.className='theme-question';
    d.setAttribute('aria-labelledby','question-body');
    d.innerHTML='<p id="question-body"></p><div><button autofocus class="primary">確定</button> <button>取消</button></div>';
    const [yes,no]=d.querySelectorAll('button');
    const body=d.querySelector('p');
    body.textContent=message;
    let clock;
    const deadline=Date.now()+seconds*1000;
    if(seconds){
      yes.textContent='保留';
      no.textContent='還原';
      clock=setInterval(()=>{
        const left=Math.ceil((deadline-Date.now())/1000);
        if(left<=0)d.close();
        else body.textContent=message+'（剩 '+left+' 秒）';
      },200);
    }
    yes.onclick=()=>d.close('yes');
    no.onclick=()=>d.close();
    d.onclose=()=>{
      clearInterval(clock);
      d.remove();
      resolve(d.returnValue==='yes'&&(!seconds||Date.now()<deadline));
    };
    document.body.append(d);
    d.showModal();
  });
}

const titles='頁面 卡片 側欄 淡底 內文 說明 分隔線 控制框 主色 深主色 主色上文字 選取 停用 停用文字 滑軌 滑塊 完成 完成底 警告 警告底 警告框 錯誤 錯誤底 錯誤框 遮罩'.split(' ');
const original=new WeakMap();
function rename(labels){
  for(const b of document.querySelectorAll('#refresh,button[data-action],button[data-import],button[data-release]')){
    const id=b.dataset.action||(b.dataset.import?'import.'+b.dataset.import:b.dataset.release?'release.'+b.dataset.release:b.id);
    if(!Object.hasOwn(buttons,id))continue;
    if(!original.has(b))original.set(b,[b.textContent,b.title,b.getAttribute('aria-label')]);
    const [name,title,aria]=original.get(b);
    const label=labels[id]===buttons[id]?undefined:labels[id];
    if(!label&&!b.hasAttribute('data-renamed'))continue;
    if(b.textContent!==(label||name))b.textContent=label||name;
    b.title=label?'原名：'+name:title;
    if(label||aria)b.setAttribute('aria-label',label?label+'（原名：'+name+'）':aria);
    else b.removeAttribute('aria-label');
    b.toggleAttribute('data-renamed',!!label);
  }
}

function paint(el,t){
  el.toggleAttribute('data-custom',!!t);
  for(const k of [...keys,'info','info-bg','shadow-card','shadow-dialog']){
    el.style.removeProperty('--'+k);
  }
  el.style.removeProperty('color-scheme');
  for(const k of Object.keys(slots))el.style.removeProperty('--art-'+k);
  if(!t)return;
  for(const k of keys)el.style.setProperty('--'+k,t.colors[k]+(k==='backdrop'?'88':''));
  el.style.colorScheme=t.base;
  el.style.setProperty('--info',t.colors.ink);
  el.style.setProperty('--info-bg',t.colors.wash);
  el.style.setProperty('--shadow-dialog','0 12px 38px var(--backdrop)');
  el.style.setProperty('--shadow-card','none');
  for(const k of Object.keys(slots)){
    const image=t.images[k];
    if(image)el.style.setProperty('--art-'+k,'url("data:image/png;base64,'+image+'")');
    else if(t.art==='blank')el.style.setProperty('--art-'+k,'none');
  }
}

export async function setupAppearance(api){
  const root=document.documentElement;
  const call=(op,value)=>api.invoke('appearance',{op,value});
  const tag=document.querySelector('#appearance-name');
  const radios=[...document.querySelectorAll('.themes input')];
  let state,current,edit,old,epoch=0,working=false;
  try{state=await call('read');}
  catch{
    root.removeAttribute('data-loading-theme');
    tag.hidden=false;
    tag.textContent='外觀讀取失敗';
    return;
  }
  function apply(t){
    current=t;
    root.dataset.theme=t?.base||state.official||root.dataset.theme;
    paint(root,t);
    for(const r of radios)r.checked=!t&&r.value===root.dataset.theme;
    tag.hidden=!t;
    tag.textContent=t?.name||'';
    tag.title=t?.name||'';
    rename(t?.labels||{});
  }
  function restore(){apply(state.list.find(t=>t.name===state.active));}
  restore();
  root.removeAttribute('data-loading-theme');
  new MutationObserver(()=>rename(current?.labels||{})).observe(document.querySelector('main'),{childList:true,subtree:true});
  document.querySelector('.themes').addEventListener('change',async e=>{
    if(!e.target.checked)return;
    const id=e.target.value;
    const turn=++epoch;
    try{
      const next=await call('official',id);
      if(turn===epoch){state=next;restore();}
    }catch{restore();await ask('配色儲存失敗，請再試一次。');}
  });
  const panel=document.createElement('dialog');
  panel.id='appearance';
  panel.setAttribute('aria-label','外觀');
  panel.onclose=()=>{if(!panel.open)panel.remove();};
  function openPanel(){document.body.append(panel);panel.showModal();}
  panel.innerHTML=`
  <div class="ap-row"><h2>外觀</h2><button id="ap-reset">恢復預設</button><button id="ap-close">關閉</button></div>
  <div class="ap-row">官方配色 ${Object.entries(bases).map(([v,n])=>'<button data-base="'+v+'">'+n+'</button>').join('')}</div>
  <div class="ap-row"><b>我的外觀</b><select id="ap-list" aria-label="我的外觀"></select><button id="ap-new">＋ 新增一組</button><button id="ap-remove">刪除此組</button></div>
  <div class="ap-row"><label>名稱 <input id="ap-name" maxlength="24" placeholder="例如 工地橘"></label>
  <label>起點 <select id="ap-art"><option value="blank">空白</option><option value="light">複製明亮</option><option value="dark">複製深暗</option><option value="warm">複製護眼</option></select></label>
  <label>改法 <select id="ap-mode"><option value="simple">簡單</option><option value="advanced">進階</option></select></label></div>
  <div class="ap-row"><label>主色 <input id="ap-color" type="color" value="#975221"></label>
  <label><input type="checkbox" id="ap-dark"> 深色底</label><button id="ap-adjust">幫我調整</button></div>
  <div id="ap-preview"><div class="ap-row"><b>即時預覽</b><button disabled>停用</button><button class="primary" id="ap-example">重新整理</button>
  <span class="ap-error">✕ 錯誤</span><span class="ap-warning">⚠ 警告</span><span class="ap-success">✓ 完成</span></div>
  <div class="ap-row">◷ 處理中　空白頁 · 暫無資料 <span>確認視窗　確定 ／ 取消</span></div>
  <div class="ap-row" id="ap-pictures"></div></div>
  <div id="ap-check" role="status"></div><div id="ap-error" role="alert"></div>
  <div class="ap-row">${Object.entries(slots).map(([k,n])=>'<button data-image="'+k+'">選'+n+'</button><button data-clear="'+k+'">清除'+n+'</button>').join('')}</div>
  <div id="ap-advanced"><details open><summary>進階顏色</summary><div class="ap-grid">${keys.map((k,i)=>'<label>'+titles[i]+' <input aria-label="'+titles[i]+'" type="color" data-key="'+k+'"></label>').join('')}</div></details>
  <details><summary>按鈕文字（滑鼠停留會顯示原名）</summary><div class="ap-grid">${Object.entries(buttons).map(([k,n])=>'<label>'+n+'<input maxlength="16" data-label="'+k+'"></label>').join('')}</div></details></div>
  <details><summary>自訂外觀使用說明與 AI 配色</summary>
  <p>先選起點再改主色。簡單模式自動配色，進階可逐色調整。圖片 PNG、JPG、WebP 每張至多 4 MB、每邊 4096、總像素 8388608。按套用後 15 秒內選保留，否則復原。可從系統匣恢復明亮。教學圖使用預設外觀。</p>
  <p>只複製配色範本給 AI，不含圖片。貼回結果後先預覽。離線分享整組請用匯出檔案。</p>
  <div class="ap-row"><button id="ap-prompt">複製提示詞</button><button id="ap-template">匯出 AI 範本</button><button id="ap-feedback">複製給 AI</button></div>
  <textarea id="ap-ai" aria-label="AI 結果" placeholder="請在此貼上純 JSON"></textarea><button id="ap-paste">貼上 AI 結果</button></details>
  <div class="ap-row ap-foot"><button id="ap-import">匯入檔案</button><button id="ap-export">匯出檔案</button><button class="primary" id="ap-apply">套用</button></div>`;
  const q=id=>panel.querySelector('#ap-'+id);
  const all=sel=>[...panel.querySelectorAll(sel)];
  function preview(){
    paint(q('preview'),edit);
    q('example').textContent=edit.labels.refresh||buttons.refresh;
    const problems=issues(edit.colors);
    for(const el of all('[data-key]')){
      el.setAttribute('aria-invalid',String(problems.some(x=>x.key===el.dataset.key||x.bg===el.dataset.key)));
    }
    const warnings=problems.map(({key,bg,ratio,min})=>titles[keys.indexOf(key)]+' ('+key+') / '+titles[keys.indexOf(bg)]+' ('+bg+') '+(Math.floor(ratio*100)/100).toFixed(2)+'，至少 '+min+':1');
    if(similarStatus(edit.colors))warnings.push('狀態色近似，請對照圖示與文字');
    q('check').textContent=warnings.join('；')||'文字與控制框對比通過';
    for(const input of all('[data-key]'))input.value=edit.colors[input.dataset.key];
    q('pictures').replaceChildren();
    for(const [k,n] of Object.entries(slots)){
      const src=edit.images[k];
      if(!src&&edit.art==='blank')continue;
      const img=new Image();
      img.alt=n;
      img.src=src?'data:image/png;base64,'+src:'../assets/'+({banner:'花朵',portrait:'手持手機',decoration:'枝葉'})[k]+'.webp';
      q('pictures').append(img);
    }
  }
  function load(item,editing=null){
    old=editing;
    edit=structuredClone(item);
    q('list').replaceChildren(new Option('新增／匯入',''),...state.list.map(t=>new Option(t.name,t.name)));
    q('list').value=old||'';
    q('remove').disabled=!old;
    q('art').value=edit.art;
    q('name').value=edit.name;
    q('color').value=edit.colors.accent;
    q('dark').checked=edit.base==='dark';
    q('mode').value=item.name?'advanced':'simple';
    q('advanced').hidden=!item.name;
    for(const input of all('[data-label]'))input.value=edit.labels[input.dataset.label]??buttons[input.dataset.label];
    q('error').textContent='';
    q('ai').value='';
    preview();
  }
  function fresh(){
    load({format:'photo-inbox-pack',version:1,name:'',art:'blank',base:'light',colors:palette('#975221'),labels:{},order:{},images:{}});
  }
  function auto(){
    edit.base=q('dark').checked?'dark':'light';
    edit.colors=palette(q('color').value,edit.base);
    preview();
    q('check').prepend('已由主色自動推算，調整文字與控制框對比。');
  }
  function fail(err){
    q('error').textContent=err.message.replace(/^.*Error: /,'')+'。已維持原本外觀';
    q('error').scrollIntoView({block:'center'});
  }
  function reset(){
    ++epoch;
    for(const d of document.querySelectorAll('dialog.theme-question[open]'))d.close();
    panel.close();
    state.active=null;state.official='light';restore();
    try{localStorage.setItem('photo-inbox.display.theme','light');}catch{}
  }
  api.onAppearanceReset(reset);
  tag.onclick=()=>{
    if(working)return;
    if(current)load(current,current.name);else fresh();
    openPanel();
    if(state.warning)q('error').textContent=state.warning;
  };
  panel.oninput=e=>{
    const el=e.target;
    if(el===q('name'))edit.name=el.value;
    if(el===q('color')||el===q('dark'))auto();
    if(el.dataset.key){
      edit.colors[el.dataset.key]=el.value;
      if(el.dataset.key==='accent')q('color').value=el.value;
      preview();
    }
    if(el.dataset.label){edit.labels[el.dataset.label]=el.value;preview();}
  };
  q('list').onchange=e=>{
    const name=e.target.value;
    if(name)load(state.list.find(t=>t.name===name),name);else fresh();
  };
  q('mode').onchange=()=>{
    q('advanced').hidden=q('mode').value==='simple';
    if(q('advanced').hidden){
      edit.labels={};
      for(const input of all('[data-label]'))input.value=buttons[input.dataset.label];
      auto();
    }
  };
  q('art').onchange=e=>{
    const art=e.target.value;
    edit.art=art;
    if(art==='blank'){q('dark').checked=false;auto();return;}
    const sample=document.createElement('div');
    sample.dataset.theme=art;
    if(art==='light'){
      // 讀取樣式表原始值，避免繼承目前的自訂顏色。
      const rule=[...document.styleSheets].flatMap(sheet=>[...sheet.cssRules]).find(r=>r.selectorText===':root');
      for(const k of keys)sample.style.setProperty('--'+k,rule.style.getPropertyValue('--'+k));
    }
    sample.className='ap-sample';
    document.body.append(sample);
    const css=getComputedStyle(sample);
    const ctx=document.createElement('canvas').getContext('2d');
    for(const k of keys){
      ctx.fillStyle=css.getPropertyValue('--'+k).trim().slice(0,7);
      edit.colors[k]=ctx.fillStyle;
    }
    sample.remove();
    edit.base=art==='dark'?'dark':'light';
    q('dark').checked=art==='dark';
    q('color').value=edit.colors.accent;
    preview();
  };
  panel.oncancel=e=>{if(working)e.preventDefault();};
  panel.onclick=async e=>{
    const b=e.target.closest('button');
    if(!b||working)return;
    const turn=epoch;
    working=true;
    try{
      const {base,image,clear}=b.dataset;
      const id=b.id.slice(3);
      if(id==='close')return panel.close();
      if(id==='new'){
        if(state.list.length>=5)throw Error('最多五組，請先刪除一組');
        fresh();return;
      }
      if(id==='adjust')return auto();
      if(id==='example')return;
      if(id==='feedback')return await call('copy',q('error').textContent+' '+q('check').textContent);
      q('error').textContent='';
      if(base||id==='reset'){
        state=await call('official',base||'light');
        restore();panel.close();return;
      }
      if(id==='remove'){
        if(await ask('刪除此組外觀？')){
          state=await call('delete',{old});restore();fresh();
        }
        return;
      }
      if(image||clear){
        if(clear)delete edit.images[clear];
        else{
          const value=await call('image');
          if(value&&turn===epoch)edit.images[image]=value;
        }
        return preview();
      }
      if(id==='import'||id==='paste'){
        if(id==='paste'&&q('ai').value.length>32000)throw Error('AI 文字超過 32000 字');
        let data;
        if(id==='import')data=await call('import');
        else{
          try{data=JSON.parse(q('ai').value);}
          catch{throw Error('請貼上完整的 JSON，移除說明和程式碼框');}
          validate(data);
        }
        if(!data||turn!==epoch)return;
        if(data.format==='photo-inbox-pack')load(data);
        else load({...data,format:'photo-inbox-pack',art:'blank',images:{}});
        return;
      }
      if(id==='prompt'||id==='template'){
        const sample=toAI({...edit,name:edit.name||'我的配色'});
        validate(sample);
        if(id==='template')await call('template',sample);
        else await call('copy','只回傳純 JSON，保留所有欄位、format、version 和按鈕代號。name 限 1～24 字，不用官方名。base 為 light 或 dark。colors 25 色用 # 加六碼，文字對比至少 4.5，控制框至少 3。按鈕名稱不重複、限 16 字。order 保持空物件。禁止程式、網址和圖片。範本：'+JSON.stringify(sample));
        q('check').textContent='已準備 AI 範本，請將 AI 回覆貼在下方。';
        return;
      }
      if(!['apply','export'].includes(id))return;
      validate(edit,'pack');
      if(id==='export'){
        if(await ask('圖片會一起給出去，請確認沒有人臉、個資或未授權的圖。確定匯出？'))await call('export',edit);
        return;
      }
      if(!old&&state.list.length>=5)throw Error('最多五組，請先刪除一組');
      if(state.list.some(t=>t.name===edit.name&&t.name!==old))throw Error('已有同名外觀，請改名');
      if(issues(edit.colors).length&&!await ask('部分顏色對比不足，仍要試用？'))return;
      panel.close();
      apply(edit);
      if(await ask('保留這組外觀？15 秒內未確認會自動還原。',15)&&turn===epoch){
        state=await call('save',{old,item:edit});
      }
      restore();
    }catch(err){
      restore();
      if(!panel.open&&turn===epoch)openPanel();
      fail(err);
    }finally{working=false;}
  };
}
