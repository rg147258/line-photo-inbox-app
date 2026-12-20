import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {createController} from '../photo-inbox/desktop/controller.mjs';

test('更換憑證未重啟時禁止選單重建，不呼叫仍持有舊token的服務',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-fix1-controller-'));
 const service=createPhotoService({appData:path.join(root,'app'),destination:path.join(root,'receipts')});
 let calls=0;service.rebuildRichMenu=async()=>{calls++;throw Error('舊憑證不得被使用');};
 const controller=createController({service,folder:root,dialogs:{},openFile:async()=>{},credentials:{status:async()=>({stored:true,restartRequired:true})}});
 try{await assert.rejects(controller.invoke('richMenu.rebuild'),/新憑證已儲存.*重新啟動/);assert.equal(calls,0);}finally{await service.close();}
});

test('Bug B 後台顯示 Webhook 代碼並提供重新設定操作',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-webhook-controller-'));
 const service=createPhotoService({appData:path.join(root,'app'),destination:path.join(root,'receipts'),accountId:'U'+'a'.repeat(32)});let calls=0;
 service.reconfigureWebhook=async()=>{calls++;};
 const controller=createController({service,folder:root,dialogs:{},openFile:async()=>{},credentials:{status:async()=>({stored:true,restartRequired:false})}});
 try{await controller.invoke('webhook.reconfigure');assert.equal(calls,1);}finally{await service.close();}
 const ui=await readFile(new URL('../photo-inbox/desktop/ui.js',import.meta.url),'utf8');
 assert.match(ui,/Webhook 錯誤代碼/);assert.match(ui,/重新設定 Webhook/);assert.match(ui,/webhook\.reconfigure/);
 const verifier=await readFile(new URL('../photo-inbox/desktop/verify-buttons.mjs',import.meta.url),'utf8');assert.match(verifier,/clickAction\('webhook\.reconfigure'\)/);assert.match(verifier,/WEBHOOK_URL_UNAVAILABLE/);
 const preload=await readFile(new URL('../photo-inbox/desktop/preload.cjs',import.meta.url),'utf8');assert.match(preload,/'webhook\.reconfigure'/);
});
