import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdtemp,mkdir,readFile,readdir,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {includeProductFile,verifyExpandedPayload} from '../photo-inbox/installer/verify-payload.mjs';

const root=fileURLToPath(new URL('../photo-inbox/',import.meta.url));
const excluded=['ci-issue20-e2e.mjs','ci-issue20-repro.mjs','ci-issue27-e2e.mjs'];
const similar=['installer/ci-issue20-e2e.mjs.txt','installer/ci-issue20-e2e-extra.mjs','installer/ci-issue27-repro.mjs',
  'installer/ci-issue2-e2e.mjs','elsewhere/ci-issue27-e2e.mjs','installer/nested/ci-issue20-repro.mjs'];
const prefix='app/photo-inbox/';
const digest=b=>createHash('sha256').update(b).digest('hex');

const manualScripts=['ci-issue20-e2e.mjs','ci-issue27-e2e.mjs'];
const workflowRoot=path.resolve(root,'../.github/workflows');
const workflowText=()=>readFile(path.join(workflowRoot,'installer-e2e.yml'),'utf8');
function checkWorkflow(source){
  // Exact allowlist for a single, deliberately small manual workflow. Reject
  // duplicate YAML keys, extra steps, event aliases and unreviewed shell blocks.
  const text=source.replaceAll('\r\n','\n');
  const rows=text.trimEnd().split('\n');
  const expect=line=>assert.equal(rows.shift(),line);
  ['name: Manual Windows tests',"'on':",'  workflow_dispatch:','permissions:','  contents: read','jobs:'].forEach(expect);
  for(const id of ['node-tests','issue20-current','issue27-current']){
    expect('  '+id+':');
    if(id!=='node-tests')expect('    needs: node-tests');
    for(const line of [
      '    runs-on: windows-2025','    timeout-minutes: '+(id==='node-tests'?20:30),'    steps:',
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      '        with:','          fetch-depth: 1','          persist-credentials: false',
      '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
      '        with:',"          node-version: '24.22.3'",'          check-latest: false',
      '          package-manager-cache: false','      - run: npm.cmd ci --ignore-scripts --no-audit --no-fund'
    ])expect(line);
    if(id==='node-tests'){
      expect('      - name: Run the full Node suite and reject skipped or pending cases');
      expect('        shell: pwsh');expect('        run: |');
      const body=[];
      while(rows[0]?.startsWith('          '))body.push(rows.shift());
      const block=body.join('\n')+'\n';
      assert.match(block,/npm\.cmd test -- --test-reporter=tap/);
      assert.match(block,/'fail','cancelled','skipped','todo'/);
      assert.ok(block.includes('$total -lt 410 '));
      assert.equal(digest(block),'fe716cc8a4e36fed0e5ecb083dbaae874b2a7b39c17c17b902ce0cc16ae33288');
    }else{
      expect('      - run: node node_modules/electron/install.js');
      expect('      - name: Exercise current standard package on a disposable runner');
      expect('        env:');expect("          PHOTO_INBOX_CI: '1'");expect("          PHOTO_INBOX_DISABLE_TUNNEL: '1'");
      expect('        run: node photo-inbox/installer/'+id.replace('-current','-e2e.mjs').replace('issue','ci-issue'));
    }
  }
  assert.equal(rows.length,0);
}

function checkRunner(source,job){
  const beforeWrite=source.slice(0,source.indexOf('const version='));
  const guard=beforeWrite.match(/^if\(([\s\S]*?)\)\{\s*throw Error\('Manual synthetic test requires its dedicated GitHub-hosted Windows job'\);\s*\}/m);
  assert.ok(guard);
  assert.deepEqual(guard[1].split('||').map(s=>s.trim()),[
    "process.platform!=='win32'","process.arch!=='x64'","process.env.GITHUB_ACTIONS!=='true'",
    "process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'","process.env.GITHUB_JOB!=='"+job+"'",
    "process.env.RUNNER_ENVIRONMENT!=='github-hosted'","process.env.RUNNER_OS!=='Windows'","process.env.RUNNER_ARCH!=='X64'",
    "process.env.PHOTO_INBOX_CI!=='1'","process.env.PHOTO_INBOX_DISABLE_TUNNEL!=='1'"
  ]);
  assert.doesNotMatch(beforeWrite.split('if(process.platform')[0],/\bawait\b|spawnSync\(|writeFile\(|process\.env\./);
  assert.match(source,/synthetic:true,syntheticAccountId:account,allowNetwork:false,disableSleep:false,quickTunnel:false/);
  assert.match(source,/assert\.equal\(health\.synthetic,true\)/);
  assert.match(source,/assert\.equal\(health\.host,'127\.0\.0\.1'\)/);
  assert.match(source,/assert\.equal\(checksum\.digest\('hex'\),report\.installer\.sha256\)/);
  assert.match(source,/Object\.hasOwn\(entry,'layout'\),false/);
  assert.match(source,/Object\.hasOwn\(entry,'driveSource'\),false/);
  assert.match(source,/run\(process\.execPath,\['photo-inbox\/installer\/build\.mjs','--version='\+version,'--output='\+packages\]/);
  assert.doesNotMatch(source,/--(?:d-drive|native-source)|\b(?:checkout|worktree|git)\b|https:\/\//);
  assert.equal((source.match(/\bfetch\(/g)||[]).length,1);
  assert.match(source,/fetch\(['`]http:\/\/127\.0\.0\.1:(?:18947|\$\{port\})\/webhook['`],\{method:'POST',body:raw,redirect:'error',credentials:'omit'/);
}

test('#47 手動安裝驗證只有兩支現版流程，三支精確排除規則一律保留',async()=>{
  const workflow=await workflowText();
  assert.deepEqual((await readdir(workflowRoot)).sort(),['installer-e2e.yml','release-login.yml']);
  const release=await readFile(path.join(workflowRoot,'release-login.yml'),'utf8');
  checkWorkflow(workflow);
  for(const name of excluded){
    assert.equal(release.includes(name),false);
    const key='installer/'+name;
    if(manualScripts.includes(name)){
      const source=await readFile(path.join(root,key),'utf8');
      checkRunner(source,name.replace('ci-','').replace('-e2e.mjs','-current'));
      assert(workflow.includes('node photo-inbox/'+key));
    }else{
      await assert.rejects(readFile(path.join(root,key)),{code:'ENOENT'});
      assert.equal(workflow.includes(name),false);
    }
    assert.equal(includeProductFile(key),false);
    assert.equal(includeProductFile(key.replace('/','\\')),false);
  }
  for(const name of similar)assert.equal(includeProductFile(name),true,name);
  for(const name of ['installer/ci-e2e.mjs','installer/build.mjs','installer/verify-payload.mjs','desktop/verify.mjs','installer/native.cs']){
    assert.equal(includeProductFile(name),false,name);
  }
});

test('#47 逐檔比較現有來源，另在暫存副本放回第三支名稱仍只排除指定三支',async t=>{
  const oldOmissions=['compare-rich-menu.mjs','compare-rich-menu-cleanup.mjs','ci-e2e.mjs','fix1-evidence.mjs',
    'build.mjs','watercolor.mjs','native.cs','independent.cs','administrator.manifest'];
  const files=(await readdir(root,{recursive:true,withFileTypes:true})).filter(f=>f.isFile())
    .map(f=>path.relative(root,path.join(f.parentPath,f.name)).split(path.sep).join('/'));
  const previous=files.filter(n=>n.split('/').every(k=>!k.startsWith('verify')&&!oldOmissions.includes(k)));
  const actual=files.filter(includeProductFile);
  assert.deepEqual(previous.filter(n=>!actual.includes(n)).sort(),manualScripts.map(n=>'installer/'+n));
  // The private history reproducer is not distributed. Exercise the exact
  // third path with inert input, including a real filtered directory copy.
  const folder=await mkdtemp(path.join(tmpdir(),'pi-47-public-'));
  t.after(()=>rm(folder,{force:true,recursive:true}));
  const restored=path.join(folder,'source'),packed=path.join(folder,'packed');
  await cp(root,restored,{recursive:true});
  await writeFile(path.join(restored,'installer','ci-issue20-repro.mjs'),'// inert package boundary probe\n',{flag:'wx'});
  await cp(restored,packed,{recursive:true,filter:file=>includeProductFile(path.relative(restored,file))});
  const list=async dir=>(await readdir(dir,{recursive:true,withFileTypes:true})).filter(v=>v.isFile())
    .map(v=>path.relative(dir,path.join(v.parentPath,v.name)).split(path.sep).join('/')).sort();
  const reference=(await list(restored)).filter(n=>n.split('/').every(k=>!k.startsWith('verify')&&!oldOmissions.includes(k)));
  const copied=await list(packed);
  assert.deepEqual(reference.filter(n=>!copied.includes(n)),excluded.map(n=>'installer/'+n));
  assert.deepEqual(copied,actual.slice().sort());
  for(const name of copied)assert.deepEqual(await readFile(path.join(packed,name)),await readFile(path.join(root,name)));
  assert.deepEqual(actual.filter(n=>!previous.includes(n)),[]);
  for(const name of ['core.mjs','service.mjs','watermark.mjs','naming.mjs','desktop/main.mjs','desktop/ui.js','installer/runtime.mjs','installer/client.mjs','installer/independent.mjs','installer/使用前須知.txt']){
    assert(actual.includes(name),name);
  }
});

async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'pi-47-'));
  t.after(()=>rm(folder,{force:true,recursive:true}));
  const source=path.join(folder,'photo-inbox'),expanded=path.join(folder,'zip');
  const put=async (dir,key,data)=>{const file=path.join(dir,key);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,data);};
  const product=['core.mjs','installer/client.mjs','installer/使用前須知.txt',...similar];
  for(const name of [...product,...excluded.map(n=>'installer/'+n),'installer/ci-e2e.mjs','installer/verify-payload.mjs']){
    await put(source,name,'fixture '+name);
  }
  await cp(source,path.join(expanded,prefix),{recursive:true,filter:f=>includeProductFile(path.relative(source,f))});
  const required=['node.exe','ServiceHost.exe','LICENSE',prefix+'core.mjs'];
  const manifest={};
  for(const key of product)manifest[prefix+key]=digest('fixture '+key);
  for(const key of required.slice(0,3)){
    await put(expanded,key,'data '+key);
    manifest[key]=digest('data '+key);
  }
  const save=async()=>put(expanded,'payload-sha256.json',JSON.stringify(manifest));
  const check=()=>verifyExpandedPayload({source,expanded,manifest,required});
  await save();
  return {source,expanded,manifest,save,check,write:(name,data)=>put(expanded,name,data)};
}

test('#47 正常展開內容與 Windows 分隔符號皆逐檔驗證，保留近似檔名',async t=>{
  const f=await fixture(t);
  assert.equal(await f.check(),Object.keys(f.manifest).length);
  for(const [k,v] of Object.entries(f.manifest))if(k.includes('/')){
    delete f.manifest[k];f.manifest[k.replaceAll('/','\\')]=v;
  }
  await f.save();assert.equal(await f.check(),Object.keys(f.manifest).length);
});

for(const file of excluded)test('#47 漏排且清單同步列入也必須停止 '+file,async t=>{
  const f=await fixture(t),key=prefix+'installer/'+file;
  await f.write(key,'fixture');f.manifest[key]=digest('fixture');await f.save();
  await assert.rejects(f.check(),/PAYLOAD_CI_SCRIPT/);
});

test('#47 意外多排的檔案即使清單也漏列仍報錯',async t=>{
  const f=await fixture(t),key=prefix+similar[0];
  await unlink(path.join(f.expanded,key));delete f.manifest[key];await f.save();
  await assert.rejects(f.check(),/PAYLOAD_PRODUCT_OMITTED/);
});
test('#47 必要執行檔同時缺少於清單和檔案時拒絕',async t=>{
  const f=await fixture(t);
  await unlink(path.join(f.expanded,'ServiceHost.exe'));delete f.manifest['ServiceHost.exe'];await f.save();
  await assert.rejects(f.check(),/PAYLOAD_REQUIRED_FILE_MISSING/);
});
test('#47 未登錄或未解出的檔案皆拒絕',async t=>{
  const f=await fixture(t);
  await f.write('extra','new');await assert.rejects(f.check(),/PAYLOAD_FILE_SET_MISMATCH/);
  await unlink(path.join(f.expanded,'extra'));await unlink(path.join(f.expanded,'LICENSE'));
  await assert.rejects(f.check(),/PAYLOAD_FILE_SET_MISMATCH/);
});
test('#47 檔案位元異動及連同清單替換的產品都拒絕',async t=>{
  const f=await fixture(t),key=prefix+'installer/client.mjs';
  await f.write(key,'changed');await assert.rejects(f.check(),/PAYLOAD_HASH_MISMATCH/);
  f.manifest[key]=digest('changed');await f.save();await assert.rejects(f.check(),/PAYLOAD_SOURCE_MISMATCH/);
});
test('#47 清單異動、大小寫別名或路徑穿越皆拒絕',async t=>{
  const f=await fixture(t);
  await f.write('payload-sha256.json','{}');await assert.rejects(f.check(),/PAYLOAD_MANIFEST_MISMATCH/);
  for(const name of ['NODE.EXE','../other','directory\\..\\other','/absolute','file:stream','PAYLOAD-SHA256.JSON']){
    f.manifest[name]=digest('');await f.save();await assert.rejects(f.check(),/PAYLOAD_INVALID_PATH/);
    delete f.manifest[name];
  }
});
test('#47 被原規則排除的來源不能藉由同時改清單混入',async t=>{
  const f=await fixture(t),key=prefix+'installer/verify-payload.mjs';
  await f.write(key,'fixture');f.manifest[key]=digest('fixture');await f.save();
  await assert.rejects(f.check(),/PAYLOAD_PRODUCT_UNEXPECTED/);
});

test('手動流程反例拒絕自動觸發、可寫權限、外傳、版本漂移及額外命令',async()=>{
  const clean=await workflowText();
  checkWorkflow(clean);
  for(const [source,value] of [
    ['workflow_dispatch:','push:'],['workflow_dispatch:','workflow_dispatch:\n  pull_request:'],
    ['contents: read','contents: write'],['contents: read','contents: read\n  id-token: write'],
    ['windows-2025','self-hosted'],['windows-2025','windows-latest'],
    ['persist-credentials: false','persist-credentials: true'],['fetch-depth: 1','fetch-depth: 0'],
    ['package-manager-cache: false','package-manager-cache: true'],
    ['actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1','actions/checkout@v7'],
    ['actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce','actions/setup-node@main'],
    ['--ignore-scripts','--ignore-scripts=false'],['npm.cmd test','echo skipped'],
    ['-lt 410','-lt 390'],['-lt 410','-lt 409'],
    ['ci-issue20-e2e.mjs','ci-issue20-repro.mjs'],['ci-issue27-e2e.mjs','ci-issue27-e2e.mjs --d-drive'],
    ['PHOTO_INBOX_DISABLE_TUNNEL','EXTERNAL_ENDPOINT'],['    needs: node-tests','    if: always()'],
    ['jobs:','env:\n  USER_INPUT: ${{ secrets.UNEXPECTED }}\njobs:']
  ]){
    const changed=clean.replace(source,value);
    assert.notEqual(changed,clean);assert.throws(()=>checkWorkflow(changed),{code:'ERR_ASSERTION'});
  }
  for(const extra of ['      - uses: actions/upload-artifact@v4','      - run: other-task','permissions: write-all',"'on': push"]){
    assert.throws(()=>checkWorkflow(clean+'\n'+extra),{code:'ERR_ASSERTION'});
  }
});

test('一般版合成腳本拒絕錯誤執行環境、外部連線、獨立版與外部資料來源',async()=>{
  for(const name of manualScripts){
    const job=name.replace('ci-','').replace('-e2e.mjs','-current');
    const source=await readFile(path.join(root,'installer',name),'utf8');
    checkRunner(source,job);
    for(const [needle,replace] of [
      ['workflow_dispatch','push'],['github-hosted','self-hosted'],[job,'other-job'],
      ['RUNNER_ARCH','UNRESTRICTED_ARCH'],['PHOTO_INBOX_DISABLE_TUNNEL','OTHER_FLAG'],
      ['synthetic:true','synthetic:false'],['quickTunnel:false','quickTunnel:true'],
      ['allowNetwork:false','allowNetwork:true'],['disableSleep:false','disableSleep:true'],
      ["redirect:'error'","redirect:'follow'"],['http://127.0.0.1','https://outside.invalid'],
      ["'--version='","'--d-drive','--version='"],['checksum.digest','unused.digest']
    ]){
      const altered=source.replace(needle,replace);
      assert.notEqual(altered,source);assert.throws(()=>checkRunner(altered,job),{code:'ERR_ASSERTION'});
    }
  }
});

test('安裝腳本只在正確工作執行，合成收件禁止連線及啟動外部通道',async()=>{
 const read=name=>readFile(path.join(root,'installer',name),'utf8');
 const runtime=await read('runtime.mjs'),native=await read('native.cs');
 assert.match(runtime,/const network=!synthetic&&config\.allowNetwork===true/);
 assert.match(runtime,/if\(network&&config\.quickTunnel===true\)/);
 assert.match(runtime,/service\.start\(\{port:config\.port\?\?18947,quickTunnel:false\}\)/);
 assert.match(native,/c\["allowNetwork"\]=!Flag\(c,"synthetic",false\);c\["quickTunnel"\]=!Flag\(c,"synthetic",false\)/);
 assert.match(native,/if\(Ci\(\)&&!Flag\(c,"synthetic",false\)\)throw/);
});
