#!/usr/bin/env node
/**
 * Static verification of the assembled unsigned HarmonyOS HAP.
 *
 * Parses the ZIP central directory without external tools and checks:
 *   - module.json: bundle name, version, device types (phone first), permissions (no JIT ACL);
 *   - native libraries: libnode.so / libc++_shared.so / bridge libraries and libnode.so hash
 *     against runtime.lock.json;
 *   - resources/resfile/dsh payload: required files, manifest critical SHA-256 values,
 *     HarmonyOS transforms (JS internals shim, no CUA, hidden PTC, direct-tool standard preset,
 *     in-process glob/grep plugin) and absence of foreign native binaries.
 *
 * Usage:
 *   node scripts/verify-hap.mjs [--hap <path>]
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hapArg = process.argv.indexOf('--hap');
const hapPath = hapArg >= 0 ? path.resolve(process.argv[hapArg + 1] ?? '') : path.join(root, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-unsigned.hap');
const lock = JSON.parse(readFileSync(path.join(root, 'runtime.lock.json'), 'utf8'));

let failures = 0;
const pass = (name, detail = '') => console.log(`  PASS  ${name}${detail ? ' - ' + detail : ''}`);
const fail = (name, detail = '') => { failures += 1; console.error(`  FAIL  ${name}${detail ? ' - ' + detail : ''}`); };
const check = (ok, name, detail = '') => { if (ok) pass(name, detail); else fail(name, detail); };

if (!existsSync(hapPath)) {
  console.error(`x HAP not found: ${hapPath} (build with hvigorw assembleHap first)`);
  process.exit(2);
}

const buf = readFileSync(hapPath);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// --- Minimal ZIP reader (central directory + stored/deflate entries) ---
let eocd = -1;
for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
  if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
if (eocd < 0) throw new Error('not a ZIP/HAP archive: EOCD not found');
const totalEntries = buf.readUInt16LE(eocd + 10);
const cdSize = buf.readUInt32LE(eocd + 12);
const cdOffset = buf.readUInt32LE(eocd + 16);
if (cdOffset === 0xffffffff || totalEntries === 0xffff) throw new Error('ZIP64 HAP is not supported by this verifier');

const entries = new Map();
let offset = cdOffset;
for (let i = 0; i < totalEntries; i++) {
  if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error(`bad central directory signature at ${offset}`);
  const method = buf.readUInt16LE(offset + 10);
  const compressedSize = buf.readUInt32LE(offset + 20);
  const uncompressedSize = buf.readUInt32LE(offset + 24);
  const nameLen = buf.readUInt16LE(offset + 28);
  const extraLen = buf.readUInt16LE(offset + 30);
  const commentLen = buf.readUInt16LE(offset + 32);
  const localOffset = buf.readUInt32LE(offset + 42);
  const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
  entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
  offset += 46 + nameLen + extraLen + commentLen;
}
function readEntry(name) {
  const entry = entries.get(name);
  if (!entry) return null;
  const at = entry.localOffset;
  if (buf.readUInt32LE(at) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
  const nameLen = buf.readUInt16LE(at + 26);
  const extraLen = buf.readUInt16LE(at + 28);
  const start = at + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRawSync(raw);
  throw new Error(`unsupported ZIP compression method ${entry.method} for ${name}`);
}

console.log(`HAP: ${hapPath}`);
console.log(`size: ${(buf.length / 1048576).toFixed(1)} MiB / entries: ${entries.size} / sha256: ${sha256(buf).slice(0, 16)}...`);

// --- module.json ---
const moduleJson = JSON.parse(readEntry('module.json').toString('utf8'));
const app = moduleJson.app ?? {};
const mod = moduleJson.module ?? {};
const deviceTypes = mod.deviceTypes ?? [];
const perms = (mod.requestPermissions ?? []).map((p) => p.name);
check(app.bundleName === 'io.github.jackpengcoder.deepseekharness', 'bundleName', app.bundleName);
check(app.versionName === '0.4.1' && app.versionCode === 401, 'app version', `${app.versionName} (${app.versionCode})`);
check(deviceTypes[0] === 'phone' && deviceTypes.includes('tablet') && deviceTypes.includes('2in1'),
  'deviceTypes phone-first', deviceTypes.join(', '));
// Packed values encode major*10^7 + minor*10^5 + patch*10^3 + API level (5.0.5(17), 6.1.1(24)).
check(app.minAPIVersion % 1000 === 17 && app.targetAPIVersion % 1000 === 24, 'API levels', `min=${app.minAPIVersion} target=${app.targetAPIVersion} (API 17 / 24)`);
check(perms.includes('ohos.permission.INTERNET') && perms.includes('ohos.permission.GET_NETWORK_INFO'),
  'network permissions present');
check(!perms.some((p) => p.includes('ALLOW_WRITABLE_CODE_MEMORY')) && mod.definePermissions === undefined,
  'no restricted JIT ACL permission in default build');
check(mod.abilities?.some((a) => a.name === 'EntryAbility' && a.launchType === 'singleton'), 'singleton EntryAbility');

// --- native libraries ---
for (const lib of ['libnode.so', 'libc++_shared.so', 'libnode_bridge.so', 'libnode_host_client.so']) {
  check(entries.has(`libs/arm64-v8a/${lib}`), `native lib libs/arm64-v8a/${lib}`);
}
const libnode = readEntry('libs/arm64-v8a/libnode.so');
const libnodeSha = sha256(libnode);
check(libnode.length === lock.runtime.libnode.size && libnodeSha === lock.runtime.libnode.sha256,
  'libnode.so matches runtime.lock.json', `${libnode.length} B / ${libnodeSha.slice(0, 16)}...`);

// --- resfile payload ---
const PREFIX = 'resources/resfile/dsh/';
const dshNames = [...entries.keys()].filter((n) => n.startsWith(PREFIX));
const relNames = new Set(dshNames.map((n) => n.slice(PREFIX.length)));
check(relNames.size > 13000, 'payload file count', `${relNames.size} files`);

const required = [
  'dsh-server.js', 'bootstrap.js', 'host.js', 'package.json', 'harmony.patch.yml', 'manifest.json', 'README.md',
  'lib/env.js', 'lib/ready.js', 'jitless/index.js', 'jitless/fetch-shim.js', 'jitless/http-lazy-undici.js',
  'node_modules/@deepseek-ai/dsh/lib/bin.js',
  'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html',
  'node_modules/@deepseek-ai/dsh-web-app/cua.patch.yml',
  'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml',
  'node_modules/@deepseek-ai/dsh-web-app/presets/ptc.patch.yml',
  'node_modules/@deepseek-ai/dsh-harmonyos-tools/package.json',
  'node_modules/@deepseek-ai/dsh-harmonyos-tools/lib/index.js',
  'node_modules/node-addon-require-builtin/lib/index.js',
  'node_modules/@deepseek-ai/node-addon-system/lib/flock.js',
];
for (const rel of required) check(relNames.has(rel), `payload contains ${rel}`);

const manifest = JSON.parse(readEntry(`${PREFIX}manifest.json`).toString('utf8'));
check(manifest.dshVersion === '0.4.1-alpha.1' && manifest.baseline.startsWith('c66d0951286d'), 'manifest baseline', `${manifest.dshVersion} @ ${manifest.baseline.slice(0, 12)}`);
let criticalOk = 0;
const criticalProblems = [];
for (const item of manifest.critical ?? []) {
  const data = readEntry(`${PREFIX}${item.path}`);
  if (!data || data.length !== item.size || sha256(data) !== item.sha256) criticalProblems.push(item.path);
  else criticalOk += 1;
}
check(criticalProblems.length === 0 && criticalOk > 0, 'manifest critical SHA-256 values match HAP files', `${criticalOk}/${manifest.critical?.length ?? 0}`);
if (criticalProblems.length) fail('critical mismatches', criticalProblems.join(', '));

const cua = readEntry(`${PREFIX}node_modules/@deepseek-ai/dsh-web-app/cua.patch.yml`).toString('utf8');
check(cua.includes('[]'), 'CUA patch neutralized');
const ptc = readEntry(`${PREFIX}node_modules/@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`).toString('utf8');
check(/id: ptc\r?\n\s+order: 1\r?\n\s+availability: hidden/.test(ptc), 'PTC preset hidden');
const standard = readEntry(`${PREFIX}node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml`).toString('utf8');
check(standard.includes('@deepseek-ai/dsh-harmonyos-tools') && !standard.includes('@deepseek-ai/dsh-tool-fs-search'),
  'standard preset uses in-process harmonyos search tools');
check(!/id: tool-bash\r?\n\s+name: '@deepseek-ai\/dsh-tool-bash'\r?\n\s+disabled: (?!true)/.test(standard)
  && !/id: tool-pwsh\r?\n\s+name: '@deepseek-ai\/dsh-tool-pwsh'\r?\n\s+disabled: (?!true)/.test(standard),
  'standard preset disables shell tools');
const shim = readEntry(`${PREFIX}node_modules/node-addon-require-builtin/lib/index.js`).toString('utf8');
check(shim.includes('require(moduleId)') && !shim.includes('.node'), 'node-addon-require-builtin replaced by JS --expose-internals shim');
const flock = readEntry(`${PREFIX}node_modules/@deepseek-ai/node-addon-system/lib/flock.js`).toString('utf8');
check(flock.includes('tryLockExclusive') && !flock.includes('system.node'), 'native flock replaced by single-process JS shim');
const overlay = readEntry(`${PREFIX}harmony.patch.yml`).toString('utf8');
check(overlay.includes('default: standard') && overlay.includes('documentsDirectory') && overlay.includes('mode: danger-full-access') && overlay.includes('policy: never'),
  'HarmonyOS overlay selects standard preset, sandbox Documents dir and app-sandbox permission mode');
const webAppPkg = JSON.parse(readEntry(`${PREFIX}node_modules/@deepseek-ai/dsh-web-app/package.json`).toString('utf8'));
check(webAppPkg.dependencies?.['@deepseek-ai/dsh-harmonyos-tools'] !== undefined, 'dsh-web-app declares harmonyos tools dependency');

const forbidden = dshNames.filter((n) => {
  const rel = n.slice(PREFIX.length);
  return /\.(exe|dll|dylib|node|so)$/i.test(rel)
    || /\/(node-pty|@koromix\/koffi-|@img\/sharp-|@vscode\/ripgrep-|sherpa-onnx-(win|linux|darwin)|libreoffice-kit-(win|linux|darwin)|dsh-cua-(windows|macos|darwin|linux)|node-addon-require-builtin-|node-addon-system-(linux|darwin|win32))/.test(rel);
});
check(forbidden.length === 0, 'no foreign native binaries/packages in payload', forbidden.slice(0, 3).join(', '));

if (failures > 0) {
  console.error(`\nFAILED: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nOK: HAP static verification passed');
