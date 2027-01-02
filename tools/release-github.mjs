import {spawnSync} from 'node:child_process';

export function gh(args,input){
 const result=spawnSync('gh',args,{
  input,encoding:'utf8',windowsHide:true,timeout:15*60_000,maxBuffer:4*1024*1024,
  stdio:[input===undefined?'ignore':'pipe','pipe','ignore'],
  env:{...process.env,GH_PROMPT_DISABLED:'1'},
 });
 if(result.status!==0||result.error)throw Error('GitHub CLI 失敗。');
 return result.stdout;
}

export function githubApi(run,endpoint,...args){
 return JSON.parse(run(['api','--hostname','github.com',endpoint,...args]));
}

export function githubPages(run,endpoint){
 const pages=githubApi(run,endpoint,'--paginate','--slurp');
 if(!Array.isArray(pages)||!pages.length)throw Error('GitHub 清單無法核對。');
 return pages;
}
