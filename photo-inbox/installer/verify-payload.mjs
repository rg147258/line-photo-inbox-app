// Build-only checks. This module is itself excluded by the existing verify* rule.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,readdir} from 'node:fs/promises';

const omittedNames=new Set([
  'compare-rich-menu.mjs','compare-rich-menu-cleanup.mjs','ci-e2e.mjs','fix1-evidence.mjs',
  'build.mjs','watercolor.mjs','native.cs','independent.cs','administrator.manifest'
]);
// Relative to photo-inbox, not a basename or ci-* glob.
const installerTests=new Set([
  'installer/ci-issue20-e2e.mjs',
  'installer/ci-issue20-repro.mjs',
  'installer/ci-issue27-e2e.mjs',
]);
const prefix='app/photo-inbox/';
const manifestName='payload-sha256.json';
export const pdfiumPayloadFiles=Object.freeze(['package.json','LICENSE.md','THIRD_PARTY_NOTICES.md',
  'dist/index.cjs','dist/index.esm.js','dist/pdfium.wasm'].map(file=>'app/node_modules/@hyzyla/pdfium/'+file));
export const richMenuPayloadFiles=Object.freeze(['rich-menu.png','rich-menu-drawing.png'].map(file=>prefix+'assets/'+file));
const slash=name=>name.replaceAll('\\','/');
const previouslyIncluded=name=>name.split('/').every(part=>!part.startsWith('verify')&&!omittedNames.has(part));
export function includeProductFile(relative){
  const name=slash(relative);
  return previouslyIncluded(name)&&!installerTests.has(name.toLowerCase());
}

async function files(root){
  const result=new Map();
  for(const entry of await readdir(root,{recursive:true,withFileTypes:true})){
    if(entry.isDirectory())continue;
    const file=path.join(entry.parentPath,entry.name),key=slash(path.relative(root,file));
    if(!entry.isFile())throw Error('PAYLOAD_INVALID_FILE: '+key);
    result.set(key,file);
  }
  return result;
}
async function digest(file){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}

// Check the expanded ZIP against the pre-compression manifest AND the original
// product tree. A filter can omit a required file from both ZIP and manifest.
export async function verifyExpandedPayload({source,expanded,manifest,required}){
  const actual=await files(expanded);
  if(!actual.has(manifestName)||await readFile(actual.get(manifestName),'utf8')!==JSON.stringify(manifest)){
    throw Error('PAYLOAD_MANIFEST_MISMATCH');
  }
  actual.delete(manifestName);
  const listed=new Map(),seen=new Set();
  for(const [relative,hash] of Object.entries(manifest)){
    const key=slash(relative),folded=key.toLowerCase();
    if(key.split('/').some(p=>!p||p==='.'||p==='..'||p.includes(':'))||seen.has(folded)||folded===manifestName){
      throw Error('PAYLOAD_INVALID_PATH: '+key);
    }
    listed.set(key,hash);seen.add(folded);
  }
  for(const key of new Set([...actual.keys(),...listed.keys()])){
    const lower=key.toLowerCase();
    if(lower.startsWith(prefix)&&installerTests.has(lower.slice(prefix.length)))throw Error('PAYLOAD_CI_SCRIPT: '+key);
    if(!actual.has(key)||!listed.has(key))throw Error('PAYLOAD_FILE_SET_MISMATCH: '+key);
  }
  for(const key of required){
    if(!actual.has(slash(key)))throw Error('PAYLOAD_REQUIRED_FILE_MISSING: '+key);
  }
  const originals=await files(source);
  for(const [name,file] of originals){
    if(!previouslyIncluded(name)||installerTests.has(name.toLowerCase()))continue;
    if(!listed.has(prefix+name))throw Error('PAYLOAD_PRODUCT_OMITTED: '+name);
    if(await digest(file)!==listed.get(prefix+name))throw Error('PAYLOAD_SOURCE_MISMATCH: '+name);
  }
  for(const [key,file] of actual){
    if(key.startsWith(prefix)){
      const name=key.slice(prefix.length);
      if(!originals.has(name)||!previouslyIncluded(name))throw Error('PAYLOAD_PRODUCT_UNEXPECTED: '+name);
    }
    if(await digest(file)!==listed.get(key))throw Error('PAYLOAD_HASH_MISMATCH: '+key);
  }
  return actual.size;
}
