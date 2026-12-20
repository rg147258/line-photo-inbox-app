export const keys = ('paper surface rail-bg wash ink muted line control-line accent accent-deep on-accent selection disabled disabled-ink track thumb success success-bg warning warning-bg warning-edge error error-bg error-edge backdrop').split(' ');
export const buttons = {
  'document.notice':'開啟使用前須知','document.tutorial':'LINE 官方帳號申請與設定教學',
  'update.check':'檢查更新','update.install':'更新',
  'release.install':'下載並更新','release.ignore':'這版先不要','release.cancel':'取消',
  'import.choose':'選擇資料夾','import.scan':'掃描並預覽','import.start':'匯入',
  'import.retry':'只重試失敗的','import.history':'查看',
  refresh:'重新整理', 'destination.recheck':'重新檢查', 'destination.open':'開啟檔案位置',
  'errors.export':'匯出錯誤紀錄','webhook.reconfigure':'重新設定 Webhook','go.receipts':'查看全部收件',
  'group.new':'新增群組（預設停用）','folder.choose':'選擇資料夾','settings.preview':'存前預覽',
  'settings.save':'儲存設定','credentials.save':'加密儲存憑證','service.restart':'套用新憑證並重啟服務',
  'field.restore':'＋ 加回欄位','template.new':'建立','template.clone':'複製','template.delete':'刪除',
  'template.default':'設為全體預設','template.import':'匯入','template.export':'匯出',
  'template.save':'儲存樣板','field.add':'＋ 自訂文字欄位','logo.choose':'選擇 PNG LOGO',
  'logo.clear':'清除 LOGO','richMenu.rebuild':'重新建立圖文選單'
};
export const slots = {banner:'頁首',portrait:'人物',decoration:'裝飾'};
export const bases = {light:'明亮',dark:'深暗',warm:'護眼'};
const hex = /^#[a-f0-9]{6}$/i;
const rgb = color => color.slice(1).match(/../g).map(x=>parseInt(x,16));
function mix(a,b,t) {
  const target=rgb(b);
  return '#'+rgb(a).map((v,i)=>Math.round(v+(target[i]-v)*t).toString(16).padStart(2,'0')).join('');
}
export function similarStatus(colors) {
  const names=['success','warning','error'];
  return names.some((n,i)=>names.slice(i+1).some(other=>{
    const a=rgb(colors[n]),b=rgb(colors[other]);
    return Math.hypot(...a.map((v,j)=>v-b[j]))<48;
  }));
}
function luminance(color) {
  return rgb(color).reduce((sum,v,i)=>{
    const c=v/255;
    return sum+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
  },0);
}
export function contrast(a,b) {
  const x=luminance(a)+.05,y=luminance(b)+.05;
  return Math.max(x/y,y/x);
}
const surfaces=['paper','surface','rail-bg','wash','selection','disabled','success-bg','warning-bg','error-bg'];
const pairs = [
  ...['ink','muted','accent','accent-deep','success','warning','error','disabled-ink'].map(k=>[k,surfaces,4.5]),
  ['on-accent',['accent','accent-deep'],4.5],
  ...['control-line','thumb','warning-edge','error-edge'].map(k=>[k,[...surfaces,'track'],3])
];
export function issues(colors) {
  return pairs.flatMap(([key,backgrounds,min])=>{
    const bg=backgrounds.reduce((a,b)=>contrast(colors[key],colors[a])<contrast(colors[key],colors[b])?a:b);
    const ratio=contrast(colors[key],colors[bg]);
    return ratio<min?[{key,bg,ratio,min}]:[];
  });
}
export function palette(main,base='light') {
  if(!hex.test(main))throw Error('主色須為 # 加六碼');
  const [paper,ink]=base==='dark'?['#000000','#ffffff']:['#ffffff','#000000'];
  const tint=t=>mix(paper,main,t);
  const colors={paper:tint(.04),surface:tint(.015),'rail-bg':tint(.1),wash:tint(.08),ink,muted:mix(ink,paper,.24),
    line:tint(.25),'control-line':mix(ink,paper,.32),accent:main,'accent-deep':mix(main,ink,.15),
    'on-accent':paper,selection:tint(.15),disabled:tint(.09),'disabled-ink':mix(ink,paper,.24),
    track:tint(.12),thumb:mix(ink,paper,.28),backdrop:ink};
  for(const [key,c] of Object.entries({success:'#168761',warning:'#c28615',error:'#cf3643'})){
    colors[key]=mix(c,main,.18);
    colors[key+'-bg']=mix(paper,c,.12);
    if(key!=='success')colors[key+'-edge']=mix(c,ink,.35);
  }
  for(const [key,bgs,min] of pairs){
    const initial=colors[key];
    for(let n=1;n<=20 && bgs.some(k=>contrast(colors[key],colors[k])<min);n++)
      colors[key]=mix(initial,key==='on-accent'?paper:ink,n/20);
  }
  return colors;
}
function fields(obj,allowed,where) {
  if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error(where+' 必須是物件');
  for(const k of Object.keys(obj))if(!allowed.includes(k))throw Error(where+' 不支援欄位 '+k.slice(0,48));
}
function validText(s,k,n){
  if(typeof s!=='string'||!s.trim()||/^[\s\u200b-\u200f\ufeff]+$/.test(s)||s.trim()!==s||Array.from(s).length>n||/[<>:{};\/\\\x00-\x1f\u202a-\u202e\u2066-\u2069]|www\.|url\s*\(/i.test(s))
    throw Error(k+' 限 1 到 '+n+' 字，不含空白首尾、程式或網址');
}
export function validate(t,kind='ai'){
  const pack=kind==='pack';
  fields(t,['format','version','name','base','colors','labels','order',...(pack?['art','images']:[])],'外觀');
  if(t.format!==(pack?'photo-inbox-pack':'photo-inbox-theme')||t.version!==1)throw Error('format 或 version 不符，請使用第 1 版範本');
  validText(t.name,'name',24);
  if([...Object.keys(bases),...Object.values(bases)].includes(t.name.normalize('NFKC').toLowerCase()))throw Error('name 不能和官方配色同名');
  if(!['light','dark'].includes(t.base))throw Error('base 只能是 light 或 dark');
  fields(t.colors,keys,'colors');
  for(const k of keys)if(typeof t.colors[k]!=='string'||!hex.test(t.colors[k]))throw Error('colors.'+k+' 須為 # 加六碼');
  fields(t.labels,Object.keys(buttons),'labels');
  const used=new Set();
  for(const [k,label] of Object.entries(buttons)){
    if(Object.hasOwn(t.labels,k))validText(t.labels[k],'labels.'+k,16);
    const section=k.startsWith('import.')?'import':k.startsWith('release.')?'release':'main';
    const value=section+':'+(t.labels[k]??label).normalize('NFKC').toLowerCase();
    if(used.has(value))throw Error('labels.'+k+' 和其他按鈕同名');
    used.add(value);
  }
  fields(t.order,[],'order（第一階段請留空）');
  if(pack){
    if(!['blank',...Object.keys(bases)].includes(t.art))throw Error('外觀起點不符');
    fields(t.images,Object.keys(slots),'images');
  }
  return t;
}
export function toAI(t){
  const {name,base,colors,labels,order}=t;
  return {format:'photo-inbox-theme',version:1,name,base,colors,labels:{...buttons,...labels},order};
}
