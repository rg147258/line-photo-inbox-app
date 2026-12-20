import {spawn} from 'node:child_process';
import path from 'node:path';
import {completedUpdate} from './client.mjs';

// 舊版受保護 payload 的原生元件不隨後台關閉，並沿用 Setup 原本的 /S 流程。
export async function launchReleaseSetup(host,installer,sha256){
 await new Promise((resolve,reject)=>{
  const child=spawn(host,['--release-setup',path.basename(installer),sha256],
   {windowsHide:true,stdio:'ignore',shell:false,detached:true});
  child.once('error',()=>reject(Error('無法啟動更新包')));
  child.once('exit',code=>code===0?resolve():reject(Error('安裝程式未完成更新')));
 });
}

export async function installRelease(root,currentVersion,installer,update,host){
 await launchReleaseSetup(host,installer,update.sha256);
 return completedUpdate(root,currentVersion,update.version);
}
