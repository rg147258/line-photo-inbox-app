import {spawn as nativeSpawn,execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
const run=promisify(execFile);
export function localPort(text,pid){
 if(!Number.isSafeInteger(pid)||pid<1)return null;
 const rows=text.split(/\r?\n/).map(s=>s.trim().split(/\s+/)).filter(r=>r[0]==='TCP'&&r[2]==='0.0.0.0:0'&&Number(r[4])===pid&&/^127\.0\.0\.1:\d+$/.test(r[1]));
 return rows.length===1?Number(rows[0][1].split(':')[1]):null;
}
async function ownerPort(proc){
 if(!proc.pid||process.platform!=='win32'||proc.exitCode!=null)return null;
 const {stdout}=await run(path.join(process.env.SystemRoot,'System32','netstat.exe'),['-ano','-p','tcp'],{timeout:3000,windowsHide:true,maxBuffer:4194304});
 return localPort(stdout,proc.pid);
}

// 預設不啟動外部程序。真正 Quick Tunnel 須另有執行授權，測試只注入 mock spawn。
export function createTunnelController({line, executable = 'cloudflared', spawn, allowNetwork = false, metricsFetcher, resolvePort = ownerPort, onBaseUrl = () => {}, retryDelays = [5000, 15000, 60000, 300000], startupTimeoutMs = 60000, setTimer = setTimeout, clearTimer = clearTimeout, setStartupTimer = setTimeout, clearStartupTimer = clearTimeout, setProbeTimer = setInterval, clearProbeTimer = clearInterval, now = Date.now} = {}) {
  const launch = spawn || (allowNetwork ? nativeSpawn : null);
  const readMetrics = metricsFetcher || (allowNetwork ? fetch : null);
  const state = {tunnel: 'stopped', webhook: 'unknown', credentials: 'unknown', error: null};
  let child = null, output = '', queue = Promise.resolve(), generation = 0, lastBase = null, probe = Promise.resolve(), probeTimer = null, retryTimer = null, startupTimer = null, failures = 0, config = null;
  const safeCode=(error,fallback)=>/^LINE_HTTP_\d{3}$/.test(error?.code||'')?error.code:fallback;
  const retryDelay=attempt=>retryDelays[Math.min(attempt-1,retryDelays.length-1)]??300000;
  const clearRetryState=()=>{delete state.retryAttempt;delete state.retryAt;};
  const clearProbe=()=>{if(probeTimer)clearProbeTimer(probeTimer);probeTimer=null;};
  const clearStartup=()=>{if(startupTimer)clearStartupTimer(startupTimer);startupTimer=null;};
  const cancelRetry=()=>{if(retryTimer){clearTimer(retryTimer);retryTimer=null;}};
  function enqueue(base, currentGeneration) {
    lastBase=base;
    queue = queue.then(async () => {
      if (currentGeneration !== generation) return;
      state.webhook = 'updating';
      try {
        const endpoint = `${base}/webhook`;
        try{await line.updateWebhook(endpoint);}catch(error){throw Object.assign(error,{webhookCode:safeCode(error,'WEBHOOK_UPDATE_FAILED')});}
        let result;try{result=await line.readWebhook();}catch(error){throw Object.assign(error,{webhookCode:safeCode(error,'WEBHOOK_READBACK_FAILED')});}
        if (currentGeneration !== generation) return;
        if (result.endpoint !== endpoint) throw Error('WEBHOOK_READBACK_MISMATCH');
        state.credentials = 'accepted';
        state.webhook = result.active === false ? 'inactive' : 'configured';
        state.error = null;
        await onBaseUrl(base);
      } catch (error) {
        if (currentGeneration !== generation) return;
        state.webhook = 'failed';
        state.credentials = /401|403|CREDENTIAL/.test(error.code || error.message) ? 'rejected' : 'unknown';
        // 不保存例外全文：可能含憑證、限時連結或實際 tunnel 網址。
        state.error = error.webhookCode||(/READBACK_MISMATCH/.test(error.message)?'WEBHOOK_READBACK_MISMATCH':'WEBHOOK_UPDATE_FAILED');
      }
    });
    return queue;
  }
  function discovered(text,currentGeneration){
    const matches=[...String(text).matchAll(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com/gi)],base=matches.at(-1)?.[0]?.toLowerCase();
    if(base&&currentGeneration===generation&&base!==lastBase){clearStartup();failures=0;clearRetryState();state.tunnel='running';state.error=null;enqueue(base,currentGeneration);}return base;
  }
  async function probeQuickTunnel(currentGeneration){
    if(!readMetrics||currentGeneration!==generation||lastBase)return;
    try{
      const proc=child;
      if(!proc)return;
      const port=await resolvePort(proc);
      if(!Number.isInteger(port)||port<1||port>65535||child!==proc||lastBase||currentGeneration!==generation)return;
      const response=await readMetrics('http://127.0.0.1:'+port+'/quicktunnel',{redirect:'error',signal:AbortSignal.timeout(2000)});
      if(!response.ok)return;
      const body=await response.text();
      if(await resolvePort(proc)!==port)return;
      if(child===proc&&!lastBase&&currentGeneration===generation)discovered(body,currentGeneration);
    }catch{/* cloudflared metrics 尚未就緒，稍後重試 */}
  }
  function scheduleRetry(currentGeneration,code){
    if(currentGeneration!==generation||!config)return;
    clearStartup();clearProbe();child=null;lastBase=null;output='';failures+=1;
    const delay=retryDelay(failures);state.tunnel='retrying';state.webhook='unreachable';state.error=code;state.retryAttempt=failures;state.retryAt=now()+delay;
    retryTimer=setTimer(()=>{retryTimer=null;if(currentGeneration===generation&&config)spawnAttempt();},delay);retryTimer?.unref?.();
  }
  function failed(currentGeneration,code){
    if(currentGeneration!==generation)return;
    const retryGeneration=++generation;scheduleRetry(retryGeneration,code);
  }
  function spawnAttempt({reconnecting=false}={}){
      if (!config||child) return;
      cancelRetry();clearStartup();clearProbe();clearRetryState();lastBase=null;output='';
      const currentGeneration=++generation;let finished=false;
      state.tunnel='starting';if(!reconnecting)state.error=null;
      const finish=(code,{kill=false}={})=>{
        if(finished||generation!==currentGeneration)return;
        finished=true;clearStartup();clearProbe();const running=child;child=null;lastBase=null;output='';
        if(kill){try{running?.kill();}catch{}}
        failed(currentGeneration,code);
      };
      try {
        child = launch(executable, ['tunnel', '--url', config.local, '--no-autoupdate'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false});
      } catch { finish('TUNNEL_START_FAILED'); return; }
      const launched=child;
      const read = chunk => {
        if (generation !== currentGeneration||finished) return;
        output = (output + chunk.toString('utf8')).slice(-8192);
        discovered(output,currentGeneration);
      };
      launched.stdout?.on('data', read); launched.stderr?.on('data', read);
      probe=probeQuickTunnel(currentGeneration);probeTimer=setProbeTimer(()=>{probe=probeQuickTunnel(currentGeneration);},1000);probeTimer?.unref?.();
      startupTimer=setStartupTimer(()=>finish('TUNNEL_START_TIMEOUT',{kill:true}),startupTimeoutMs);startupTimer?.unref?.();
      launched.once('error',()=>finish('TUNNEL_START_FAILED',{kill:true}));
      launched.once('exit',()=>finish('TUNNEL_EXITED'));
  }
  function restartNow(){
    cancelRetry();clearStartup();clearProbe();const running=child;child=null;++generation;lastBase=null;output='';
    if(running){try{running.kill();}catch{}}
    spawnAttempt({reconnecting:true});
  }
  return {
    start({enabled = false, localUrl} = {}) {
      if (!enabled) { config=null;state.tunnel = 'disabled'; return; }
      if (child) throw Error('TUNNEL_ALREADY_STARTED');
      if (!launch) throw Error('TUNNEL_NETWORK_DISABLED');
      const local = new URL(localUrl);
      if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || !local.port || local.username || local.password || local.pathname !== '/' || local.search || local.hash) throw Error('TUNNEL_LOCAL_URL_INVALID');
      config={local:local.origin};spawnAttempt();
    },
    stop() { config=null;++generation;cancelRetry();clearStartup();clearProbe();const running=child;child=null;running?.kill();output='';lastBase=null;failures=0;clearRetryState();state.tunnel='stopped';state.webhook='unreachable';state.error=null; },
    status() { return structuredClone(state); },
    async retryWebhook(){if(state.tunnel!=='running'||!child||!lastBase){state.webhook='reconnecting';state.error='WEBHOOK_URL_UNAVAILABLE';if(config)restartNow();return structuredClone(state);}await enqueue(lastBase,generation);return structuredClone(state);},
    async settled() { await probe;await queue; }
  };
}
