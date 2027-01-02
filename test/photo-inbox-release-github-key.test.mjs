import assert from 'node:assert/strict';
import {createHash,createPrivateKey,createPublicKey} from 'node:crypto';
import test from 'node:test';
import {LOGIN_RELEASE_REPOSITORY as repo} from '../photo-inbox/installer/release-check-internal.mjs';
import {provisionSigningKey} from '../tools/release-github-key.mjs';

const name='LOGIN_RELEASE_PRIVATE_KEY';
function fakeGh({remote,settings,rules,existing=false,setFails=false,readbackFails=false}={}){
 const output=[],calls=[];
 let buffer,privateCanary,isPair=false,present=existing;
 function run(args,input){
  calls.push(args);
  if(args[0]==='secret'){
   assert.deepEqual(args,['secret','set',name,'--env','release-signing','--repo','github.com/'+repo]);
   buffer=input;
   const key=createPrivateKey(input);
   isPair=createPublicKey(key).equals(createPublicKey(output[0]));
   privateCanary=input.toString('ascii').split('\n')[1];
   if(setFails)throw Error(privateCanary);
   present=true;
   return privateCanary; // Must not be echoed even if a child returns it.
  }
  assert.equal(input,undefined);
  const endpoint=args[3].split('?')[0];
  const root='repos/'+repo,environment=root+'/environments/release-signing';
  if(endpoint===root)return JSON.stringify(remote??{full_name:repo,private:false,visibility:'public'});
  if(endpoint===environment)return JSON.stringify(settings??{
   name:'release-signing',
   deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},
   protection_rules:[{type:'required_reviewers',reviewers:[{type:'User',reviewer:{id:17}}]}],
  });
  if(endpoint===environment+'/deployment-branch-policies'){
   return JSON.stringify([{branch_policies:rules??[{type:'branch',name:'main'}]}]);
  }
  assert.equal(endpoint,environment+'/secrets');
  if(buffer&&readbackFails)throw Error(privateCanary);
  return JSON.stringify([{secrets:present?[{name}]:[]}]);
 }
 return {run,output,calls,
  provision(options={}){return provisionSigningKey({repo,run,output:value=>output.push(value),...options});},
  check(extra=''){
   assert.equal(isPair,true);
   assert.equal(buffer.every(byte=>byte===0),true,'私鑰緩衝區未清零');
   const pub=createPublicKey(output[0]);
   const fingerprint=createHash('sha256').update(pub.export({type:'spki',format:'der'})).digest('hex');
   assert.equal(output[1],'公鑰 SHA-256 指紋 '+fingerprint);
   assert.equal(output.length,2);
   assert.equal([...output,JSON.stringify(calls),extra].some(value=>value.includes(privateCanary)),false,'私鑰出現在輸出');
  },
 };
}

test('建立 Ed25519 金鑰，stdin 送給假的 gh，輸出公鑰與指紋並清空緩衝區',()=>{
 const h=fakeGh();
 h.provision();
 h.check();
});

for(const [label,options,overrides,reason] of [
 ['錯誤庫名',{}, {repo:'example/inbox'},/公開庫/],
 ['私人庫',{remote:{full_name:repo,private:true,visibility:'private'}},{},/公開狀態/],
 ['環境缺少',{settings:{}},{},/找不到/],
 ['未限定 main',{settings:{name:'release-signing'}},{},/限定 main/],
 ['多一條標籤',{rules:[{type:'branch',name:'main'},{type:'tag',name:'main'}]},{},/一條 main/],
 ['無核准人',{settings:{name:'release-signing',
  deployment_branch_policy:{custom_branch_policies:true,protected_branches:false},protection_rules:[]}},{},/核准人/],
 ['同名密鑰',{existing:true},{},/同名密鑰已存在/],
 ['找不到要換的密鑰',{}, {rotate:true},/找不到要更換/],
]){
 test('建立金鑰前停止 '+label,()=>{
  const h=fakeGh(options);
  assert.throws(()=>h.provision(overrides),reason);
  assert.ok(!h.calls.some(args=>args[0]==='secret'));
  assert.equal(h.output.length,0);
 });
}

test('有同名金鑰時只有明確指定更換才從 stdin 送出',()=>{
 const h=fakeGh({existing:true});
 h.provision({rotate:true});
 h.check();
});

for(const [label,options,status] of [
 ['送出失敗',{setFails:true},/送出密鑰時 GitHub CLI 失敗/],
 ['送出成功後讀回失敗',{readbackFails:true},/已回報送出成功/],
]){
 test(label+'，保留公鑰並隱藏 gh 原文',()=>{
  const h=fakeGh(options);
  assert.throws(()=>h.provision(),error=>{
   h.check(error.message);
   return status.test(error.message);
  });
 });
}
