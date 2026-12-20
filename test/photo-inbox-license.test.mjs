import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,cp,rm,readdir} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {copyVerifiedLicenses} from '../photo-inbox/installer/verify-licenses.mjs';
import {writePayloadPackage} from '../photo-inbox/installer/payload-version.mjs';

const source=fileURLToPath(new URL('..',import.meta.url));
const files=['LICENSE','LICENSE-SCOPE.md','third-party/node-v24.21.0-LICENSE.txt',
  'third-party/cloudflared-2026.11.2-LICENSE.txt'];
async function fixture(t){
  const temp=await mkdtemp(path.join(tmpdir(),'lpi-license-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const repo=path.join(temp,'source'),payload=path.join(temp,'payload');
  for(const file of files)await cp(path.join(source,file),path.join(repo,file));
  const product=await writePayloadPackage({source:path.join(source,'package.json'),
    destination:path.join(temp,'package.json'),version:'1.2.3'});
  const lock=JSON.parse(await readFile(path.join(source,'package-lock.json'),'utf8'));
  return {repo,payload,product,lock,nodeVersion:'24.21.0',cloudVersion:'2026.11.2'};
}

test('#45 payload preserves product license, private flag, version and original texts',async t=>{
  const options=await fixture(t);
  assert.equal(options.product.license,'Apache-2.0');
  assert.equal(options.product.private,true);
  assert.equal(options.product.version,'1.2.3');
  await copyVerifiedLicenses(options);
  for(const file of files){
    assert.deepEqual(await readFile(path.join(options.payload,file)),await readFile(path.join(source,file)));
  }
});

test('#45 rejects inconsistent product and lock licenses before copying',async t=>{
  const options=await fixture(t);
  for(const entry of [options.product,options.lock.packages['']]){
    entry.license='UNLICENSED';
    await assert.rejects(copyVerifiedLicenses(options),/PRODUCT_LICENSE_MISMATCH/);
    entry.license='Apache-2.0';
  }
  await assert.rejects(readdir(options.payload),{code:'ENOENT'});
});

test('#45 rejects unreviewed runtime versions and absent attribution',async t=>{
  const options=await fixture(t);
  for(const override of [{nodeVersion:'99.0.0'},{cloudVersion:'99.0.0'}]){
    await assert.rejects(copyVerifiedLicenses({...options,...override}),/LICENSE_REFERENCE_MISMATCH/);
  }
  await writeFile(path.join(options.repo,'LICENSE-SCOPE.md'),'Apache-2.0');
  await assert.rejects(copyVerifiedLicenses(options),/LICENSE_REFERENCE_MISMATCH/);
  await assert.rejects(readdir(options.payload),{code:'ENOENT'});
});

test('#45 missing or altered original fails before any text is copied',async t=>{
  const options=await fixture(t);
  for(const file of files.filter(f=>f!=='LICENSE-SCOPE.md')){
    const current=path.join(options.repo,file);
    await writeFile(current,'incomplete');
    await assert.rejects(copyVerifiedLicenses(options),/LICENSE_CONTENT_MISMATCH/);
    await rm(current);
    await assert.rejects(copyVerifiedLicenses(options),{code:'ENOENT'});
    await cp(path.join(source,file),current);
  }
  await assert.rejects(readdir(options.payload),{code:'ENOENT'});
});
