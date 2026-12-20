import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createReleaseDownload} from '../../photo-inbox/installer/release-download.mjs';
import {createReleaseCheckerInternal,releaseAssetUrl} from '../../photo-inbox/installer/release-check-internal.mjs';
import {verifyReleaseManifest} from '../../photo-inbox/installer/client.mjs';

export const currentVersion='0.5.9',nextVersion='0.5.10';
export const setupBytes=Buffer.from('synthetic setup bytes');
export const filename=`LINEPhotoInbox-${nextVersion}-Setup.exe`;
export const cdn='https://assets.release.invalid/github-production-release-asset/test/setup';
export const hostileNotes='<img src=x onerror="window.untrustedRelease = true">\n改善更新與收件';
const latest='https://api.release.invalid/repos/test/inbox/releases/latest';

export function signingFixture(){
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const manifest=({version=nextVersion,size=setupBytes.length,notes=hostileNotes,bytes=setupBytes}={})=>{
  const fields={version,filename:`LINEPhotoInbox-${version}-Setup.exe`,size,sha256:createHash('sha256').update(bytes).digest('hex'),notes};
  return JSON.stringify({...fields,signature:sign(null,Buffer.from(JSON.stringify(fields)),privateKey).toString('base64')});
 };
 return {publicKey,manifest};
}

export async function fakeReleaseSite(root){
 const {publicKey,manifest}=signingFixture();
 const server=createServer((req,res)=>{
  f.paths.push(req.url);
  if(req.url==='/latest')res.end(JSON.stringify({draft:false,prerelease:false,tag_name:f.tag,
   assets:[{name:'release-manifest.json',browser_download_url:'https://outside.invalid/fake'},{name:filename}]}));
  else if(req.url==='/manifest')res.end(f.manifestBody);
  else f.respond(req,res);
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}`;
 const f={
  manifest,publicKey,origin,paths:[],attempts:[],handed:[],tag:'v'+nextVersion,manifestBody:manifest(),
  request(url,options){
   f.attempts.push(url);
   assert.equal(options.redirect,'manual');
   assert.equal(options.credentials,'omit');
   const route=new Map([[latest,'/latest'],[releaseAssetUrl(f.tag,'release-manifest.json'),'/manifest'],
    [releaseAssetUrl(f.tag,filename),'/setup'],[cdn,'/cdn']]).get(url);
   assert.ok(route,'禁止測試傳輸連向本機假站以外的任何目的地');
   return fetch(origin+route,options);
  },
  respond(_req,res){res.end(setupBytes);},
  close(){server.close();server.closeAllConnections();},
  checker(options){
   return createReleaseCheckerInternal({root,currentVersion,request:f.request,verify:body=>verifyReleaseManifest(body,currentVersion,publicKey),...options});
  },
  downloader(options){
   return createReleaseDownload({root,currentVersion,publicKey,request:f.request,freeSpace:async()=>1n<<40n,
    install:async(file,{version})=>{
     assert.deepEqual(await readFile(file),setupBytes);
     f.handed.push(version);
     return {version,completed:true};
    },...options});
  },
  candidate(body=f.manifestBody,tag=f.tag){return {manifest:body,tag};},
 };
 return f;
}
