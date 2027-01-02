import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const workflow=await readFile('.github/workflows/release-login.yml','utf8');
const mainOnly="    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'";
const setup='actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';
const checkout='actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const upload='actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1';
const download='actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1';
const signStep='      - name: Check build and sign\n        env:\n'+
 '          LOGIN_RELEASE_PRIVATE_KEY: @@{ secrets.LOGIN_RELEASE_PRIVATE_KEY }}\n'+
 '        run: node tools/release-login.mjs sign';

// The workflow uses a small YAML subset. Check immediate children by indentation,
// plus the full secret-bearing step and exact commands, without loading actions.
function checkWorkflow(source){
 const text=source.replaceAll('\r\n','\n').replaceAll('$'+'{{','@@{');
 const top=[...text.matchAll(/^(\S[^:\n]*):/gm)].map(match=>match[1]);
 assert.deepEqual(top,['name',"'on'",'permissions','concurrency','env','jobs']);
 assert.match(text,/^'on':\n  workflow_dispatch:\n    inputs:\n/m);
 const triggers=text.split("'on':\n")[1].split('\npermissions:')[0];
 assert.deepEqual(triggers.match(/^ {2}\S[^:\n]*:/gm),['  workflow_dispatch:']);
 assert.deepEqual(triggers.match(/^ {6}\S[^:\n]*:/gm),['      version:','      current:','      mode:']);
 assert.match(triggers,/^ {8}default: official$/m);
 assert.match(text,/^permissions: \{\}\nconcurrency:\n  group: release-login\n  cancel-in-progress: false\n/m);
 assert.match(text,/\nenv:\n  RELEASE_VERSION: @@\{ inputs.version \}\}\n  RELEASE_CURRENT: @@\{ inputs.current \}\}\n  RELEASE_MODE: @@\{ inputs.mode \}\}\njobs:\n/);
 const blocks=text.split('\njobs:\n')[1].split(/^  ([a-z]+):\n/gm);
 assert.deepEqual([blocks[1],blocks[3],blocks[5]],['build','sign','publish']);
 assert.equal(blocks.length,7);
 const build=blocks[2],sign=blocks[4],publish=blocks[6];
 assert.match(build,/^    runs-on: windows-2025$/m);
 assert.match(sign,/^    needs: build$/m);
 assert.match(publish,/^    needs: \[build, sign\]$/m);
 for(const job of [sign,publish])assert.ok(job.split('\n').includes(mainOnly),'工作必須限定 main 與手動觸發');
 assert.equal((text.match(/^\s*environment:/gm)||[]).length,1);
 assert.match(sign,/^    environment: release-signing$/m);
 assert.equal((text.match(/\bLOGIN_RELEASE_PRIVATE_KEY\b/g)||[]).length,2);
 assert.equal((text.match(/\bsecrets\b/g)||[]).length,1);
 assert.ok(sign.includes(signStep+'\n'),'密鑰一定要在簽章步驟');
 assert.doesNotMatch(text,/continue-on-error|always\(\)|secrets\s*\[|run:.*@@\{/);
 const plans=[
  [build,'read',[checkout,setup,upload],['build']],
  [sign,'read',[checkout,setup,download,upload],['sign','verify']],
  [publish,'write',[checkout,setup,download],['publish']],
 ];
 for(const [job,permission,actions,commands] of plans){
  const keys=[...job.matchAll(/^ {4}(\S[^:\n]*):/gm)].map(match=>match[1]);
  assert.equal(new Set(keys).size,keys.length);
  assert.match(job,new RegExp('^    permissions:\\n      contents: '+permission+'\\n    \\S','m'));
  const steps=job.split('    steps:\n')[1];
  assert.deepEqual([...steps.matchAll(/^\s*- uses: (.+)$/gm)].map(match=>match[1]),actions);
  assert.deepEqual([...steps.matchAll(/^\s*run: (.+)$/gm)].map(match=>match[1]),
   commands.map(command=>'node tools/release-login.mjs '+command));
  assert.equal((steps.match(/^ {6}- /gm)||[]).length,actions.length+commands.length);
  assert.match(steps,/^          ref: @@\{ github.sha \}\}$/m);
  assert.match(steps,/^          persist-credentials: false$/m);
  for(const item of actions)assert.match(item,/@[0-9a-f]{40} # v[0-9.]+$/);
 }
 assert.match(sign,/artifact-ids: @@\{ needs.build.outputs.artifact_id \|\| '0' \}\}/);
 assert.match(publish,/artifact-ids: @@\{ needs.sign.outputs.artifact_id \|\| '0' \}\}/);
 assert.match(build,/^      sums_sha256: @@\{ steps.prepare.outputs.sums_sha256 \}\}$/m);
 for(const job of [sign,publish]){
  assert.match(job,/^      BUILD_SUMS_SHA256: @@\{ needs.build.outputs.sums_sha256 \}\}$/m);
 }
 assert.equal((text.match(/retention-days: 2/g)||[]).length,2);
}

test('流程守門逐項核對手動觸發、核准環境、main、最小權限與密鑰範圍',()=>checkWorkflow(workflow));

for(const [label,from,to] of [
 ['拉取請求觸發','  workflow_dispatch:','  pull_request:\n  workflow_dispatch:'],
 ['無核准環境','    environment: release-signing','    environment: staging'],
 ['接受其他分支',"github.ref == 'refs/heads/main'","github.ref != 'refs/heads/main'"],
 ['改抓 main 最新提交','ref: $'+'{{ github.sha }}','ref: main'],
 ['build 有寫權限','contents: read','contents: write'],
 ['sign 有額外權限','    environment: release-signing\n    runs-on: ubuntu-24.04\n    timeout-minutes: 25\n    permissions:\n      contents: read',
  '    environment: release-signing\n    runs-on: ubuntu-24.04\n    timeout-minutes: 25\n    permissions:\n      contents: read\n      issues: write'],
 ['publish 未依賴 sign','needs: [build, sign]','needs: build'],
 ['publish 權限不符','contents: write','contents: read'],
 ['build 取得私鑰','run: node tools/release-login.mjs build',
  'env:\n          EXPOSED: $'+'{{ secrets.LOGIN_RELEASE_PRIVATE_KEY }}\n        run: node tools/release-login.mjs build'],
 ['publish 取得私鑰','GH_TOKEN: $'+'{{ github.token }}','GH_TOKEN: $'+'{{ secrets.LOGIN_RELEASE_PRIVATE_KEY }}'],
 ['密鑰改到驗證步驟','run: node tools/release-login.mjs sign','run: node tools/release-login.mjs verify'],
 ['sign 安裝套件','run: node tools/release-login.mjs sign','run: npm ci'],
 ['略過錯誤','id: verify','id: verify\n        continue-on-error: true'],
 ['發行互相取消','cancel-in-progress: false','cancel-in-progress: true'],
 ['action 改成浮動標籤',checkout,'actions/checkout@v7'],
 ['插值進命令','run: node tools/release-login.mjs build',
  'run: node tools/release-login.mjs build $'+'{{ inputs.version }}'],
 ['簽章前未取得建置清單摘要','BUILD_SUMS_SHA256: $'+'{{ needs.build.outputs.sums_sha256 }}',
  'BUILD_SUMS_SHA256: $'+'{{ needs.build.outputs.package_sha256 }}'],
]){
 test('故意改壞流程時拒絕 '+label,()=>{
  const normalized=workflow.replaceAll('\r\n','\n');
  assert.ok(normalized.includes(from),'測試必須確實改壞流程');
  assert.throws(()=>checkWorkflow(normalized.replace(from,to)));
 });
}
