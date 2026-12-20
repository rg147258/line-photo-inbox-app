import {RELEASE_PUBLIC_KEY,verifyReleaseManifest} from './client.mjs';
import {createReleaseCheckerInternal} from './release-check-internal.mjs';

// 正式入口不讀取網址、測試傳輸或外部公鑰。未核准來源前維持關閉。
export function createReleaseChecker({root,currentVersion,now=Date.now}){
 const verify=RELEASE_PUBLIC_KEY==null||RELEASE_PUBLIC_KEY===''
  ? null
  : manifest=>verifyReleaseManifest(manifest,currentVersion);
 return createReleaseCheckerInternal({root,currentVersion,now,verify});
}
