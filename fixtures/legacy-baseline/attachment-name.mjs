import path from 'node:path';
export function attachmentName(message) {
  if (!/^\d+$/.test(message.id)) throw Error('訊息 ID 格式不符');
  if(message.type!=='file') return message.id+({image:'.jpg',video:'.mp4',audio:'.m4a'}[message.type]||'.bin');
  let name=path.win32.basename(String(message.fileName||'attachment.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'');
  if(!name)name='attachment.bin';
  const ext=path.extname(name).slice(0,20);
  if(name.length>110)name=path.basename(name,path.extname(name)).slice(0,110-ext.length)+ext;
  return message.id+'_'+name;
}
