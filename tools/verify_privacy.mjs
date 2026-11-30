#!/usr/bin/env node
/** 隐私口令工具回归断言。
 *  用 Vite 把 src/privacy.ts 打成 ESM，在 Node 里跑 hashing / 校验 / 坏凭据断言。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const outDir = path.resolve('.temp/privacy-test');
await build({
  configFile: false,
  logLevel: 'error',
  build: {
    outDir,
    emptyOutDir: true,
    lib: { entry: path.resolve('src/privacy.ts'), formats: ['es'], fileName: 'privacy' },
    rollupOptions: { output: { entryFileNames: 'privacy.mjs' } },
  },
});

const { makeCredential, checkCredential, normalizeCredential } =
  await import(pathToFileURL(path.join(outDir, 'privacy.mjs')).href);

// 1. 正确口令通过，错误口令拒绝
const cred = await makeCredential('我的口令123');
assert.equal(cred.scheme, 'pbkdf2-sha256');
assert.equal(cred.iterations, 120000);
assert.ok(cred.salt && cred.hash, '盐与哈希都应存在');
assert.equal(await checkCredential('我的口令123', cred), true, '正确口令应通过');
assert.equal(await checkCredential('我的口令12', cred), false, '错误口令应拒绝');
assert.equal(await checkCredential('', cred), false, '空口令应拒绝');

// 2. 同样的口令每次派生出不同的盐和哈希（不能可逆对照）
const again = await makeCredential('我的口令123');
assert.notEqual(again.salt, cred.salt, '每次应生成新盐');
assert.notEqual(again.hash, cred.hash, '同样的口令哈希也应不同');
assert.equal(await checkCredential('我的口令123', again), true, '新凭据仍能验证');

// 3. 存档里没有任何明文口令
const json = JSON.stringify(cred);
assert.ok(!json.includes('我的口令123'), '凭据序列化后不得含明文口令');

// 4. 坏凭据 / 空凭据一律拒绝，不抛错
assert.equal(await checkCredential('x', null), false);
assert.equal(await checkCredential('x', undefined), false);
assert.equal(await checkCredential('x', { ...cred, hash: '@@@bad-base64@@' }), false);
assert.equal(await checkCredential('x', { ...cred, scheme: 'md5' }), false);
assert.equal(await checkCredential('x', { ...cred, iterations: 1 }), false);

// 5. normalizeCredential 老档 / 坏档规整
assert.equal(normalizeCredential(null), null);
assert.equal(normalizeCredential({ salt: 3 }), null);
const normalized = normalizeCredential({ salt: 'AAAA', hash: 'BBBB' });
assert.equal(normalized.scheme, 'pbkdf2-sha256', '老档缺 scheme 时补默认');
assert.equal(normalized.iterations, 120000, '老档缺迭代次数时补默认');

// 6. 太短的口令拒绝
let shortRejected = false;
try { await makeCredential('abc'); } catch { shortRejected = true; }
assert.equal(shortRejected, true, '少于 4 位的口令应拒绝');

console.log('privacy: 6 组断言全部通过（口令校验 / 盐随机性 / 无明文 / 坏凭据 / 迁移规整 / 长度下限）');
