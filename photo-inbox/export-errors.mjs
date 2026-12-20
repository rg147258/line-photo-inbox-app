// Only the export projection is changed. Stored diagnostic values remain intact.
// The negative lookahead is an absolute end check (unlike $, which accepts a final newline).
const codePattern=/^[A-Z][A-Z0-9_]{1,63}(?![\s\S])/;
const legacyReplyCodes=['sent','not_attempted','missing_token','expired','already_used','unknown','failed_or_unknown','image_unavailable'];
const safeReplyCodes=['PUBLIC_IMAGE_TOO_LARGE','PUBLIC_IMAGE_PREVIEW_TOO_LARGE','PUBLIC_BASE_URL_INVALID','PUBLIC_IMAGE_NOT_READY','PUBLIC_IMAGE_FORMAT_UNSUPPORTED','PUBLIC_IMAGE_PROCESSING_FAILED','PUBLIC_IMAGE_STAGING_UNAVAILABLE','PUBLIC_IMAGE_CLEANUP_FAILED','IMAGE_PUBLISHER_UNAVAILABLE'];
const replyCodes=new Map([...legacyReplyCodes.map(value=>[value,value.toUpperCase()]),...safeReplyCodes.map(value=>[value,value])]);
const stageCodes=new Map(['credentials','list','create','image','default','cleanup','complete'].map(value=>[value,value.toUpperCase()]));
export function sanitizeErrorExport(row){
 let redactedCount=0;
 function code(value,field){
  if(value===null)return null;
  if(typeof value==='string'){
   if(field==='reply'&&replyCodes.has(value))return replyCodes.get(value);
   if(field==='stage'&&stageCodes.has(value))return stageCodes.get(value);
   if(field==='error'&&value.startsWith('浮水印失敗:')){
    const suffix=value.slice('浮水印失敗:'.length),normalized='WATERMARK_FAILED_'+suffix;
    if(codePattern.test(suffix)&&codePattern.test(normalized))return normalized;
   }
   if(codePattern.test(value))return value;
  }
  redactedCount++;return 'OTHER_ERROR';
 }
 // Fixed metadata is produced by the caller; never spread database rows into this object.
 const result={version:row.version,id:row.id,received:row.received,error:code(row.error,'error')};
 for(const field of ['reply','destinationChange','stage'])if(Object.hasOwn(row,field))result[field]=code(row[field],field);
 return {...result,redactedCount};
}
