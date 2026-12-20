import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

// 核對上游原文。升級執行環境時，連同 LICENSE-SCOPE.md 的版本及來源一併檢視。
const originals = new Map([
  ['LICENSE','cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'],
  ['third-party/node-v24.21.0-LICENSE.txt','5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace'],
  ['third-party/cloudflared-2026.11.2-LICENSE.txt','58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd'],
]);

export async function copyVerifiedLicenses({repo,payload,product,lock,nodeVersion,cloudVersion}){
  if(product.license!=='Apache-2.0'||lock.packages?.['']?.license!==product.license){
    throw Error('PRODUCT_LICENSE_MISMATCH');
  }
  const files=['LICENSE','third-party/node-v'+nodeVersion+'-LICENSE.txt',
    'third-party/cloudflared-'+cloudVersion+'-LICENSE.txt'];
  const scope=await readFile(path.join(repo,'LICENSE-SCOPE.md'));
  const contents=new Map([['LICENSE-SCOPE.md',scope]]);
  for(const file of files){
    if(!originals.has(file)||!scope.includes(']('+file+')'))throw Error('LICENSE_REFERENCE_MISMATCH: '+file);
    const bytes=await readFile(path.join(repo,file));
    if(createHash('sha256').update(bytes).digest('hex')!==originals.get(file)){
      throw Error('LICENSE_CONTENT_MISMATCH: '+file);
    }
    contents.set(file,bytes);
  }
  await mkdir(path.join(payload,'third-party'),{recursive:true});
  for(const [file,bytes] of contents)await writeFile(path.join(payload,file),bytes,{flag:'wx'});
}
