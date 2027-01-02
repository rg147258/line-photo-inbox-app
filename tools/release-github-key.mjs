import {createHash,generateKeyPairSync} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {LOGIN_RELEASE_REPOSITORY} from '../photo-inbox/installer/release-check-internal.mjs';
import {gh,githubApi,githubPages} from './release-github.mjs';

const environment='release-signing';
const secretName='LOGIN_RELEASE_PRIVATE_KEY';
class KeySetupError extends Error{}
function requireThat(condition,message){
 if(!condition)throw new KeySetupError(message);
}

function checkSecret(run,root){
 return githubPages(run,root+'/secrets?per_page=100').flatMap(page=>{
  requireThat(Array.isArray(page.secrets),'GitHub 密鑰清單無法核對。');
  return page.secrets;
 }).some(secret=>secret.name===secretName);
}

export function provisionSigningKey({repo,rotate=false,run=gh,output=console.log}){
 requireThat(repo===LOGIN_RELEASE_REPOSITORY,'請指定程式內建發行來源的公開庫。');
 const root='repos/'+repo+'/environments/'+environment;
 try{
  const remote=githubApi(run,'repos/'+repo);
  requireThat(remote.full_name===repo&&remote.visibility==='public'&&remote.private===false,
   'GitHub 回傳的庫名或公開狀態不符。');
  const settings=githubApi(run,root);
  requireThat(settings.name===environment,'找不到 release-signing 環境。');
  const policy=settings.deployment_branch_policy;
  requireThat(policy?.custom_branch_policies===true&&policy.protected_branches===false,
   '環境必須明確限定 main 分支。');
  const rules=githubPages(run,root+'/deployment-branch-policies?per_page=100').flatMap(page=>{
   requireThat(Array.isArray(page.branch_policies),'GitHub 分支規則無法核對。');
   return page.branch_policies;
  });
  requireThat(rules.length===1&&rules[0].type==='branch'&&rules[0].name==='main',
   '環境只可有一條 main 分支規則。');
  requireThat(settings.protection_rules?.some(rule=>rule.type==='required_reviewers'&&rule.reviewers?.length>0),
   '環境必須指定核准人。');
  const exists=checkSecret(run,root);
  requireThat(exists===rotate,exists?'同名密鑰已存在。換金鑰請明確加上 --rotate。':'找不到要更換的密鑰。');
 }catch(error){
  if(error instanceof KeySetupError)throw error;
  throw new KeySetupError('GitHub 設定讀取失敗，未送出密鑰。');
 }

 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const publicPem=publicKey.export({type:'spki',format:'pem'});
 const fingerprint=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
 // 公鑰先交給作者，送出後即使讀回失敗也能取用。
 output(publicPem.trimEnd());
 output('公鑰 SHA-256 指紋 '+fingerprint);
 const der=privateKey.export({type:'pkcs8',format:'der'});
 let pem;
 try{
  pem=Buffer.from('-----BEGIN PRIVATE KEY-----\n'+der.toString('base64')+'\n-----END PRIVATE KEY-----\n');
  try{run(['secret','set',secretName,'--env',environment,'--repo','github.com/'+repo],pem);}
  catch{throw new KeySetupError('送出密鑰時 GitHub CLI 失敗，請先在環境設定確認是否已收下，再決定是否重試。');}
 }finally{
  der.fill(0);
  pem?.fill(0);
 }
 try{
  if(!checkSecret(run,root))throw Error();
 }catch{
  throw new KeySetupError('GitHub CLI 已回報送出成功，後續讀回密鑰名稱失敗。請保留上方公鑰並到環境設定確認。');
 }
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{
 const [repo,option,...rest]=process.argv.slice(2);
 requireThat(repo&&!rest.length&&(option===undefined||option==='--rotate'),
  '用法：node tools/release-github-key.mjs OWNER/REPO [--rotate]');
 provisionSigningKey({repo,rotate:option==='--rotate'});
}catch(error){
 console.error(error instanceof KeySetupError?error.message:'建立金鑰失敗。');
 process.exitCode=1;
}
