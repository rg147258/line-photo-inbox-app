import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifyPinnedUpdate,launchPinnedUpdate,pipeName,guardReceiptDestination} from '../photo-inbox/installer/client.mjs';

test('installer updates require an administrator-provisioned pin and reject changed bytes',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-update-')),installer=path.join(root,'fixture.exe'),bytes=Buffer.from('synthetic, never executed');
 await writeFile(path.join(root,'config.json'),'{}');assert.equal((await verifyPinnedUpdate(root,'0.3.0')).available,false);
 await writeFile(installer,bytes);const pin={version:'0.3.1',installer,sha256:createHash('sha256').update(bytes).digest('hex')};
 await writeFile(path.join(root,'config.json'),JSON.stringify({update:pin}));
 assert.equal((await verifyPinnedUpdate(root,'0.3.0')).version,'0.3.1');assert.equal((await verifyPinnedUpdate(root,'0.3.1')).available,false);
 await writeFile(installer,'corrupted update');await assert.rejects(verifyPinnedUpdate(root,'0.3.0'),/完整性/);
 await writeFile(path.join(root,'config.json'),JSON.stringify({update:{...pin,installer:'relative.exe'}}));await assert.rejects(verifyPinnedUpdate(root,'0.3.0'),/格式/);
 await writeFile(path.join(root,'config.json'),JSON.stringify({update:{...pin,installer:'https://example.invalid/setup.exe'}}));await assert.rejects(verifyPinnedUpdate(root,'0.3.0'),/格式/);
});

test('核定更新包只能升版，並按數字比較 0.5.10 和 0.5.9',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-update-version-'));
 const installer=path.join(root,'fixture.exe');
 const bytes=Buffer.from('synthetic, never executed');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const writePin=version=>writeFile(path.join(root,'config.json'),JSON.stringify({update:{version,installer,sha256}}));
 await writeFile(installer,bytes);

 await writePin('0.5.9');
 const older=await verifyPinnedUpdate(root,'0.5.10');
 assert.equal(older.available,false);
 assert.match(older.message,/較舊.*目前仍是 0\.5\.10，收件照常/);
 const same=await verifyPinnedUpdate(root,'0.5.9');
 assert.equal(same.available,false);
 assert.match(same.message,/相同.*目前仍是 0\.5\.9，收件照常/);
 await assert.rejects(launchPinnedUpdate(root,'0.5.10'),/較舊.*目前仍是 0\.5\.10，收件照常/);
 await assert.rejects(launchPinnedUpdate(root,'0.5.9'),/相同.*目前仍是 0\.5\.9，收件照常/);
 assert.deepEqual((await readdir(root)).sort(),['config.json','fixture.exe']);

 await writePin('0.5.10');
 assert.equal((await verifyPinnedUpdate(root,'0.5.9')).available,true);
 for(const version of ['v0.5.10','0.5','0.5.010','0.5.10-rc.1','0.5.10\n',['0.5.10']]){
  await writePin(version);
  await assert.rejects(verifyPinnedUpdate(root,'0.5.9'),/格式.*目前仍是 0\.5\.9，收件照常/);
 }
 await writePin('0.5.10');
 await assert.rejects(verifyPinnedUpdate(root,'不明版本'),/目前版本無法辨識，收件照常/);
});

test('management pipe names bind installations to an opaque fixed product namespace',()=>{
 const root=path.resolve('synthetic-install');assert.equal(pipeName(root),pipeName(root));assert.notEqual(pipeName(root),pipeName(root+'-other'));
 assert.match(pipeName(root),/^\\\\\.\\pipe\\LINEPhotoInbox-[a-f0-9]{24}$/);assert.ok(!pipeName(root).includes(root));
});

test('receipt destinations cannot overlap uninstall-owned files, including junction ancestors',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'pi-destination-')),install=path.join(root,'app'),sibling=path.join(root,'app-receipts');await mkdir(install);
 assert.equal(await guardReceiptDestination(sibling,install),sibling);
 await assert.rejects(guardReceiptDestination(install,install),/重疊/);
 await assert.rejects(guardReceiptDestination(path.join(install,'new','receipts'),install),/重疊/);
 await assert.rejects(guardReceiptDestination(root,install),/重疊/);
 const alias=path.join(root,'receipt-link');await symlink(install,alias,process.platform==='win32'?'junction':'dir');
 await assert.rejects(guardReceiptDestination(alias,install),/連結/);
 await assert.rejects(guardReceiptDestination(path.join(alias,'not-created','receipts'),install),/連結/);
});
