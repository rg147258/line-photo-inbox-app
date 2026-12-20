import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createTunnelController} from '../photo-inbox/tunnel.mjs';
import {createLineAdapter} from '../photo-inbox/transport.mjs';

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
