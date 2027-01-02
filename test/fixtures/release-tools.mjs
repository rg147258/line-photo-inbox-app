import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

// Copy the real CLI so synthetic keys work even after the product pins its public key.
export async function copyReleaseTools(project,{publicKey=null,extra=[]}={}){
 const files=['tools/release.mjs','photo-inbox/installer/client.mjs',
  'photo-inbox/installer/release-check-internal.mjs',...extra];
 for(const file of files){
  const destination=path.join(project,file);
  await mkdir(path.dirname(destination),{recursive:true});
  if(file.endsWith('/client.mjs')){
   const source=await readFile(file,'utf8');
   const pin=/^export const RELEASE_PUBLIC_KEY=[^\r\n]+;$/m;
   if(!pin.test(source))throw Error('找不到單行發行公鑰宣告。');
   await writeFile(destination,source.replace(pin,()=> 'export const RELEASE_PUBLIC_KEY='+JSON.stringify(publicKey)+';'));
  }else await copyFile(file,destination);
 }
 return path.join(project,'tools','release.mjs');
}
