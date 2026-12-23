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

const webhookErrorCodes = new Set([
  'LINE_RESULT_UNKNOWN', 'LINE_CREDENTIAL_MISSING', 'LINE_NETWORK_DISABLED', 'ACCOUNT',
  'WEBHOOK_OCCUPIED', 'WEBHOOK_INVALID', 'WEBHOOK_URL_INVALID', 'ERR_INVALID_URL',
  'ORIGINAL_INVALID', 'WRONG_BACKUP', 'OUTSIDE', 'LINK',
  'READBACK_FAILED', 'WEBHOOK_READBACK_FAILED', 'WEBHOOK_READBACK_MISMATCH'
]);
function webhookFailure(error, fallback) {
  const original = error?.code || error?.message;
  if (typeof original === 'string' && /^LINE_HTTP_\d{3}(?![\s\S])/.test(original)) {
    return {code: original, retry: /^LINE_HTTP_(400|408|429|5\d{2})$/.test(original)};
  }
  if (webhookErrorCodes.has(original)) {
    return {code: original, retry: ['LINE_RESULT_UNKNOWN', 'READBACK_FAILED', 'WEBHOOK_READBACK_FAILED', 'WEBHOOK_READBACK_MISMATCH'].includes(original)};
  }
  // 未帶代碼的讀回例外（例如回應無法解析）可以依發生階段辨識。
  return {code: fallback, retry: fallback === 'WEBHOOK_READBACK_FAILED' && !error?.code &&
    (error?.constructor === Error || error instanceof SyntaxError)};
}

// 預設不啟動外部程序。真正 Quick Tunnel 須另有執行授權，測試只注入 mock spawn。
export function createTunnelController({line, executable = 'cloudflared', spawn, allowNetwork = false, metricsFetcher, resolvePort = ownerPort, onBaseUrl = () => {}, retryDelays = [5000, 15000, 60000, 300000], webhookRetryDelays = [5000, 15000, 30000, 60000, 300000], startupTimeoutMs = 60000, setTimer = setTimeout, clearTimer = clearTimeout, setStartupTimer = setTimeout, clearStartupTimer = clearTimeout, setProbeTimer = setInterval, clearProbeTimer = clearInterval, now = Date.now} = {}) {
  const launch = spawn || (allowNetwork ? nativeSpawn : null);
  const readMetrics = metricsFetcher || (allowNetwork ? fetch : null);
  const state = {tunnel: 'stopped', webhook: 'unknown', credentials: 'unknown', error: null};
  let child = null, output = '', queue = Promise.resolve(), generation = 0, lastBase = null, probe = Promise.resolve(), probeTimer = null, retryTimer = null, startupTimer = null, failures = 0, config = null;
  let webhookRetryTimer = null, webhookFailures = 0, webhookRevision = 0;
  const retryDelay=attempt=>retryDelays[Math.min(attempt-1,retryDelays.length-1)]??300000;
  const clearRetryState=()=>{delete state.retryAttempt;delete state.retryAt;};
  const clearProbe=()=>{if(probeTimer)clearProbeTimer(probeTimer);probeTimer=null;};
  const clearStartup=()=>{if(startupTimer)clearStartupTimer(startupTimer);startupTimer=null;};
  const cancelRetry=()=>{if(retryTimer){clearTimer(retryTimer);retryTimer=null;}};
  const clearWebhookRetryState = () => {delete state.webhookRetryAttempt;delete state.webhookRetryAt;};
  function resetWebhookRetry() {
    if (webhookRetryTimer !== null) clearTimer(webhookRetryTimer);
    webhookRetryTimer = null;
    webhookFailures = 0;
    clearWebhookRetryState();
  }
  function invalidateWebhook() {
    webhookRevision += 1;
    resetWebhookRetry();
  }
  function currentWebhook(currentGeneration, revision) {
    return currentGeneration === generation && revision === webhookRevision && child && state.tunnel === 'running';
  }
  function scheduleWebhookRetry(base, currentGeneration, revision) {
    const attempt = ++webhookFailures;
    const delay = webhookRetryDelays[Math.min(attempt - 1, webhookRetryDelays.length - 1)] ?? 300000;
    state.webhookRetryAttempt = attempt;
    state.webhookRetryAt = now() + delay;
    const timer = setTimer(() => {
      if (webhookRetryTimer !== timer || !currentWebhook(currentGeneration, revision)) return;
      webhookRetryTimer = null;
      enqueue(base, currentGeneration, revision);
    }, delay);
    webhookRetryTimer = timer;
    timer?.unref?.();
  }
  function enqueue(base, currentGeneration, revision = webhookRevision) {
    queue = queue.then(async () => {
      if (!currentWebhook(currentGeneration, revision)) return;
      clearWebhookRetryState();
      state.webhook = 'updating';
      state.error = null;
      let fallback = 'WEBHOOK_UPDATE_FAILED';
      try {
        const endpoint = `${base}/webhook`;
        await line.updateWebhook(endpoint);
        if (!currentWebhook(currentGeneration, revision)) return;
        fallback = 'WEBHOOK_READBACK_FAILED';
        const result = await line.readWebhook();
        if (!currentWebhook(currentGeneration, revision)) return;
        if (result?.endpoint !== endpoint) throw Error('WEBHOOK_READBACK_MISMATCH');
        fallback = null;
        state.credentials = 'accepted';
        state.webhook = result.active === false ? 'inactive' : 'configured';
        resetWebhookRetry();
        await onBaseUrl(base);
      } catch (error) {
        if (!currentWebhook(currentGeneration, revision)) return;
        state.webhook = 'failed';
        // 只公開安全代碼，例外原文可能含憑證或實際網址。
        const failure = fallback ? webhookFailure(error, fallback) : {code: 'WEBHOOK_UPDATE_FAILED', retry: false};
        state.credentials = ['LINE_HTTP_401', 'LINE_HTTP_403', 'LINE_CREDENTIAL_MISSING'].includes(failure.code) ? 'rejected' : 'unknown';
        state.error = failure.code;
        if (failure.retry) scheduleWebhookRetry(base, currentGeneration, revision);
      }
    });
    return queue;
  }
  function discovered(text,currentGeneration){
    const matches=[...String(text).matchAll(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com/gi)],base=matches.at(-1)?.[0]?.toLowerCase();
    if(base&&currentGeneration===generation&&base!==lastBase){invalidateWebhook();lastBase=base;clearStartup();failures=0;clearRetryState();state.tunnel='running';state.error=null;enqueue(base,currentGeneration);}return base;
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
    const retryGeneration=++generation;invalidateWebhook();scheduleRetry(retryGeneration,code);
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
    invalidateWebhook();cancelRetry();clearStartup();clearProbe();const running=child;child=null;++generation;lastBase=null;output='';
    if(running){try{running.kill();}catch{}}
    spawnAttempt({reconnecting:true});
  }
  return {
    start({enabled = false, localUrl} = {}) {
      if (!enabled) { invalidateWebhook();config=null;state.tunnel = 'disabled'; return; }
      if (child) throw Error('TUNNEL_ALREADY_STARTED');
      if (!launch) throw Error('TUNNEL_NETWORK_DISABLED');
      const local = new URL(localUrl);
      if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || !local.port || local.username || local.password || local.pathname !== '/' || local.search || local.hash) throw Error('TUNNEL_LOCAL_URL_INVALID');
      config={local:local.origin};spawnAttempt();
    },
    stop() { config=null;++generation;invalidateWebhook();cancelRetry();clearStartup();clearProbe();const running=child;child=null;running?.kill();output='';lastBase=null;failures=0;clearRetryState();state.tunnel='stopped';state.webhook='unreachable';state.error=null; },
    status() { return structuredClone(state); },
    async retryWebhook(){if(state.tunnel!=='running'||!child||!lastBase){state.webhook='reconnecting';state.error='WEBHOOK_URL_UNAVAILABLE';if(config)restartNow();return structuredClone(state);}invalidateWebhook();await enqueue(lastBase,generation);return structuredClone(state);},
    async settled() { await probe;await queue; }
  };
}
