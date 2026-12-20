// Isolated, explicitly selected GUI verification data. Never loaded in normal use.
export async function seed(service){
 const c=service.core,now=Date.now();
 c.setUser('synthetic-approved',{name:'示範使用者甲',state:'approved'});
 c.setUser('synthetic-pending',{name:'示範待核准',state:'pending'});
 c.setUser('synthetic-disabled',{name:'示範停用者',state:'disabled'});
 c.setGroup('synthetic-group',{name:'合成示範群組',enabled:true});
 c.db.prepare("UPDATE inbox_groups SET joined=1,notice='sent' WHERE id=?").run('synthetic-group');
 c.ingest([{webhookEventId:'synthetic-text',timestamp:now,source:{type:'user',userId:'synthetic-approved'},type:'message',message:{id:'synthetic-message',type:'text',text:'合成示範收件，非真實工地資料。'}}]);
 await c.drain();
 c.ingest([{webhookEventId:'synthetic-failure',timestamp:now,source:{type:'group',groupId:'synthetic-group',userId:'synthetic-approved'},type:'message',message:{id:'synthetic-image',type:'image'}}]);
 await c.drain();
 const t=c.settings.getTemplate('default');t.fields.find(f=>f.id==='project').defaultValue='合成示範工程';t.fields.find(f=>f.id==='location').defaultValue='地下一層／排水查驗';c.settings.saveTemplate(t);
}
