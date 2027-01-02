import {createCipheriv,createHash,createPrivateKey,createPublicKey,generateKeyPairSync,pbkdf2,randomBytes,timingSafeEqual} from 'node:crypto';
import {lstat,readdir} from 'node:fs/promises';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {emitKeypressEvents} from 'node:readline';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {outsideProject,prepareFields,publishFile,releaseJob,ReleaseError,requireEmbeddedKey,signReviewed} from './release.mjs';

const derive=promisify(pbkdf2);
const iterations=600000;
const privateName='login-release-private.pem';
const publicName='login-release-public.pem';
const fail=message=>{throw new ReleaseError(message);};
const spki=key=>key.export({type:'spki',format:'der'});
const fingerprint=key=>createHash('sha256').update(spki(key)).digest('hex');

// PKCS#8 EncryptedPrivateKeyInfo, PBES2 with PBKDF2-HMAC-SHA256 and AES-256-CBC.
function der(tag,...items){
 const body=Buffer.concat(items);
 const octets=body.length<128?[]:body.length<=255?[body.length]:[body.length>>8,body.length&255];
 return Buffer.concat([Buffer.from([tag,...(octets.length?[0x80|octets.length,...octets]:[body.length])]),body]);
}
const seq=(...items)=>der(0x30,...items);
const oid=hex=>der(6,Buffer.from(hex,'hex'));

async function encryptedPkcs8(key,password){
 const salt=randomBytes(32),iv=randomBytes(16);
 const secret=await derive(password,salt,iterations,32,'sha256');
 const clear=key.export({type:'pkcs8',format:'der'});
 try{
  const cipher=createCipheriv('aes-256-cbc',secret,iv);
  const ciphertext=Buffer.concat([cipher.update(clear),cipher.final()]);
  const count=Buffer.alloc(3);count.writeUIntBE(iterations,0,3);
  const prf=seq(oid('2a864886f70d0209'),der(5));
  const kdf=seq(oid('2a864886f70d01050c'),seq(der(4,salt),der(2,count),prf));
  const encryption=seq(oid('60864801650304012a'),der(4,iv));
  const encoded=seq(seq(oid('2a864886f70d01050d'),seq(kdf,encryption)),der(4,ciphertext));
  const rows=encoded.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ENCRYPTED PRIVATE KEY-----\n${rows}\n-----END ENCRYPTED PRIVATE KEY-----\n`;
 }finally{clear.fill(0);secret.fill(0);}
}

// 檔案總管的「複製路徑」會加上雙引號。
const unquote=value=>value.trim().replace(/^"(.*)"$/,'$1');

async function folderOutside(value){
 if(!value?.trim())fail('請輸入資料夾的完整路徑。');
 const dir=await outsideProject(unquote(value));
 if(!(await lstat(dir)).isDirectory())fail('請選擇資料夾。');
 return dir;
}

export async function generateLoginKey({ask,output}){
 const dir=await folderOutside(await ask('金鑰儲存資料夾（請先建立於專案外）'));
 const names=(await readdir(dir)).map(name=>name.toLowerCase());
 if(names.includes(privateName)||names.includes(publicName))fail('已有同名金鑰，請使用其他資料夾。原檔已保留。');
 const password=await ask('輸入至少 12 個字元的密碼（輸入不顯示）',true);
 try{
  if([...password.toString('utf8')].length<12)fail('密碼至少需要 12 個字元。');
  const repeated=await ask('再輸入一次密碼（輸入不顯示）',true);
  try{if(password.length!==repeated.length||!timingSafeEqual(password,repeated))fail('兩次輸入的密碼不同，未建立金鑰。');}
  finally{repeated.fill(0);}
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const encrypted=await encryptedPkcs8(privateKey,password);
  const restored=createPrivateKey({key:encrypted,passphrase:password});
  if(!createPublicKey(restored).equals(publicKey))fail('金鑰自我核對失敗，未存出檔案。');
  await publishFile(dir,privateName,encrypted);
  await publishFile(dir,publicName,publicKey.export({type:'spki',format:'pem'}));
  output(`已建立加密私鑰 ${privateName} 與公鑰 ${publicName}。`);
  output(`公鑰 SHA-256 指紋 ${fingerprint(publicKey)}`);
 }finally{password.fill(0);}
}

export async function signLoginKey({ask,output}){
 const selected=await ask('加密私鑰檔的完整路徑');
 if(!selected?.trim())fail('請選擇登入版加密私鑰檔。');
 const file=await outsideProject(unquote(selected));
 const info=await lstat(file);
 if(!info.isFile()||info.size<1||info.size>4096)fail('檔案格式不符，請選擇登入版加密私鑰檔。');
 const pem=await readFile(file);
 if(!/^-----BEGIN ENCRYPTED PRIVATE KEY-----\r?\n[A-Za-z0-9+\/=\r\n]+\r?\n-----END ENCRYPTED PRIVATE KEY-----(?:\r?\n)?$/.test(pem.toString('ascii')))
  fail('檔案格式不符，請選擇加密的 Ed25519 私鑰檔。');
 const dir=await folderOutside(await ask('登入版附件資料夾的完整路徑'));
 const receipts=(await readdir(dir)).filter(name=>/^login-build-\d+\.\d+\.\d+\.json$/.test(name));
 if(receipts.length!==1)fail('附件資料夾須有一份登入版建置紀錄。');
 const version=receipts[0].slice('login-build-'.length,-'.json'.length);
 const current=await ask('前一個正式版號（例如 1.0.0）');
 const job=await releaseJob({dir,current,version,kind:'login'});
 if(job.entries.includes(job.manifestName))fail('已有更新資訊檔，請使用新的附件資料夾。');
 const fields=await prepareFields(job);
 const password=await ask('輸入私鑰密碼（輸入不顯示）',true);
 let privateKey;
 try{privateKey=createPrivateKey({key:pem,passphrase:password});}
 catch{fail('密碼不正確，或加密私鑰檔已損壞。');}
 finally{password.fill(0);}
 if(privateKey.asymmetricKeyType!=='ed25519')fail('檔案中的金鑰不是登入版需要的 Ed25519 私鑰。');
 const key=createPublicKey(privateKey);
 requireEmbeddedKey(key);
 output(`版本 ${fields.version}\n檔名 ${fields.filename}\n大小 ${fields.size} 位元組\nSHA-256 ${fields.sha256}\n公鑰指紋 ${fingerprint(key)}\n更新說明\n${fields.notes}`);
 if(await ask('核對後請輸入「確認」以簽章')!=='確認')fail('已取消簽章。');
 await signReviewed(job,fields,key,privateKey);
 output(`已建立並核對 ${job.manifestName}。`);
}

function terminalPrompt(input,output){
 if(!input.isTTY||!output.isTTY)fail('請在互動式 Windows 終端機執行。密碼只能在隱藏輸入時輸入。');
 emitKeypressEvents(input);
 return (label,secret=false)=>new Promise((resolve,reject)=>{
  output.write(label+'：');
  const value=[];
  const raw=input.isRaw;
  function finish(error){
   input.off('keypress',key);
   input.setRawMode(raw);input.pause();output.write('\n');
   const result=Buffer.concat(value);
   for(const bytes of value)bytes.fill(0);
   if(error){result.fill(0);reject(error);}
   else if(secret)resolve(result);
   else resolve(result.toString('utf8'));
  }
  function key(character,info){
   if(info.ctrl&&info.name==='c'){finish(new ReleaseError('已取消。'));return;}
   if(info.name==='return'||info.name==='enter'){finish();return;}
   if(info.name==='backspace'){
    const bytes=value.pop();if(bytes){bytes.fill(0);if(!secret)output.write('\b \b');}return;
   }
   if(info.ctrl||info.meta||!character||/[\u0000-\u001f\u007f-\u009f]/u.test(character)||value.length>=2048)return;
   for(const char of character)value.push(Buffer.from(char,'utf8'));
   if(!secret)output.write(character);
  }
  input.on('keypress',key);input.setRawMode(true);input.resume();
 });
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)try{
 if(process.argv.length>2)fail('請執行 node tools/release-key.mjs，然後在畫面選擇操作。');
 const ask=terminalPrompt(process.stdin,process.stdout),output=text=>console.log(text);
 const option=await ask('輸入 1 產生金鑰，或輸入 2 簽章');
 if(option==='1')await generateLoginKey({ask,output});
 else if(option==='2')await signLoginKey({ask,output});
 else fail('請輸入 1 或 2。');
}catch(error){
 const files={EEXIST:'已有同名檔案。請使用新的資料夾。',ENOENT:'找不到指定的檔案或資料夾。',EACCES:'無法存取檔案，請檢查資料夾權限。'};
 console.error(error instanceof ReleaseError?error.message:files[error.code]??'操作未完成。請核對檔案格式與權限。');
 process.exitCode=1;
}
