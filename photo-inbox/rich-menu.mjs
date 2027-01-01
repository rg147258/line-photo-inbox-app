import {readFile} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const clone=value=>JSON.parse(JSON.stringify(value));
export const richMenuDefinition=Object.freeze({
 size:{width:2500,height:843},selected:true,chatBarText:'拍照與設定',
 areas:[
  {bounds:{x:0,y:0,width:834,height:843},action:{type:'postback',label:'拍傳照片',data:'photo:start'}},
  {bounds:{x:834,y:0,width:833,height:843},action:{type:'postback',label:'浮水印設定',data:'watermark:settings'}},
  {bounds:{x:1667,y:0,width:833,height:843},action:{type:'postback',label:'使用說明',data:'help'}}
 ]
});

export const drawingEntryData='drawing:start';
export const drawingDisabledReply='圖面查詢目前沒有開啟。';
const drawingMenuDefinition={
 ...richMenuDefinition,
 areas:[
  richMenuDefinition.areas[0].action,
  {type:'postback',label:'查圖面',data:drawingEntryData},
  ...richMenuDefinition.areas.slice(1).map(area=>area.action)
 ].map((action,index)=>({bounds:{x:index*625,y:0,width:625,height:843},action}))
};
export const richMenuForDrawings=enabled=>enabled?drawingMenuDefinition:richMenuDefinition;

function pngCheck(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<24||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.readUInt32BE(16)!==2500||bytes.readUInt32BE(20)!==843||bytes.length>1000000)throw Error('RICH_MENU_IMAGE_INVALID');
}
function sameMenu(actual,expected){
 return actual?.name===expected.name&&actual?.size?.width===expected.size.width&&actual?.size?.height===expected.size.height&&actual?.selected===expected.selected&&actual?.chatBarText===expected.chatBarText&&isDeepStrictEqual(actual.areas,expected.areas);
}
function oldOwnedMenu(candidate,{owner,botHash,fingerprint,currentId}){
 const name=/^LINEPhotoInbox\/([a-f0-9]{32})\/([a-f0-9]{16})\/([a-f0-9]{24})$/.exec(candidate?.name||'');
 return name?.[1]===owner&&name[2]===botHash&&name[3]!==fingerprint&&candidate.richMenuId!==currentId&&/^richmenu-[A-Za-z0-9_-]{1,160}$/.test(candidate.richMenuId||'');
}
function safeFailure(error,stage){
 const code=/^LINE_HTTP_\d{3}$/.test(error?.code||'')?error.code:
  ['LINE_NETWORK_DISABLED','LINE_CREDENTIAL_MISSING','LINE_RESULT_UNKNOWN','RICH_MENU_IMAGE_INVALID','RICH_MENU_REMOTE_INVALID','RICH_MENU_IMAGE_MISMATCH','RICH_MENU_CONFIRMATION_FAILED'].includes(error?.code||error?.message)?(error.code||error.message):'RICH_MENU_OPERATION_FAILED';
 const reason=stage==='cleanup'?(error?.defaultChanged?'預設選單已變更，已停止舊版清理，請重新核對後重試':`新版圖文選單與預設已確認，但舊版選單清理未完成，請稍後重試${/^LINE_HTTP_/.test(code)?'（LINE '+code.slice(-3)+'）':''}`):
  code==='LINE_CREDENTIAL_MISSING'?'尚未填入 LINE 憑證':
  ['LINE_HTTP_401','LINE_HTTP_403'].includes(code)?'LINE 憑證無效或權限不足，請修正憑證後重啟服務':
  code==='LINE_NETWORK_DISABLED'?'本次連線已停用，尚未連接 LINE':
  code==='LINE_RESULT_UNKNOWN'?'網路中斷或結果未明，請稍後重新建立；會先核對既有選單':
  code==='RICH_MENU_IMAGE_INVALID'?'隨包選單圖片格式、尺寸或容量不正確':
  code==='RICH_MENU_IMAGE_MISMATCH'?'既有選單圖片與本版不同，未覆寫圖片，請檢查安裝檔':
  code==='RICH_MENU_CONFIRMATION_FAILED'?'LINE 尚未確認圖片或預設選單，請稍後重試':
  /^LINE_HTTP_/.test(code)?`LINE 回應錯誤（${code.slice(-3)}），請檢查連線後重試`:'選單處理未完成，請檢查安裝檔與連線後重試';
 return {state:code==='LINE_NETWORK_DISABLED'?'disabled':'failed',stage,code,reason,...(stage==='cleanup'?{defaultReady:!error?.defaultChanged,cleanupPending:true}:{})};
}

// 只有 provision 在新版附圖／預設讀回後才清理精確本 owner 的舊指紋。
// 沒有 unlink；解除安裝不呼叫此流程，仍保留 LINE 選單與預設關聯。
// 每次先列出遠端精確標記，包含「建立回應遺失」時也先找回原選單。
export function createRichMenuManager({db,line,imagePath=new URL('./assets/rich-menu.png',import.meta.url),
 drawingEnabled=()=>false,loadImage=readFile,now=Date.now}={}){
 db.exec('CREATE TABLE IF NOT EXISTS photo_rich_menu_owner(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL);');
 let row=db.prepare('SELECT owner FROM photo_rich_menu_owner WHERE id=1').get();
 if(!row){const owner=randomBytes(16).toString('hex');db.prepare('INSERT OR IGNORE INTO photo_rich_menu_owner VALUES(1,?)').run(owner);row=db.prepare('SELECT owner FROM photo_rich_menu_owner WHERE id=1').get();}
 if(!/^[a-f0-9]{32}$/.test(row.owner))throw Error('RICH_MENU_OWNER_INVALID');
 const owner=row.owner;
 db.exec('CREATE TABLE IF NOT EXISTS photo_rich_menu_layout(id INTEGER PRIMARY KEY CHECK(id=1),layout INTEGER NOT NULL CHECK(layout IN (0,3,4)));');
 const saveLayout=db.prepare('INSERT INTO photo_rich_menu_layout VALUES (1,?) ON CONFLICT(id) DO UPDATE SET layout=excluded.layout');
 // A database from before the drawing menu supported only the three-area layout.
 let applied=db.prepare('SELECT layout FROM photo_rich_menu_layout WHERE id=1').get()?.layout??3;
 function recordLayout(layout){saveLayout.run(layout);applied=layout;}
 const desiredLayout=()=>drawingEnabled()?4:3;
 const changed={state:'uncreated',stage:'selection',code:null,reason:'選單還沒更新，請按『重新建立圖文選單』'};
 let state={state:'uncreated',stage:'credentials',code:null,reason:'尚未建立圖文選單'},pending=null,queued=null;
 const supported=['botInfo','listRichMenus','createRichMenu','richMenuImage','uploadRichMenuImage','defaultRichMenu','setDefaultRichMenu','deleteRichMenu'].every(method=>typeof line?.[method]==='function');
 function status(){
  const layout=desiredLayout(),needsRebuild=layout!==applied;
  return {...(needsRebuild&&state.state==='ready'?changed:state),layout,needsRebuild};
 }
 async function provision(layout){
  const enabled=layout===4;
  const definition=richMenuForDrawings(enabled);
  const requireCurrent=()=>{if(layout!==desiredLayout())throw Error('RICH_MENU_SELECTION_CHANGED');};
  let stage='credentials';
  try{
   if(!supported)throw Object.assign(Error('LINE_NETWORK_DISABLED'),{code:'LINE_NETWORK_DISABLED'});
   state={state:'checking',stage,code:null,reason:'正在核對 LINE 圖文選單'};
   const bot=await line.botInfo();
   if(!/^U[a-f0-9]{32}$/i.test(bot?.userId||''))throw Error('RICH_MENU_REMOTE_INVALID');
   const bytes=Buffer.from(await loadImage(enabled?new URL('./assets/rich-menu-drawing.png',import.meta.url):imagePath));pngCheck(bytes);
   // 同一安裝、同一機器人、相同圖片／動作只會採用同一完整標記。
   const fingerprint=digest(Buffer.concat([Buffer.from(JSON.stringify(definition)),bytes])).slice(0,24),botHash=digest(bot.userId).slice(0,16);
   const menu={...clone(definition),name:`LINEPhotoInbox/${owner}/${botHash}/${fingerprint}`};
   requireCurrent();
   stage='list';state={...state,stage};
   const listed=await line.listRichMenus();
   if(!Array.isArray(listed?.richmenus))throw Error('RICH_MENU_REMOTE_INVALID');
   const owned=listed.richmenus.filter(candidate=>sameMenu(candidate,menu));
   let remote=owned[0];
   if(!remote){
    requireCurrent();
    stage='create';state={...state,stage};remote=await line.createRichMenu(menu);
   }
   const id=remote?.richMenuId;
   if(!/^richmenu-[A-Za-z0-9_-]{1,160}$/.test(id||''))throw Error('RICH_MENU_REMOTE_INVALID');
   stage='image';state={...state,stage};
   let existing;
   try{existing=await line.richMenuImage(id);}catch(error){if(error.status!==404)throw error;}
   if(existing){if(digest(existing)!==digest(bytes))throw Error('RICH_MENU_IMAGE_MISMATCH');}
   else{
    requireCurrent();
    await line.uploadRichMenuImage(id,bytes);
    if(digest(await line.richMenuImage(id))!==digest(bytes))throw Error('RICH_MENU_CONFIRMATION_FAILED');
   }
   stage='default';state={...state,stage};let current;
   try{current=await line.defaultRichMenu();}catch(error){if(error.status!==404)throw error;}
   requireCurrent();
   // Once the default may change, retain the rebuild prompt across a lost response or restart.
   if(applied!==layout&&applied!==0)recordLayout(0);
   if(current?.richMenuId!==id){await line.setDefaultRichMenu(id);if((await line.defaultRichMenu())?.richMenuId!==id)throw Error('RICH_MENU_CONFIRMATION_FAILED');}
   requireCurrent();
   // 未確認新版圖片與預設，絕不執行刪除。重新列出可復原上次清理中斷。
   stage='cleanup';state={...state,stage,defaultReady:true};
   const fresh=await line.listRichMenus();if(!Array.isArray(fresh?.richmenus))throw Error('RICH_MENU_REMOTE_INVALID');
   const stale=fresh.richmenus.filter(candidate=>oldOwnedMenu(candidate,{owner,botHash,fingerprint,currentId:id}));
   let cleaned=0;
   for(const candidate of stale){
    // 若別的管理操作換掉預設，停止清理，不能刪當前預設或冒稱新版仍為預設。
    if((await line.defaultRichMenu())?.richMenuId!==id)throw Object.assign(Error('RICH_MENU_CONFIRMATION_FAILED'),{defaultChanged:true});
    requireCurrent();
    try{await line.deleteRichMenu(candidate.richMenuId);}catch(error){if(error.status!==404)throw error;}
    cleaned++;
   }
   requireCurrent();
   if(applied!==layout)recordLayout(layout);
   state={state:'ready',stage:'complete',code:null,reason:'圖文選單已建立並設為預設，舊版清理完成',defaultReady:true,cleanupPending:false,cleaned,checkedAt:now()};
  }catch(error){state={...(error.message==='RICH_MENU_SELECTION_CHANGED'?changed:safeFailure(error,stage)),checkedAt:now()};}
  return status();
 }
 function ensure(){
  const layout=desiredLayout();
  if(!pending){
   pending={layout,task:provision(layout).finally(()=>{pending=null;})};
   return pending.task;
  }
  if(pending.layout===layout)return pending.task;
  queued??=pending.task.then(()=>{queued=null;return ensure();});
  return queued;
 }
 return {status,ensure,async idle(){await (queued??pending?.task);}};
}
