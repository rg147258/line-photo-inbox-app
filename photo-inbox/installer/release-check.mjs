import {RELEASE_PUBLIC_KEY,verifyReleaseManifest} from './client.mjs';
import {createReleaseCheckerInternal} from './release-check-internal.mjs';

// 僅登入版可使用固定的正式來源。未內建公鑰時連快取都不讀取。
export function createReleaseChecker({root,currentVersion,now=Date.now,login=false}){
 const verify=!login||!RELEASE_PUBLIC_KEY
  ? null
  : manifest=>verifyReleaseManifest(manifest,currentVersion,RELEASE_PUBLIC_KEY,'login');
 return createReleaseCheckerInternal({root,currentVersion,now,verify,kind:login?'login':undefined,request:verify?globalThis.fetch:undefined});
}
