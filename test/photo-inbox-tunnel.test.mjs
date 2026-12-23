import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, readFileSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {createTunnelController} from '../photo-inbox/tunnel.mjs';
import {createLineAdapter} from '../photo-inbox/transport.mjs';
import {createPhotoService} from '../photo-inbox/service.mjs';
import {managedLine, protectServiceLine} from '../photo-inbox/desktop/channel-guard.mjs';
import {connectionSeverity} from '../photo-inbox/desktop/summary.mjs';

function mockSpawn() {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.emit('exit', 0); };
  const calls = [];
  return {child, calls, spawn: (...args) => { calls.push(args); return child; }};
}
function retryHarness() {
  const timers = [];
  return {
    timers,
    setTimer(fn, delay) { const timer = {fn, delay, active: true, unrefed: false, unref() { this.unrefed = true; }}; timers.push(timer); return timer; },
    clearTimer(timer) { if (timer) timer.active = false; },
    runNext() { const timer = timers.find(item => item.active); assert.ok(timer, '預期有待執行的重試計時器'); timer.active = false; timer.fn(); return timer; }
  };
}
function sequencedSpawn() {
  const children = [], calls = [];
  return {
    children,
    calls,
    spawn(...args) {
      calls.push(args);
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.killCalls = 0; child.kill = () => { child.killCalls += 1; child.emit('exit', 0); };
      children.push(child); return child;
    }
  };
}
test('A09 disabled tunnel never spawns; default real launch denied', () => {
  const mock = mockSpawn(); const controller = createTunnelController({spawn: mock.spawn});
  controller.start({enabled: false}); assert.equal(mock.calls.length, 0); assert.equal(controller.status().tunnel, 'disabled');
  assert.throws(() => createTunnelController().start({enabled: true, localUrl: 'http://127.0.0.1:8000'}), /TUNNEL_NETWORK_DISABLED/);
});
test('A09 mock Quick Tunnel parses split output, updates changed webhook and reads it back', async () => {
  const mock = mockSpawn(), updates = [], roots = []; let endpoint;
  const line = {updateWebhook: async value => { endpoint = value; updates.push(value); }, readWebhook: async () => ({endpoint, active: true})};
  const controller = createTunnelController({spawn: mock.spawn, line, onBaseUrl: base => roots.push(base)});
  controller.start({enabled: true, localUrl: 'http://127.0.0.1:8000'});
  assert.equal(mock.calls[0][2].windowsHide, true); assert.equal(mock.calls[0][2].shell, false);
  mock.child.stderr.emit('data', Buffer.from('https://synthetic-'));
  mock.child.stderr.emit('data', Buffer.from('first.trycloudflare.com\n'));
  await controller.settled();
  assert.equal(controller.status().webhook, 'configured');
  mock.child.stdout.emit('data', Buffer.from('https://synthetic-second.trycloudflare.com\n'));
  await controller.settled();
  assert.deepEqual(updates, ['https://synthetic-first.trycloudflare.com/webhook', 'https://synthetic-second.trycloudflare.com/webhook']);
  assert.equal(roots.length, 2);
  assert.ok(!JSON.stringify(controller.status()).includes('trycloudflare'));
  controller.stop(); assert.equal(controller.status().webhook, 'unreachable');
});
test('Bug B cloudflared 只在本機 quicktunnel 端點提供網址時，仍依 LINE 官方格式更新並讀回',async()=>{
 const mock=mockSpawn(),calls=[];let endpoint='';
 const line=createLineAdapter({accessToken:'synthetic-token',fetcher:async(url,options={})=>{
  calls.push({url,method:options.method||'GET',body:options.body});
  if(options.method==='PUT'){endpoint=JSON.parse(options.body).endpoint;return new Response('{}',{status:200,headers:{'content-type':'application/json'}});}
  return new Response(JSON.stringify({endpoint,active:true}),{status:200,headers:{'content-type':'application/json'}});
 }});
 const metricsFetcher=async url=>{assert.equal(url,'http://127.0.0.1:20241/quicktunnel');return new Response(JSON.stringify({hostname:'https://metrics-only.trycloudflare.com'}),{headers:{'content-type':'application/json'}});};
 const controller=createTunnelController({spawn:mock.spawn,line,metricsFetcher,resolvePort:async child=>child===mock.child?20241:null});controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 mock.child.stderr.emit('data',Buffer.from('cloudflared started; URL is available from the metrics endpoint\n'));
 await controller.settled();assert.equal(controller.status().webhook,'configured');assert.equal(controller.status().error,null);
 assert.deepEqual(calls.map(call=>[call.method,new URL(call.url).pathname]),[['PUT','/v2/bot/channel/webhook/endpoint'],['GET','/v2/bot/channel/webhook/endpoint']]);
 assert.equal(endpoint,'https://metrics-only.trycloudflare.com/webhook');controller.stop();
});

test('Bug B webhook 失敗保留代碼，手動重新設定可復原',async()=>{
 const mock=mockSpawn();let fail=true,endpoint;
 const line={updateWebhook:async value=>{if(fail)throw Object.assign(Error('LINE_HTTP_500'),{code:'LINE_HTTP_500'});endpoint=value;},readWebhook:async()=>({endpoint,active:true})};
 const controller=createTunnelController({spawn:mock.spawn,line});controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});mock.child.stderr.emit('data',Buffer.from('https://retry-button.trycloudflare.com\n'));await controller.settled();
 assert.equal(controller.status().webhook,'failed');assert.equal(controller.status().error,'LINE_HTTP_500');
 fail=false;await controller.retryWebhook();assert.equal(controller.status().webhook,'configured');assert.equal(controller.status().error,null);controller.stop();
});
test('Bug B 尚無 tunnel 網址時按重新設定，顯示可診斷代碼而非吞掉',async()=>{
 const mock=mockSpawn(),controller=createTunnelController({spawn:mock.spawn,line:{}});controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 await controller.retryWebhook();assert.equal(controller.status().webhook,'reconnecting');assert.equal(controller.status().error,'WEBHOOK_URL_UNAVAILABLE');controller.stop();
});
test('Issue 30 重現：cloudflared 啟動即退出會自動重連並完成 Webhook',async()=>{
 const mock=sequencedSpawn(),clock=retryHarness();let endpoint;
 const line={updateWebhook:async value=>{endpoint=value;},readWebhook:async()=>({endpoint,active:true})};
 const controller=createTunnelController({spawn:mock.spawn,line,retryDelays:[5000,15000,60000,300000],setTimer:clock.setTimer,clearTimer:clock.clearTimer,now:()=>Date.parse('2026-11-30T08:00:00Z')});
 controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 mock.children[0].emit('exit',1);
 assert.deepEqual(controller.status(),{tunnel:'retrying',webhook:'unreachable',credentials:'unknown',error:'TUNNEL_EXITED',retryAttempt:1,retryAt:Date.parse('2026-11-30T08:00:05Z')});
 await controller.retryWebhook();
 assert.equal(controller.status().webhook,'reconnecting');
 assert.equal(mock.calls.length,2,'按重新設定 Webhook 時應立即重開已停止的通道');
 mock.children[1].stderr.emit('data',Buffer.from('https://issue30-recovered.trycloudflare.com\n'));
 await controller.settled();
 assert.equal(controller.status().tunnel,'running');assert.equal(controller.status().webhook,'configured');assert.equal(controller.status().error,null);
 assert.equal(endpoint,'https://issue30-recovered.trycloudflare.com/webhook');
 controller.stop();
});
test('Issue 30：cloudflared 執行一段時間後退出，5 秒後只啟動一個新程序並重設 Webhook',async()=>{
 const mock=sequencedSpawn(),clock=retryHarness(),updates=[];let endpoint;
 const line={updateWebhook:async value=>{endpoint=value;updates.push(value);},readWebhook:async()=>({endpoint,active:true})};
 const controller=createTunnelController({spawn:mock.spawn,line,retryDelays:[5000,15000,60000,300000],setTimer:clock.setTimer,clearTimer:clock.clearTimer,now:()=>100000});
 controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});mock.children[0].stderr.emit('data',Buffer.from('https://issue30-before-exit.trycloudflare.com\n'));await controller.settled();
 assert.equal(controller.status().webhook,'configured');mock.children[0].emit('exit',1);
 assert.equal(controller.status().tunnel,'retrying');assert.equal(clock.timers[0].delay,5000);assert.equal(clock.timers[0].unrefed,true);
 clock.runNext();assert.equal(mock.calls.length,2);assert.equal(controller.status().tunnel,'starting');
 mock.children[0].stderr.emit('data',Buffer.from('https://stale-child.trycloudflare.com\n'));mock.children[0].emit('exit',1);
 assert.equal(controller.status().tunnel,'starting','舊世代事件不得影響新程序');assert.equal(mock.calls.length,2);
 mock.children[1].stdout.emit('data',Buffer.from('https://issue30-after-exit.trycloudflare.com\n'));await controller.settled();
 assert.equal(controller.status().tunnel,'running');assert.equal(controller.status().webhook,'configured');assert.equal(updates.length,2);controller.stop();
});
test('Issue 30 反例 1：退出後舊網址立即作廢，按重新設定會取消等待並立即重開',async()=>{
 const mock=sequencedSpawn(),clock=retryHarness(),updates=[];let endpoint;
 const line={updateWebhook:async value=>{endpoint=value;updates.push(value);},readWebhook:async()=>({endpoint,active:true})};
 const controller=createTunnelController({spawn:mock.spawn,line,retryDelays:[5000,15000],setTimer:clock.setTimer,clearTimer:clock.clearTimer,now:()=>300000});
 controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 mock.children[0].stderr.emit('data',Buffer.from('https://issue30-expired.trycloudflare.com\n'));await controller.settled();
 assert.deepEqual(updates,['https://issue30-expired.trycloudflare.com/webhook']);
 mock.children[0].emit('exit',1);
 assert.equal(controller.status().tunnel,'retrying');assert.equal(controller.status().webhook,'unreachable');
 await controller.retryWebhook();
 assert.equal(mock.calls.length,2,'通道沒在跑時必須立即重開，不可沿用舊網址');
 assert.equal(clock.timers[0].active,false,'等待中的遞增重試必須取消');
 assert.deepEqual(updates,['https://issue30-expired.trycloudflare.com/webhook'],'失效網址不得再次送給 LINE');
 assert.equal(controller.status().tunnel,'starting');assert.equal(controller.status().webhook,'reconnecting');
 mock.children[1].stderr.emit('data',Buffer.from('https://issue30-fresh.trycloudflare.com\n'));await controller.settled();
 assert.equal(controller.status().webhook,'configured');
 assert.deepEqual(updates,['https://issue30-expired.trycloudflare.com/webhook','https://issue30-fresh.trycloudflare.com/webhook']);
 mock.children[1].emit('exit',1);await controller.retryWebhook();mock.children[2].emit('error',Error('synthetic start failure'));
 assert.equal(controller.status().tunnel,'retrying');assert.equal(controller.status().webhook,'unreachable');
 await controller.retryWebhook();assert.equal(mock.calls.length,4,'啟動失敗後也必須捨棄舊網址並立即重開');
 assert.deepEqual(updates,['https://issue30-expired.trycloudflare.com/webhook','https://issue30-fresh.trycloudflare.com/webhook'],'啟動失敗後也不得重送舊網址');
 controller.stop();
});
test('Issue 30 反例 2：starting 可手動重開，逾時會 kill、遞增重試，舊世代與 stop 後 timer 都失效',async()=>{
 const mock=sequencedSpawn(),clock=retryHarness(),startupClock=retryHarness(),probeClock=retryHarness();
 const controller=createTunnelController({
  spawn:mock.spawn,line:{},startupTimeoutMs:1000,retryDelays:[5000,15000],
  setTimer:clock.setTimer,clearTimer:clock.clearTimer,setStartupTimer:startupClock.setTimer,clearStartupTimer:startupClock.clearTimer,
  setProbeTimer:probeClock.setTimer,clearProbeTimer:probeClock.clearTimer,now:()=>400000
 });
 controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 const staleTimeout=startupClock.timers.find(timer=>timer.delay===1000);assert.ok(staleTimeout,'必須排定可注入的啟動逾時');assert.equal(staleTimeout.unrefed,true);
 await controller.retryWebhook();assert.equal(mock.children[0].killCalls,1,'starting 時按重新設定也要結束卡住的程序');assert.equal(mock.calls.length,2);
 assert.equal(controller.status().tunnel,'starting');assert.equal(controller.status().webhook,'reconnecting');
 staleTimeout.fn();assert.equal(controller.status().tunnel,'starting','手動重開前的舊世代逾時不得影響新程序');assert.equal(mock.calls.length,2);
 const timeout=startupClock.timers.find(timer=>timer!==staleTimeout&&timer.delay===1000&&timer.active);assert.ok(timeout,'新程序必須有獨立啟動逾時');
 timeout.active=false;timeout.fn();
 assert.equal(mock.children[1].killCalls,1);assert.equal(controller.status().tunnel,'retrying');assert.equal(controller.status().error,'TUNNEL_START_TIMEOUT');
 const retry=clock.timers.find(timer=>timer.delay===5000&&timer.active);assert.ok(retry,'逾時後必須進入第 1 次遞增重試');
 retry.active=false;retry.fn();assert.equal(mock.calls.length,3);assert.equal(controller.status().tunnel,'starting');
 timeout.fn();assert.equal(controller.status().tunnel,'starting','逾時重試前的舊世代計時器不得影響新程序');assert.equal(mock.calls.length,3);
 controller.stop();const count=mock.calls.length;
 for(const timer of [...clock.timers,...startupClock.timers,...probeClock.timers])timer.fn();
 assert.equal(mock.calls.length,count,'stop 後重試、逾時與 probe timer 都不得再 spawn');assert.equal(controller.status().tunnel,'stopped');
 assert.equal([...clock.timers,...startupClock.timers,...probeClock.timers].some(timer=>timer.active),false,'stop 必須清除所有三類 timer');
 const defaultMock=sequencedSpawn(),defaultStartupClock=retryHarness(),defaultProbeClock=retryHarness();
 const defaultController=createTunnelController({spawn:defaultMock.spawn,line:{},setStartupTimer:defaultStartupClock.setTimer,clearStartupTimer:defaultStartupClock.clearTimer,setProbeTimer:defaultProbeClock.setTimer,clearProbeTimer:defaultProbeClock.clearTimer});
 defaultController.start({enabled:true,localUrl:'http://127.0.0.1:8000'});assert.equal(defaultStartupClock.timers[0].delay,60000,'未注入時預設 60 秒');defaultController.stop();
});
test('Issue 30：連續失敗依 5、15、60、300 秒遞增，stop 後所有計時器失效且不再 spawn',()=>{
 const mock=sequencedSpawn(),clock=retryHarness();
 const controller=createTunnelController({spawn:mock.spawn,line:{},retryDelays:[5000,15000,60000,300000],setTimer:clock.setTimer,clearTimer:clock.clearTimer,now:()=>200000});
 controller.start({enabled:true,localUrl:'http://127.0.0.1:8000'});
 for(const expected of [5000,15000,60000,300000]){
  mock.children.at(-1).emit('exit',1);const timer=clock.timers.at(-1);assert.equal(timer.delay,expected);assert.equal(timer.unrefed,true);clock.runNext();
 }
 assert.equal(mock.calls.length,5);mock.children.at(-1).emit('exit',1);assert.equal(clock.timers.at(-1).delay,300000,'之後固定每 5 分鐘');
 controller.stop();const count=mock.calls.length;for(const timer of clock.timers)timer.fn();assert.equal(mock.calls.length,count);assert.equal(clock.timers.some(timer=>timer.active),false);assert.equal(controller.status().tunnel,'stopped');
});
test('A09 notification of readback mismatch and credential rejection remains separate from tunnel running', async () => {
  for (const rejected of [false, true]) {
    const mock = mockSpawn();
    const line = {updateWebhook: async () => { if (rejected) throw Object.assign(Error('secret'), {code: 'LINE_HTTP_401'}); }, readWebhook: async () => ({endpoint: 'different'})};
    const controller = createTunnelController({line, spawn: mock.spawn});
    controller.start({enabled: true, localUrl: 'http://127.0.0.1:8000'});
    mock.child.stderr.emit('data', Buffer.from('https://synthetic.trycloudflare.com\n')); await controller.settled();
    assert.equal(controller.status().tunnel, 'running'); assert.equal(controller.status().webhook, 'failed');
    assert.equal(controller.status().credentials, rejected ? 'rejected' : 'unknown');
    assert.ok(!JSON.stringify(controller.status()).includes('secret'));
    controller.stop();
  }
});
test('tunnel ignores unrelated hosts and requires loopback-only listener', async () => {
  const mock = mockSpawn(); const controller = createTunnelController({spawn: mock.spawn});
  assert.throws(() => controller.start({enabled: true, localUrl: 'http://192.168.1.1:8000'}), /TUNNEL_LOCAL_URL_INVALID/);
  controller.start({enabled: true, localUrl: 'http://127.0.0.1:8000'});
  mock.child.stderr.emit('data', Buffer.from('https://example.com\n')); await controller.settled();
  assert.equal(controller.status().webhook, 'unknown');
  mock.child.emit('error', Error('private path')); assert.equal(controller.status().error, 'TUNNEL_START_FAILED');
});

const firstBase = 'https://synthetic-first.trycloudflare.com';
const nextBase = 'https://synthetic-next.trycloudflare.com';
const localUrl = 'http://127.0.0.1:8000';
const announce = (child, base = firstBase) => child.stdout.emit('data', Buffer.from(base + '\n'));
// Windows runner 的 TEMP 可能是 8.3 短路徑，守門會拒絕，先換成實際路徑。
const temporary = prefix => mkdtempSync(path.join(realpathSync.native(tmpdir()), prefix));
const lineHttp = status => Object.assign(Error(`LINE_HTTP_${status}`), {code: `LINE_HTTP_${status}`, status});

function webhookHarness(t, line, options = {}) {
  const mock = sequencedSpawn(), clock = retryHarness();
  const controller = createTunnelController({line, spawn: mock.spawn, setTimer: clock.setTimer, clearTimer: clock.clearTimer, ...options});
  t.after(() => controller.stop());
  controller.start({enabled: true, localUrl});
  announce(mock.children[0]);
  return {controller, mock, clock};
}

test('54A 持續 400 依 5、15、30、60、300 秒重送同一網址，成功後舊 timer 無效', async t => {
  const sent = []; let time = 100000, endpoint, failing = true;
  const line = {
    async updateWebhook(url) { sent.push(url); if (failing) throw lineHttp(400); endpoint = url; },
    async readWebhook() { return {endpoint, active: true}; }
  };
  const {controller, mock, clock} = webhookHarness(t, line, {now: () => time});
  await controller.settled();
  for (const [index, delay] of [5000, 15000, 30000, 60000, 300000, 300000].entries()) {
    const timer = clock.timers.at(-1), state = controller.status();
    assert.equal(timer.delay, delay);
    assert.equal(timer.unrefed, true);
    assert.equal(state.error, 'LINE_HTTP_400');
    assert.equal(state.webhookRetryAttempt, index + 1);
    assert.equal(state.webhookRetryAt, time + delay);
    assert.equal(state.retryAttempt, undefined);
    assert.equal(state.retryAt, undefined);
    if (index === 5) failing = false;
    time += delay;
    clock.runNext();
    await controller.settled();
  }
  const state = controller.status();
  assert.equal(state.webhook, 'configured');
  assert.equal(state.error, null);
  assert.equal(state.webhookRetryAttempt, undefined);
  assert.equal(state.webhookRetryAt, undefined);
  for (const timer of clock.timers) timer.fn();
  await controller.settled();
  assert.equal(mock.calls.length, 1);
  assert.deepEqual(sent, Array(7).fill(firstBase + '/webhook'));
});

test('54A 只對可分類的暫時性錯誤排重試，狀態不含例外原文', async t => {
  for (const [phase, error, code, retry] of [
    ['update', lineHttp(408), 'LINE_HTTP_408', true],
    ['update', lineHttp(429), 'LINE_HTTP_429', true],
    ['update', lineHttp(500), 'LINE_HTTP_500', true],
    ['update', lineHttp(599), 'LINE_HTTP_599', true],
    ['update', Error('LINE_RESULT_UNKNOWN'), 'LINE_RESULT_UNKNOWN', true],
    ['read', Error('synthetic-token https://synthetic.invalid'), 'WEBHOOK_READBACK_FAILED', true],
    ['read', SyntaxError('synthetic JSON'), 'WEBHOOK_READBACK_FAILED', true],
    ['read', null, 'WEBHOOK_READBACK_MISMATCH', true],
    ['update', lineHttp(401), 'LINE_HTTP_401', false],
    ['read', lineHttp(403), 'LINE_HTTP_403', false],
    ['read', lineHttp(404), 'LINE_HTTP_404', false],
    ['update', Error('LINE_CREDENTIAL_MISSING'), 'LINE_CREDENTIAL_MISSING', false],
    ['update', Error('ACCOUNT'), 'ACCOUNT', false],
    ['update', Error('WEBHOOK_INVALID'), 'WEBHOOK_INVALID', false],
    ['update', Error('ORIGINAL_INVALID'), 'ORIGINAL_INVALID', false],
    ['update', Error('WRONG_BACKUP'), 'WRONG_BACKUP', false],
    ['update', Error('OUTSIDE'), 'OUTSIDE', false],
    ['update', Error('LINK'), 'LINK', false],
    ['update', Error('WEBHOOK_URL_INVALID'), 'WEBHOOK_URL_INVALID', false],
    ['update', Object.assign(Error('Invalid URL'), {code: 'ERR_INVALID_URL'}), 'ERR_INVALID_URL', false],
    ['update', Object.assign(Error('LINE_NETWORK_DISABLED'), {code: 'LINE_NETWORK_DISABLED'}), 'LINE_NETWORK_DISABLED', false],
    ['update', Object.assign(Error('synthetic-token'), {code: 'EACCES'}), 'WEBHOOK_UPDATE_FAILED', false],
    ['update', Error('synthetic-token https://synthetic.invalid'), 'WEBHOOK_UPDATE_FAILED', false],
    ['read', Object.assign(Error('synthetic-token'), {code: 'UNEXPECTED'}), 'WEBHOOK_READBACK_FAILED', false]
  ]) {
    await t.test(`${phase} ${code}，${retry ? '重試' : '停止'}`, async t => {
      const line = {
        async updateWebhook() { if (phase === 'update') throw error; },
        async readWebhook() { if (error) throw error; return {endpoint: nextBase + '/webhook', active: true}; }
      };
      const {controller, clock} = webhookHarness(t, line);
      await controller.settled();
      const state = controller.status();
      assert.equal(state.webhook, 'failed');
      assert.equal(state.error, code);
      assert.equal(state.webhookRetryAttempt, retry ? 1 : undefined);
      assert.equal(clock.timers.length, retry ? 1 : 0);
      assert.doesNotMatch(JSON.stringify(state), /synthetic-token|https:\/\//);
    });
  }
});

test('54A 守門讀回不一致會重試，自動重試時發現遭占用就停止', async t => {
  for (const occupied of [false, true]) {
    const root = temporary('webhook-guard-');
    const account = 'U' + 'a'.repeat(32), original = 'https://synthetic.invalid/webhook';
    const writes = []; let endpoint = original, staleRead = false;
    const rawLine = {
      async botInfo() { return {userId: account}; },
      async updateWebhook(url) { writes.push(url); endpoint = url; staleRead = writes.length === 1; },
      async readWebhook() { const read = staleRead ? original : endpoint; staleRead = false; return {endpoint: read, active: true}; }
    };
    const line = managedLine(rawLine, root, account, {account, endpoint: original, active: true});
    const {controller, clock} = webhookHarness(t, line);
    await controller.settled();
    assert.equal(controller.status().error, 'READBACK_FAILED');
    assert.equal(controller.status().webhookRetryAttempt, 1);
    if (occupied) endpoint = 'https://another-owner.invalid/webhook';
    clock.runNext();
    await controller.settled();
    assert.equal(controller.status().webhook, occupied ? 'failed' : 'configured');
    assert.equal(controller.status().error, occupied ? 'WEBHOOK_OCCUPIED' : null);
    assert.equal(controller.status().webhookRetryAttempt, undefined);
    assert.equal(clock.timers.some(timer => timer.active), false);
    assert.deepEqual(writes, Array(occupied ? 1 : 2).fill(firstBase + '/webhook'));
  }
});

test('54A 停止、退出重開、換網址、手動重設都讓舊 Webhook timer 失效', async t => {
  for (const action of ['stop', 'exit', 'new URL', 'manual']) {
    await t.test(action, async t => {
      const sent = []; let reads = 0;
      const line = {
        async updateWebhook(url) { sent.push(url); throw lineHttp(400); },
        async readWebhook() { reads += 1; }
      };
      const {controller, mock, clock} = webhookHarness(t, line);
      await controller.settled();
      clock.runNext();
      await controller.settled();
      assert.equal(controller.status().webhookRetryAttempt, 2);
      const stale = clock.timers.at(-1);
      if (action === 'stop') controller.stop();
      if (action === 'exit') {
        mock.children[0].emit('exit', 1);
        assert.equal(controller.status().webhookRetryAt, undefined);
        assert.equal(controller.status().retryAttempt, 1);
        clock.runNext();
        announce(mock.children[1], nextBase);
      }
      if (action === 'new URL') announce(mock.children[0], nextBase);
      if (action === 'manual') await controller.retryWebhook();
      assert.equal(stale.active, false);
      stale.fn();
      await controller.settled();
      const expected = [firstBase, firstBase];
      if (action === 'manual') expected.push(firstBase);
      if (action === 'exit' || action === 'new URL') expected.push(nextBase);
      assert.deepEqual(sent, expected.map(base => base + '/webhook'));
      assert.equal(reads, 0);
      assert.equal(controller.status().webhookRetryAttempt, action === 'stop' ? undefined : 1);
      assert.equal(controller.status().retryAttempt, undefined);
      assert.equal(mock.calls.length, action === 'exit' ? 2 : 1);
    });
  }
});

test('54A 手動重設取代已排入佇列的重試，等執行中的 PUT 結束才重送', async t => {
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  const requests = []; let endpoint;
  const line = {
    async updateWebhook(url) {
      requests.push('PUT');
      endpoint = url;
      if (requests.length === 1) throw lineHttp(400);
      if (requests.length === 2) { started.resolve(); await held.promise; }
    },
    async readWebhook() { requests.push('GET'); return {endpoint, active: true}; }
  };
  const {controller, clock} = webhookHarness(t, line);
  await controller.settled();
  clock.runNext();
  const manual = controller.retryWebhook();
  await started.promise;
  assert.deepEqual(requests, ['PUT', 'PUT']);
  const whileUpdating = controller.retryWebhook();
  await Promise.resolve();
  assert.deepEqual(requests, ['PUT', 'PUT']);
  held.resolve();
  await Promise.all([manual, whileUpdating]);
  assert.deepEqual(requests, ['PUT', 'PUT', 'PUT', 'GET']);
  assert.equal(controller.status().webhook, 'configured');
});

test('54A 從服務入口啟動，模擬 PUT 400 後不手動重設也會成功，等待期間可匯出代碼', async t => {
  const root = temporary('webhook-service-');
  const mock = sequencedSpawn(), clock = retryHarness(), requests = [];
  let time = 100000, endpoint;
  const service = createPhotoService({
    appData: path.join(root, 'data'), destination: path.join(root, 'photos'),
    accountId: 'U' + 'a'.repeat(32), channelSecret: 'synthetic-secret', accessToken: 'synthetic-token',
    accepting: () => false, spawn: mock.spawn, now: () => time, webhookRetryDelays: [37],
    tunnelSetTimer: clock.setTimer, tunnelClearTimer: clock.clearTimer,
    async fetcher(url, options) {
      assert.equal(url, 'https://api.line.me/v2/bot/channel/webhook/endpoint');
      requests.push(options.method || 'GET');
      if (options.method === 'PUT') {
        assert.equal(JSON.parse(options.body).endpoint, firstBase + '/webhook');
        if (requests.length === 1) return new Response(null, {status: 400});
        endpoint = JSON.parse(options.body).endpoint;
        return new Response(null, {status: 200});
      }
      return Response.json({endpoint, active: true});
    }
  });
  t.after(() => service.close());
  await service.start({quickTunnel: true});
  announce(mock.children[0]);
  await service.tunnel.settled();
  const waiting = service.status().connection;
  assert.equal(waiting.webhook, 'failed');
  assert.equal(waiting.webhookRetryAttempt, 1);
  assert.equal(waiting.webhookRetryAt, time + 37);
  assert.equal(clock.timers[0].delay, 37);
  assert.deepEqual(service.exportErrors().map(({id, error, stage}) => [id, error, stage]), [['webhook', 'LINE_HTTP_400', 'WEBHOOK']]);
  time += 37;
  clock.runNext();
  await service.tunnel.settled();
  const configured = service.status().connection;
  assert.equal(configured.webhook, 'configured');
  assert.equal(configured.error, null);
  assert.equal(configured.webhookRetryAt, undefined);
  assert.equal(configured.webhookRetryAttempt, undefined);
  assert.deepEqual(service.exportErrors(), []);
  assert.deepEqual(requests, ['PUT', 'PUT', 'GET']);
  assert.equal(mock.calls.length, 1);
  assert.doesNotMatch(JSON.stringify({waiting, configured}), /synthetic-(?:token|secret)|trycloudflare/);
});

test('54A 首頁 Webhook 狀態文字快照', () => {
  const source = readFileSync(new URL('../photo-inbox/desktop/ui.js', import.meta.url), 'utf8');
  const helpers = source.slice(source.indexOf('const esc='), source.indexOf('// 動畫只由使用者動作觸發'));
  const render = runInNewContext(helpers + '\nwebhookStatus');
  const snapshot = state => render(state).replace(/<\/div><p[^>]*>/, '</div>\n<p>').replace(/<[^>]+>/g, '');
  assert.match(source, /\$\{webhookStatus\(s\.connection\)\}/);
  assert.equal(snapshot({webhook: 'failed', error: 'LINE_HTTP_400', webhookRetryAttempt: 2, webhookRetryAt: new Date(2026, 11, 23, 20, 31, 5).getTime()}),
    'Webhook 等待自動重試（第 2 次，下次 20:31:05）\nWebhook 錯誤代碼：LINE_HTTP_400。收件網址還沒確認，會自動再試（第 2 次，下次 20:31:05）。');
  assert.equal(snapshot({webhook: 'failed', error: 'LINE_HTTP_401'}),
    'Webhook 需要處理\nWebhook 錯誤代碼：LINE_HTTP_401。收件網址設定需要處理，請核對 LINE 憑證。');
  assert.equal(snapshot({webhook: 'configured', error: null}), 'Webhook 已設定');
  for (const error of ['LINE_HTTP_401', 'LINE_HTTP_403', 'LINE_HTTP_404', 'LINE_CREDENTIAL_MISSING', 'LINE_NETWORK_DISABLED', 'ACCOUNT', 'WEBHOOK_OCCUPIED', 'WEBHOOK_INVALID', 'WEBHOOK_URL_INVALID', 'ERR_INVALID_URL', 'ORIGINAL_INVALID', 'WRONG_BACKUP', 'OUTSIDE', 'LINK', 'WEBHOOK_UPDATE_FAILED']) {
    const text = snapshot({tunnel: 'running', webhook: 'failed', error});
    assert.match(text, /收件網址設定需要處理/, error);
    assert.doesNotMatch(text, /自動再試|自動重試/, error);
  }
  for (const error of ['TUNNEL_START_FAILED', 'TUNNEL_START_TIMEOUT', 'TUNNEL_EXITED']) {
    const text = snapshot({tunnel: 'retrying', webhook: 'unreachable', error, retryAttempt: 1});
    assert.match(text, /正在自動重試/, error);
    assert.doesNotMatch(text, /需要處理/, error);
  }
});

test('54A 頁首橫幅：等待與重送中不叫使用者處理，憑證被拒與被占用仍要處理', () => {
  const source = readFileSync(new URL('../photo-inbox/desktop/ui.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function updateSummaryBanner'), source.indexOf('function metricTime'));
  const banner = (connection, status = {}) => {
    const summary = {textContent: '', className: ''};
    runInNewContext(body + '\nupdateSummaryBanner();', {
      connectionSeverity, page: '首頁', quotaWarning: () => null, releaseView: {failed: () => false},
      $: selector => selector === '#summary' ? summary : null,
      data: {loginMode: true, errorCount: 0, status: {running: true, receiving: {paused: false}, quota: {blocked: false}, storage: {warning: false}, richMenu: {state: 'ready'}, ...status,
        connection: {tunnel: 'running', webhook: 'failed', credentials: 'accepted', account: 'verified', error: null, ...connection}}}
    });
    return [summary.className, summary.textContent];
  };
  assert.deepEqual(banner({webhook: 'configured'}), ['normal', '收件服務正常']);
  assert.deepEqual(banner({error: 'LINE_HTTP_400', webhookRetryAttempt: 1}), ['warn', '收件網址還沒確認，會自動再試']);
  assert.deepEqual(banner({webhook: 'updating'}), ['warn', '正在設定收件網址，請稍候']);
  assert.deepEqual(banner({error: 'LINE_HTTP_401', credentials: 'rejected'}), ['critical', '需要處理｜LINE 憑證被拒，請檢查憑證']);
  assert.deepEqual(banner({error: 'WEBHOOK_OCCUPIED'}), ['critical', '需要處理｜請檢查連線']);
  assert.deepEqual(banner({error: 'LINE_HTTP_400', webhookRetryAttempt: 1}, {richMenu: {state: 'failed'}}), ['warn', '需要處理｜收件網址還沒確認，會自動再試、圖文選單未建立']);
});

test('54A LINE 回應內容中斷或無法解析時，守門內外每一次讀取都會自動重試', async t => {
  const broken = {
    中斷: () => new Response(new ReadableStream({start(c) { c.enqueue(Buffer.from('{"endpoint":')); c.error(new TypeError('terminated')); }})),
    非JSON: () => new Response('<html>synthetic</html>')
  };
  for (const [kind, response] of Object.entries(broken)) for (const guarded of [false, true]) {
    const start = (t, bad) => {
      const seen = {reads: 0, endpoint: ''};
      const raw = createLineAdapter({accessToken: 'synthetic-token', fetcher: async (url, options = {}) => {
        if (options.method === 'PUT') { seen.endpoint = JSON.parse(options.body).endpoint; return Response.json({}); }
        if (++seen.reads === bad) return response();
        if (url.endsWith('/bot/info')) return Response.json({userId: 'U' + 'a'.repeat(32)});
        return seen.endpoint ? Response.json({endpoint: seen.endpoint, active: true}) : new Response('{}', {status: 404});
      }});
      return {seen, ...webhookHarness(t, guarded ? protectServiceLine(raw, temporary('webhook-broken-')) : raw)};
    };
    // 先確認正常流程成功並數出讀取次數，再逐一弄壞每一次讀取。
    const normal = start(t, 0);
    await normal.controller.settled();
    assert.equal(normal.controller.status().webhook, 'configured', normal.controller.status().error);
    const total = normal.seen.reads;
    assert.ok(total >= 1 && total <= 10, `讀取次數 ${total}`);
    for (let bad = 1; bad <= total; bad++) await t.test(`${kind}｜守門 ${guarded}｜第 ${bad} 次讀取`, async t => {
      const {controller, clock, seen} = start(t, bad);
      await controller.settled();
      assert.equal(controller.status().error, 'LINE_RESULT_UNKNOWN');
      assert.equal(controller.status().webhookRetryAttempt, 1);
      clock.runNext();
      await controller.settled();
      assert.equal(controller.status().webhook, 'configured');
      assert.equal(seen.endpoint, firstBase + '/webhook');
    });
  }
});

test('54A 送出或讀回途中停止、通道退出、換網址，晚到的結果不得改寫狀態或再排重試', async t => {
  for (const phase of ['PUT', 'GET']) for (const outcome of ['失敗', '成功']) for (const action of ['stop', 'exit', 'new URL']) {
    await t.test(`${phase} ${outcome}｜${action}`, async t => {
      const held = Promise.withResolvers(), started = Promise.withResolvers(); let first = true, endpoint = '';
      const hold = async now => { if (now !== phase || !first) return; first = false; started.resolve(); await held.promise; if (outcome === '失敗') throw lineHttp(400); };
      const line = {
        async updateWebhook(url) { await hold('PUT'); endpoint = url; },
        async readWebhook() { await hold('GET'); return {endpoint, active: true}; }
      };
      const {controller, mock, clock} = webhookHarness(t, line);
      await started.promise;
      if (action === 'stop') controller.stop();
      if (action === 'exit') mock.children[0].emit('exit', 1);
      if (action === 'new URL') announce(mock.children[0], nextBase);
      const before = controller.status(), timers = clock.timers.length;
      held.resolve();
      await controller.settled();
      const after = controller.status();
      assert.equal(clock.timers.length, timers, '不得多排重試');
      if (action === 'new URL') { assert.equal(after.webhook, 'configured'); assert.equal(endpoint, nextBase + '/webhook'); }
      else assert.deepEqual(after, before);
      if (action === 'exit') assert.equal(after.error, 'TUNNEL_EXITED');
    });
  }
});

test('54A 開機服務版換新憑證待重啟時，不顯示舊憑證的重試狀態', () => {
  const source = readFileSync(new URL('../photo-inbox/installer/runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /webhook:'unknown',webhookRetryAttempt:undefined,webhookRetryAt:undefined/);
});
