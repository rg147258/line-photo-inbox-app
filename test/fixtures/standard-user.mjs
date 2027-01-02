import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const marker='LPI_STANDARD_USER_TEST';

// 登入版拒絕以管理員身分更新，雲端建置機卻固定是管理員。
// 遇到管理員身分時，改用同一帳號的一般權限重跑同一項測試，不略過、也不放寬產品檢查。
export function rerunAsStandardUser(t,file,name,timeout=300000){
 mkdirSync('verification',{recursive:true});
 const work=mkdtempSync(path.join(realpathSync.native('verification'),'standard-user-'));
 const launcher=path.join(work,'StandardUser.exe');
 const csc=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const built=spawnSync(csc,['/nologo','/utf8output','/codepage:65001','/platform:x64',`/out:${launcher}`,
  fileURLToPath(new URL('./standard-user.cs',import.meta.url))],{encoding:'utf8',windowsHide:true,timeout:60000});
 assert.equal(built.status,0,[built.error,built.stdout,built.stderr].filter(Boolean).join('\n'));
 const {status:identity,stdout:user}=spawnSync(launcher,[],{encoding:'utf8',windowsHide:true,timeout:30000});
 assert.ok((identity===0||identity===3)&&/^S-1-[\d-]+$/.test(user),'無法判斷執行身分');
 if(process.env[marker]){
  assert.equal(identity,0,'降為一般權限後仍是管理員');
  return false;
 }
 // LPI_FORCE_STANDARD_USER 讓一般電腦也能走一次降權路徑。
 if(identity===0&&!process.env.LPI_FORCE_STANDARD_USER)return false;
 if(identity===3){
  // 管理員建立的資料夾不一定讓一般權限寫入，只開放這個測試用資料夾給同一帳號。
  const grant=spawnSync(path.join(process.env.WINDIR,'System32','icacls.exe'),[path.dirname(work),'/grant',`*${user}:(OI)(CI)F`],{encoding:'utf8',windowsHide:true});
  assert.equal(grant.status,0,grant.stdout+grant.stderr);
 }
 const env={...process.env,[marker]:'1'};
 delete env.NODE_TEST_CONTEXT;
 const pattern='^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$';
 const result=spawnSync(launcher,[process.execPath,'--test-reporter=tap','--test-name-pattern='+pattern,file],
  {encoding:'utf8',env,windowsHide:true,timeout,maxBuffer:16*1024*1024});
 const report=[result.error,result.stdout,result.stderr].filter(Boolean).join('\n');
 assert.equal(result.status,0,report);
 // 名稱打錯會變成零項也算成功，所以要確定真的跑過且沒有略過。
 assert.match(result.stdout,/^# pass 1\r?$/m,report);
 assert.match(result.stdout,/^# skipped 0\r?$/m,report);
 t.diagnostic('以一般使用者權限重跑通過\n'+result.stdout);
 return true;
}
