import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import executable from 'electron';
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(executable,[fileURLToPath(new URL('./main.mjs',import.meta.url)),...process.argv.slice(2)],{env,stdio:'inherit',windowsHide:true});
child.on('error',()=>{console.error('本機桌面後台無法啟動');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code??1;});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
