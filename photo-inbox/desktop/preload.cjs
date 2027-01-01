const {contextBridge,ipcRenderer}=require('electron');
const allowed=new Set(['appearance','report.preview','report.open','report.copy','report.cancel','state','import.choose','import.scan','import.preview','import.start','import.status','import.cancel','import.retry','import.history','autoStart.set','receipts.list','destination.recheck','destination.open','richMenu.rebuild','webhook.reconfigure','document.notice','document.tutorial','service.restart','user.save','drawing.toggle','drawing.choose','drawing.add','drawing.scan','drawing.status','drawing.grant','group.save','settings.preview','settings.save','folder.choose','credentials.save','template.save','template.new','template.clone','template.delete','template.default','template.import','template.export','logo.choose','preview','file.open','file.location','errors.export','update.check','update.install']);
for(const op of ['login.apply','login.restore','release.install','release.ignore','release.cancel'])allowed.add(op);
contextBridge.exposeInMainWorld('photoInbox',Object.freeze({
 invoke:(op,p={})=>{if(!allowed.has(op))return Promise.reject(Error('不允許的管理操作'));return ipcRenderer.invoke('photo-inbox:manage',op,p);},
 onAppearanceReset:listener=>ipcRenderer.on('appearance:reset',()=>listener()),
 onReleaseUpdate:listener=>{ipcRenderer.on('photo-inbox:release',(_event,value)=>listener(value));},
}));
