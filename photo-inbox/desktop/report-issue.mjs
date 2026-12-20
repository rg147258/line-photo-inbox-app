// No production destination in this source snapshot. Only the offline formatter uses this reserved origin.
export const REPORT_ISSUE_ENABLED=false;
export const REPORT_URL_LIMIT=2000;
export const REPORT_FIXTURE_URL='https://feedback.invalid/test/inbox/issues/new';
const template='feedback.yml';
const fieldsText=fields=>`小幫手版本：${fields.version}\nWindows：${fields.windows}\n最近錯誤：${fields.errors}`;

// rows must come from service.exportErrors / the existing transfer.errors endpoint.
export function buildIssueReport({version,windows,rows},urlLimit=REPORT_URL_LIMIT){
 const fields={version:typeof version==='string'&&version.length<=64&&/^\d+\.\d+\.\d+(?:[-.][a-zA-Z0-9]+)*(?![\s\S])/.test(version)?version:'未載',windows:typeof windows==='string'&&windows.length<=32&&/^\d+\.\d+\.\d+(?:\.\d+)?(?![\s\S])/.test(windows)?windows:'未載',errors:''};
 const counts=new Map();
 for(const row of [...rows].sort((a,b)=>b.received-a.received)){
  for(const code of new Set([row.error,row.reply,row.destinationChange])){
   if(!code||code==='SENT'||code==='NOT_ATTEMPTED')continue;
   // Defensive shape check only; privacy policy stays at the existing export exit.
   if(typeof code!=='string'||!/^[A-Z][A-Z0-9_]{1,63}(?![\s\S])/.test(code))throw Error('無法準備回報內容');
   if(!counts.has(code)&&counts.size>=5)continue;
   counts.set(code,(counts.get(code)||0)+1);
  }
 }
 const errors=[...counts].map(([code,count])=>`${code} ×${count}`);
 let url;
 do{
  fields.errors=errors.join('\n')||'無';
  const query=new URLSearchParams({template,...fields});
  url=REPORT_FIXTURE_URL+'?'+query;
  if(url.length<=urlLimit)break;
  if(!errors.length)throw Error('無法準備回報內容');
  errors.pop();
 }while(true);
 return Object.freeze({text:fieldsText(fields),url});
}

export function createIssueReporter({enabled=REPORT_ISSUE_ENABLED,readReport,openBrowser,writeClipboard}){
 let report=null;
 return {enabled,async invoke(op,p={}){
  if(!enabled)throw Error('不允許的管理操作');
  if(!p||typeof p!=='object'||Array.isArray(p)||Reflect.ownKeys(p).length)throw Error('不允許的回報參數');
  if(op==='report.preview'){report=null;report=buildIssueReport(await readReport());return {text:report.text};}
  if(op==='report.cancel'){report=null;return true;}
  if(!report)throw Error('請先預覽回報內容');
  if(op==='report.copy'){await writeClipboard(report.text);return true;}
  if(op==='report.open'){
   try{await openBrowser(report.url);return true;}catch{throw Error('無法打開瀏覽器，請按［複製內容］傳給作者');}
  }
  throw Error('不允許的管理操作');
 }};
}
