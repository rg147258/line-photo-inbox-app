import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,symlinkSync,renameSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {D_LAYOUT,D_HOME,executionPaths,profilePath,protectStorage,storageGuard,packageLayout} from '../photo-inbox/installer/independent.mjs';
import {writePayloadPackage} from '../photo-inbox/installer/payload-version.mjs';
import {createFolderImporter} from '../photo-inbox/folder-import.mjs';
import {createPhotoService} from '../photo-inbox/service.mjs';

const repo=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const source=name=>readFileSync(path.join(repo,'photo-inbox',name),'utf8');
const tmp=()=>mkdtempSync(path.join(os.tmpdir(),'pi-44-'));
const anchor='C:\\Program Files\\LINEPhotoInbox.Volume';
const payload=path.win32.join(anchor,'Disk','LINEPhotoInbox','App','versions','0.6.2');
const args={layout:D_LAYOUT,version:'0.6.2',root:D_HOME+'\\Data',executable:payload+'\\node.exe'};
const fixture=()=>{
 const folder=tmp(),home=path.join(folder,'LINEPhotoInbox'),anchor=path.join(folder,'entry');
 for(const dir of [home,anchor,...['Data','App','Profiles'].map(a=>path.join(home,a))])mkdirSync(dir);
 const context={home,anchor,protectedRoots:[home,anchor],verify:()=>true};
 return {context,folder,home,anchor};
};

test('#44 專用安裝包才選取 D 模式，拒絕任意來源或版本',async()=>{
 const directory=tmp(),source=path.join(directory,'source.json'),destination=path.join(directory,'app.json');
 writeFileSync(source,JSON.stringify({version:'0.0.0',photoInboxLayout:D_LAYOUT}));
 await writePayloadPackage({source,destination,version:'0.6.2'});
 assert.equal(packageLayout(destination),undefined);
 await writePayloadPackage({source,destination,version:'0.6.2',layout:D_LAYOUT});
 assert.equal(packageLayout(destination),D_LAYOUT);
 await assert.rejects(writePayloadPackage({source,destination,version:'0.6.2',layout:'other'}));
 assert.equal(executionPaths({...args,root:undefined,layout:undefined,executable:'node'}),null);
 const expected=anchor+'\\Disk\\LINEPhotoInbox\\App\\ServiceHost.exe';
 assert.equal(executionPaths(args).host,expected);
 assert.equal(executionPaths({...args,desktop:true,executable:payload+'\\electron\\electron.exe'}).host,expected);
 for(const patch of [{root:undefined},{root:'C:\\ProgramData\\LINEPhotoInbox'},{layout:undefined},{layout:'other'},
  {version:'0.6.1'},{desktop:true},{executable:D_HOME+'\\App\\versions\\0.6.2\\node.exe'},
  {executable:args.executable.replace('Disk','Other')},{executable:args.executable.replace('C:', 'D:')},
  {executable:args.executable.replace('Disk','Disk\\..\\Disk')}])assert.throws(()=>executionPaths({...args,...patch}),/INSTALL_D_CONTEXT/);
});

test('#44 帳號偏好限制固定位置和單一雜湊名稱，不回退 AppData',()=>{
 const valid=D_HOME+'\\Profiles\\user-'+'a'.repeat(64);
 assert.equal(profilePath(valid),valid);
 for(const invalid of [valid+'\n',valid+' ',valid+'\\..\\other',valid.replace('Profiles','App'),valid.replace('D:','C:'),valid.slice(0,-1),null]){
  assert.throws(()=>profilePath(invalid),/INSTALL_D_CONTEXT/);
 }
 const main=source('desktop/main.mjs');
 const pos=main.indexOf('bindProfile(app,profile)');
 assert.ok(pos>0&&pos<main.indexOf('app.requestSingleInstanceLock()')&&pos<main.indexOf('app.whenReady()'));
 assert.ok(main.includes("if(independent)throw Error('D 槽獨立模式"));
 assert.ok(main.includes('RELEASE_PUBLIC_KEY&&!independent'));
});

test('#44 實體資料夾更換或掛載別名失聯必須持續停止',()=>{
 const {context,home,folder,anchor}=fixture(),volume=path.join(anchor,'Disk');
 mkdirSync(volume);
 const ctx={...context,volume,alias:home};
 const verify=storageGuard(ctx);
 assert.equal(verify(),true);
 const data=path.join(home,'Data');
 renameSync(data,path.join(folder,'old-data'));
 mkdirSync(data);
 assert.throws(verify,/INSTALL_D_CONTEXT/);
 renameSync(data,path.join(folder,'other-data'));
 renameSync(path.join(folder,'old-data'),data);
 assert.throws(verify,/INSTALL_D_CONTEXT/);
 const resumed=storageGuard(ctx);assert.equal(resumed(),true);
 renameSync(volume,path.join(folder,'offline'));
 assert.throws(resumed,/INSTALL_D_CONTEXT/);
 const forged={...ctx,volume:anchor,alias:anchor};
 assert.throws(storageGuard(forged),/INSTALL_D_CONTEXT/);
});

test('#44 排除整棵專用目錄、掛載入口、實體連結和不存在的尾段，保留近似名稱',()=>{
 const {context,home,folder,anchor}=fixture();
 const alias=path.join(folder,'shortcut');
 symlinkSync(path.join(home,'Profiles'),alias,'junction');
 const bad=[home,folder,anchor,path.join(home,'App'),path.join(home,'Data'),path.join(home,'Profiles'),
  path.join(home,'other','new'),path.join(alias,'new','tail'),path.join(anchor,'Disk','outside')];
 if(process.platform==='win32')bad.push(home.toLowerCase(),home+'\\Data.\\sub',home+'\\Data:stream','\\\\?\\'+home,home+'\\..\\LINEPhotoInbox\\test');
 for(const target of bad)assert.throws(()=>protectStorage(context,target),/存檔位置/);
 for(const target of [home+'-photos',path.join(folder,'outside','new')])assert.equal(protectStorage(context,target),target);
 assert.deepEqual(readdirSync(path.join(home,'Profiles')),[]);
});

test('#44 合成收件重查已設定位置，連結改指時不寫入，復原後收件內容不變',async t=>{
 const {context,home,folder}=fixture();
 const out=path.join(folder,'receipts'),offline=path.join(folder,'saved-receipts');
 mkdirSync(out);writeFileSync(path.join(out,'old.jpg'),'old-image');
 const service=createPhotoService({appData:path.join(folder,'db'),destination:out,allowNetwork:false,
  line:{download:async()=>new Response('image44'),reply:async()=>{}},assertReceipt:target=>protectStorage(context,target)});
 const core=service.core;t.after(()=>core.close());
 core.setUser('fixture-44',{name:'測試',state:'approved'});
 assert.throws(()=>core.settings.updateGlobal({destination:path.join(home,'Profiles')}),/存檔位置/);
 assert.equal(core.settings.getGlobal().destination,out);
 renameSync(out,offline);symlinkSync(path.join(home,'Data'),out,'junction');
 assert.equal(core.checkDestination().paused,true);
 core.ingest([{type:'message',webhookEventId:'fixture-44',timestamp:Date.now(),source:{type:'user',userId:'fixture-44'},message:{id:'44',type:'image'}}]);
 await core.drain();assert.deepEqual(readdirSync(path.join(home,'Data')),[]);
 renameSync(out,path.join(folder,'old-link'));renameSync(offline,out);
 assert.equal(core.checkDestination().paused,false);await core.drain();
 assert.equal(readFileSync(path.join(out,'old.jpg'),'utf8'),'old-image');
 const row=core.records()[0];assert.equal(row.status,'saved');assert.equal(readFileSync(row.original_path,'utf8'),'image44');
 assert.deepEqual(readdirSync(path.join(home,'Data')),[]);
});

test('#44 中途出現的同名暫存檔不覆蓋、不刪除',async t=>{
 const {context,folder}=fixture();
 const root=path.join(folder,'receipts');mkdirSync(root);
 let injected;
 const service=createPhotoService({allowNetwork:false,appData:path.join(folder,'db'),destination:root,
  line:{download:async()=>new Response('fixture'),reply:async()=>{}},
  assertReceipt:target=>{
   protectStorage(context,target);
   if(!injected&&target.endsWith('.part')){
    writeFileSync(target,'other file',{flag:'wx'});injected=target;
   }
  }});
 const core=service.core;t.after(()=>core.close());
 core.setUser('fixture-44',{name:'測試',state:'approved'});
 core.ingest([{type:'message',webhookEventId:'fixture-44-other',timestamp:Date.now(),source:{type:'user',userId:'fixture-44'},message:{id:'44-temp',type:'image'}}]);
 await core.drain();
 assert.ok(injected);
 assert.equal(readFileSync(injected,'utf8'),'other file');
 assert.notEqual(core.records()[0].status,'saved');
});

test('#44 資料夾匯入同時拒絕保護目錄當來源或作為改指後的目的地',async t=>{
 const {context,home,folder,anchor}=fixture();
 const outside=path.join(folder,'source'),receipts=path.join(folder,'receipts');
 mkdirSync(outside);mkdirSync(receipts);
 const service=createPhotoService({allowNetwork:false,appData:path.join(folder,'db'),destination:receipts,line:{reply:async()=>{}}});
 let root=receipts;
 const importer=createFolderImporter({db:service.core.db,getDestination:()=>root,protectedRoots:context.protectedRoots,
  assertReceipt:target=>protectStorage(context,target)});
 t.after(async()=>{await importer.shutdown();service.core.close();});
 const scan=source=>importer.scan({source,group:'合成群組',album:'測試相簿'});
 for(const source of [home,path.join(home,'Profiles'),anchor,folder])await assert.rejects(scan(source),/請先確認來源|重疊/);
 const alias=path.join(folder,'alias');symlinkSync(path.join(home,'Data'),alias,'junction');
 for(const target of [path.join(home,'Data'),path.join(home,'App'),anchor,alias]){
  root=target;
  await assert.rejects(scan(outside),/請先確認來源|重疊/);
 }
 assert.deepEqual(readdirSync(path.join(home,'Data')),[]);
 assert.deepEqual(readdirSync(path.join(home,'App')),[]);
});

test('#44 C# 權限與掛載規則、隔離暫存檔還原及原照不變',{skip:process.platform!=='win32'},t=>{
 const csc=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const refs=['System','System.Core','System.Windows.Forms','System.Drawing','System.Security','System.ServiceProcess','System.Web.Extensions','System.IO.Compression','System.IO.Compression.FileSystem','Microsoft.CSharp'];
 const exe=path.join(tmp(),'native44.exe'),options={windowsHide:true,encoding:'utf8',timeout:30000};
 execFileSync(csc,['/nologo','/platform:x64','/target:exe','/define:D_DRIVE','/main:Issue44NativeTests','/out:'+exe,
  ...refs.map(ref=>'/reference:'+ref+'.dll'),path.join(repo,'photo-inbox','installer','native.cs'),path.join(repo,'photo-inbox','installer','independent.cs'),
  path.join(repo,'test','fixtures','photo-inbox-issue44-native.test.cs')],options);
 const result=execFileSync(exe,[],options);t.diagnostic(result.trim());assert.match(result,/PASS issue44 checks=\d+/);
 assert.ok(Number(result.match(/PASS issue44 checks=(\d+)/)[1])>=118);
});
