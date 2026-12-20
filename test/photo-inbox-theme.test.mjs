import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import {connectionSeverity} from '../photo-inbox/desktop/summary.mjs';

const healthy = {tunnel:'running', credentials:'accepted', webhook:'configured'};
for(const [label, running, changes, expected] of [
  ['正常', true, {}, 'normal'],
  ['服務未啟動', false, {}, 'critical'],
  ['憑證遭拒', true, {credentials:'rejected'}, 'critical'],
  ['通道中斷', true, {tunnel:'stopped'}, 'critical'],
  ['重試失敗', true, {tunnel:'retrying',error:'TUNNEL_EXITED'}, 'critical'],
  ['重新連線仍有錯誤', true, {tunnel:'starting',error:'TUNNEL_START_FAILED'}, 'critical'],
  ['連線中', true, {tunnel:'starting',credentials:'unknown',webhook:'unknown'}, 'warn'],
  ['設定中', true, {webhook:'updating'}, 'warn']
]) test('摘要配色／'+label, () => {
  assert.equal(connectionSeverity({running,connection:{...healthy,...changes}}),expected);
});

const script=readFileSync(new URL('../photo-inbox/desktop/theme.js',import.meta.url),'utf8');
test('首次繪製前讀取配色，壞值、缺值及拒絕存取回復明亮，只寫本機配色',()=>{
  for(const saved of ['light','dark','warm','bad',null,undefined]){
    let ready,change;
    const dataset={},writes=[],radio={};
    const group={querySelector:()=>radio,addEventListener:(_,fn)=>{change=fn;}};
    const document={documentElement:{dataset,classList:{add(){},remove(){}}},querySelector:()=>group,addEventListener:(_,fn)=>{ready=fn;}};
    const localStorage={
      getItem(){if(saved===undefined)throw Error();return saved;},
      setItem(...args){if(saved===undefined)throw Error();writes.push(args);}
    };
    runInNewContext(script,{document,localStorage,requestAnimationFrame:fn=>fn()});
    assert.equal(dataset.theme,['dark','warm'].includes(saved)?saved:'light');
    ready();
    assert.equal(radio.checked,true);
    for(const value of ['warm','dark','invalid'])change({target:{checked:true,value}});
    assert.equal(dataset.theme,'dark');
    assert.deepEqual(writes,saved===undefined?[]:['warm','dark'].map(v=>['photo-inbox.display.theme',v]));
  }
});