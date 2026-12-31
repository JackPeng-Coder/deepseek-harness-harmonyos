#!/usr/bin/env node
/**
 * Assemble the runtime payload shipped in the HAP under
 * `entry/src/main/resources/resfile/dsh/`.
 *
 * Steps:
 *   1. install @deepseek-ai/dsh@<version> (production deps, ignore-scripts) into a staging dir,
 *      or copy an existing install with `--npm-dir <dir>`;
 *   2. prune host-only native/platform packages, source maps, type declarations and sources;
 *   3. apply HarmonyOS transforms: JS shim for node-addon-require-builtin, empty cua.patch.yml,
 *      hidden PTC preset, direct-tool standard preset with in-process glob/grep tools;
 *   4. copy the Node host entry, compat layer, node-bridge bootstrap and local plugins;
 *   5. write manifest.json + README.md and, with `--apply`, atomically replace resfile/dsh.
 *
 * Usage:
 *   node scripts/collect-dsh.mjs [--apply] [--npm-dir <existing-install-dir>]
 *
 * Without --apply the script audits the assembly in a staging directory and removes it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'entry', 'src', 'main', 'resources', 'resfile', 'dsh');
const payloadSrc = path.join(root, 'payload');
const pluginSrc = path.join(root, 'plugins', 'dsh-harmonyos-tools');
const APPLY = process.argv.includes('--apply');
const npmDirArg = process.argv.indexOf('--npm-dir');
const NPM_DIR = npmDirArg >= 0 ? path.resolve(process.argv[npmDirArg + 1] ?? '') : '';
const DSH_VERSION = process.env.DSH_VERSION ?? '0.4.1-alpha.1';
const BASELINE = process.env.DSH_BASELINE ?? 'c66d0951286d8351e85186dc50d660ae2703ba4c';
const NODE_VERSION = '24.2.0';
const NPM_BIN = process.env.NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm');

if (NPM_DIR && !existsSync(path.join(NPM_DIR, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))) {
  console.error(`x --npm-dir does not contain node_modules/@deepseek-ai/dsh: ${NPM_DIR}`);
  process.exit(2);
}

const report = {
  removedPackages: [],
  removedDirs: [],
  removedFiles: 0,
  removedBytes: 0,
};

function dirSize(p) {
  let total = 0;
  try {
    const st = statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const e of readdirSync(p, { withFileTypes: true })) total += dirSize(path.join(p, e.name));
  } catch {
    // Missing or unreadable entries count as zero.
  }
  return total;
}

function remove(p, label = path.relative(stage, p).split(path.sep).join('/')) {
  if (!existsSync(p)) return;
  const bytes = dirSize(p);
  rmSync(p, { recursive: true, force: true });
  report.removedDirs.push({ path: label, mb: +(bytes / 1048576).toFixed(1) });
  report.removedBytes += bytes;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function spawnNpm(args, cwd, stdio) {
  if (process.platform === 'win32') {
    const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', [NPM_BIN, ...args].map(quote).join(' ')], {
      cwd,
      stdio,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
  }
  return spawnSync(NPM_BIN, args, {
    cwd,
    stdio,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  });
}

function run(command, args, cwd) {
  console.log(`> ${command} ${args.join(' ')}`);
  const result = spawnNpm(args, cwd, 'inherit');
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with code ${result.status}`);
}

function installDependencies(stageDir) {
  if (NPM_DIR) {
    console.log(`-- copying existing install from ${NPM_DIR}`);
    cpSync(path.join(NPM_DIR, 'node_modules'), path.join(stageDir, 'node_modules'), { recursive: true });
    return;
  }
  writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify({
    name: 'dsh-harmonyos-payload',
    private: true,
    dependencies: { '@deepseek-ai/dsh': DSH_VERSION },
  }, null, 2) + '\n');
  console.log(`-- installing @deepseek-ai/dsh@${DSH_VERSION} (production dependencies, ignore-scripts)`);
  run(NPM_BIN, ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], stageDir);
  for (const leftover of ['package-lock.json', 'node_modules/.package-lock.json']) {
    rmSync(path.join(stageDir, leftover), { force: true });
  }
  const installed = JSON.parse(readFileSync(path.join(stageDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8'));
  if (installed.version !== DSH_VERSION) {
    throw new Error(`installed @deepseek-ai/dsh version mismatch: expected ${DSH_VERSION}, got ${installed.version}`);
  }
}

const PLATFORM_DIRS = [
  '@deepseek-ai/libreoffice-kit-win32-x64', '@deepseek-ai/libreoffice-kit-win32-arm64',
  '@deepseek-ai/libreoffice-kit-darwin-arm64', '@deepseek-ai/libreoffice-kit-darwin-x64',
  '@deepseek-ai/libreoffice-kit-linux-arm64-glibc', '@deepseek-ai/libreoffice-kit-linux-x64-glibc',
  '@deepseek-ai/libreoffice-kit-linux-arm64-musl', '@deepseek-ai/libreoffice-kit-linux-x64-musl',
  '@deepseek-ai/dsh-cua-windows', '@deepseek-ai/dsh-cua-macos', '@deepseek-ai/dsh-cua-darwin-arm64', '@deepseek-ai/dsh-cua-darwin-x64', '@deepseek-ai/dsh-cua-linux',
  '@deepseek-ai/node-addon-system-darwin-arm64', '@deepseek-ai/node-addon-system-darwin-x64', '@deepseek-ai/node-addon-system-linux-arm64', '@deepseek-ai/node-addon-system-linux-x64',
  '@img/sharp-win32-x64', '@img/sharp-darwin-arm64', '@img/sharp-darwin-x64', '@img/sharp-linux-arm64', '@img/sharp-linux-x64', '@img/sharp-libvips-linux-arm64', '@img/sharp-libvips-linux-x64',
  '@img/sharp-linuxmusl-arm64', '@img/sharp-linuxmusl-x64', '@img/sharp-libvips-linuxmusl-arm64', '@img/sharp-libvips-linuxmusl-x64',
  '@vscode/ripgrep-win32-x64', '@vscode/ripgrep-win32-arm64', '@vscode/ripgrep-linux-x64', '@vscode/ripgrep-linux-arm64', '@vscode/ripgrep-darwin-arm64', '@vscode/ripgrep-darwin-x64',
  '@koromix/koffi-win32-x64', '@koromix/koffi-linux-x64', '@koromix/koffi-linux-arm64', '@koromix/koffi-linux-armhf', '@koromix/koffi-darwin-arm64', '@koromix/koffi-darwin-x64',
  'sherpa-onnx-win-x64', 'sherpa-onnx-win-arm64', 'sherpa-onnx-linux-x64', 'sherpa-onnx-linux-arm64', 'sherpa-onnx-darwin-arm64', 'sherpa-onnx-darwin-x64',
  'node-addon-require-builtin-win32-x64-msvc', 'node-addon-require-builtin-win32-arm64-msvc', 'node-addon-require-builtin-win32-ia32-msvc',
  'node-addon-require-builtin-linux-x64-gnu', 'node-addon-require-builtin-linux-arm64-gnu', 'node-addon-require-builtin-linux-x64-musl', 'node-addon-require-builtin-linux-arm64-musl',
  'node-addon-require-builtin-darwin-x64', 'node-addon-require-builtin-darwin-arm64',
  'node-addon-native-custom-loader',
  'node-pty', '@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds',
  '@deepseek-ai/dsh-experimental-inspector/lib/devtools',
  '@types', '.bin',
];

const REMOVE_EXT = new Set(['.map', '.tsbuildinfo', '.pdb', '.lib', '.a', '.obj', '.exe', '.dll', '.so', '.dylib', '.node']);
const ROOT_PRUNE_DSH = new Set(['src', 'test', 'tests', '__tests__', '__mocks__', 'example', 'examples', 'docs']);
const ROOT_PRUNE_OTHER = new Set(['test', 'tests', '__tests__', '__mocks__', 'example', 'examples', 'docs']);
const REMOVE_FILE_RE = /^(README|CHANGELOG|HISTORY|CONTRIBUTING|AUTHORS|CODE_OF_CONDUCT|SECURITY)(\..*)?$/i;

function pruneTree(stageDir) {
  const nm = path.join(stageDir, 'node_modules');
  for (const d of PLATFORM_DIRS) remove(path.join(nm, ...d.split('/')), `node_modules/${d}`);

  const isDts = (name) => /\.d\.[cm]?ts$/.test(name) || /\.d\.[cm]?ts\.map$/.test(name);
  const walkPackage = (dir, depth, allowSrc) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const pruneDirs = allowSrc ? ROOT_PRUNE_DSH : ROOT_PRUNE_OTHER;
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && pruneDirs.has(e.name)) {
          remove(abs);
          continue;
        }
        walkPackage(abs, depth + 1, allowSrc);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (REMOVE_EXT.has(ext) || isDts(e.name) || REMOVE_FILE_RE.test(e.name)) {
          try {
            const size = statSync(abs).size;
            rmSync(abs, { force: true });
            report.removedFiles += 1;
            report.removedBytes += size;
          } catch {
            // Best-effort prune.
          }
        }
      }
    }
  };

  for (const e of readdirSync(nm, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '.bin') continue;
    if (e.name.startsWith('@')) {
      const scopeDir = path.join(nm, e.name);
      for (const s of readdirSync(scopeDir, { withFileTypes: true })) {
        if (s.isDirectory()) walkPackage(path.join(scopeDir, s.name), 0, e.name === '@deepseek-ai');
      }
    } else {
      walkPackage(path.join(nm, e.name), 0, false);
    }
  }

  // Drop now-empty scope directories.
  for (const e of readdirSync(nm, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('@')) continue;
    const scopeDir = path.join(nm, e.name);
    for (const s of readdirSync(scopeDir)) {
      const sp = path.join(scopeDir, s);
      if (existsSync(sp) && readdirSync(sp).length === 0) rmSync(sp, { recursive: true, force: true });
    }
    if (readdirSync(scopeDir).length === 0) rmSync(scopeDir, { recursive: true, force: true });
  }
}

function replaceOnce(file, pattern, replacement, label) {
  const before = readFileSync(file, 'utf8');
  if (!pattern.test(before)) throw new Error(`transform anchor missing (${label}): ${file}`);
  pattern.lastIndex = 0;
  const after = before.replace(pattern, replacement);
  if (after === before) throw new Error(`transform made no change (${label}): ${file}`);
  writeFileSync(file, after);
  return { file, label };
}

function applyTransforms(stageDir) {
  const nm = path.join(stageDir, 'node_modules');
  const transforms = [];

  // 1. Native addon -> --expose-internals JS shim.
  const addonDir = path.join(nm, 'node-addon-require-builtin');
  if (!existsSync(addonDir)) throw new Error('missing node-addon-require-builtin in installed payload');
  cpSync(path.join(payloadSrc, 'overrides', 'node-addon-require-builtin', 'lib', 'index.js'),
    path.join(addonDir, 'lib', 'index.js'));
  transforms.push('node-addon-require-builtin -> JS --expose-internals shim');

  // 1b. Native POSIX flock -> single-process no-op (one in-process DSH runtime per app).
  const systemDir = path.join(nm, '@deepseek-ai', 'node-addon-system');
  if (!existsSync(systemDir)) throw new Error('missing @deepseek-ai/node-addon-system in installed payload');
  cpSync(path.join(payloadSrc, 'overrides', 'node-addon-system', 'lib', 'flock.js'),
    path.join(systemDir, 'lib', 'flock.js'));
  transforms.push('node-addon-system/lib/flock.js -> single-process JS replacement');

  // 2. Remove CUA rows (native Windows/macOS providers are not usable in the HarmonyOS sandbox).
  cpSync(path.join(payloadSrc, 'overrides', 'cua.patch.yml'),
    path.join(nm, '@deepseek-ai', 'dsh-web-app', 'cua.patch.yml'));
  transforms.push('dsh-web-app/cua.patch.yml -> []');

  const presets = path.join(nm, '@deepseek-ai', 'dsh-web-app', 'presets');
  // 3. Hide the PTC preset: its run_code tool launches a child Node process, unavailable on HarmonyOS.
  const ptc = replaceOnce(path.join(presets, 'ptc.patch.yml'),
    /([ \t]*)id: ptc\r?\n([ \t]*)order: 1\r?\n/,
    '$1id: ptc\n$2order: 1\n$2availability: hidden\n',
    'hide PTC preset');
  transforms.push('presets/ptc.patch.yml -> availability: hidden');

  // 4. Direct-tool standard preset: disable shell tools, swap ripgrep-backed search for the
  //    in-process @deepseek-ai/dsh-harmonyos-tools plugin.
  const standard = path.join(presets, 'standard.patch.yml');
  replaceOnce(standard,
    /([ \t]*- id: tool-bash\r?\n[ \t]*name: '@deepseek-ai\/dsh-tool-bash'\r?\n[ \t]*disabled: )[^\r\n]+/,
    '$1true', 'disable tool-bash in standard preset');
  replaceOnce(standard,
    /([ \t]*- id: tool-pwsh\r?\n[ \t]*name: '@deepseek-ai\/dsh-tool-pwsh'\r?\n[ \t]*disabled: )[^\r\n]+/,
    '$1true', 'disable tool-pwsh in standard preset');
  replaceOnce(standard,
    /([ \t]*)- id: tool-fs-search\r?\n[ \t]*name: '@deepseek-ai\/dsh-tool-fs-search'\r?\n[ \t]*config:\r?\n[ \t]*sampleOverCapGlobResults: false\r?\n/,
    '$1- id: tool-harmonyos-search\n$1  name: \'@deepseek-ai/dsh-harmonyos-tools\'\n',
    'swap tool-fs-search for in-process harmonyos tools');
  transforms.push('presets/standard.patch.yml -> no shell; glob/grep via @deepseek-ai/dsh-harmonyos-tools');
  void ptc;

  // 5. Local in-process search plugin, declared as a web-app bundle dependency so the
  //    profile runtime resolution (which maps bundle rows to installation packages) finds it.
  const pluginDest = path.join(nm, '@deepseek-ai', 'dsh-harmonyos-tools');
  mkdirSync(pluginDest, { recursive: true });
  cpSync(path.join(pluginSrc, 'package.json'), path.join(pluginDest, 'package.json'));
  cpSync(path.join(pluginSrc, 'lib'), path.join(pluginDest, 'lib'), { recursive: true });
  const webAppPkgPath = path.join(nm, '@deepseek-ai', 'dsh-web-app', 'package.json');
  const webAppPkg = JSON.parse(readFileSync(webAppPkgPath, 'utf8'));
  webAppPkg.dependencies = { ...webAppPkg.dependencies, '@deepseek-ai/dsh-harmonyos-tools': DSH_VERSION };
  writeFileSync(webAppPkgPath, JSON.stringify(webAppPkg, null, 2) + '\n');
  transforms.push('node_modules/@deepseek-ai/dsh-harmonyos-tools (in-process glob/grep) + dsh-web-app dependency');

  // 6. Host entry, compat layer, node-bridge bootstrap and overlay.
  cpSync(path.join(payloadSrc, 'dsh-server.js'), path.join(stageDir, 'dsh-server.js'));
  cpSync(path.join(payloadSrc, 'harmony.patch.yml'), path.join(stageDir, 'harmony.patch.yml'));
  cpSync(path.join(payloadSrc, 'lib'), path.join(stageDir, 'lib'), { recursive: true });
  cpSync(path.join(payloadSrc, 'jitless'), path.join(stageDir, 'jitless'), { recursive: true });
  cpSync(path.join(payloadSrc, 'bridge', 'bootstrap.js'), path.join(stageDir, 'bootstrap.js'));
  cpSync(path.join(payloadSrc, 'bridge', 'host.js'), path.join(stageDir, 'host.js'));
  transforms.push('dsh-server.js + bootstrap.js + lib/ + jitless/ + harmony.patch.yml');

  // 7. Root manifest: CommonJS so dsh-server.js and lib/*.js load as CJS; package dirs keep their own type.
  writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify({
    name: 'dsh-harmonyos-payload',
    version: DSH_VERSION,
    private: true,
    type: 'commonjs',
    description: 'Generated DeepSeek Harness runtime payload for HarmonyOS',
  }, null, 2) + '\n');

  return transforms;
}

function walkFiles(dir, prefix, outList) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(abs, rel, outList);
    else outList.push({ rel, abs, size: statSync(abs).size });
  }
}

function writeManifest(stageDir, transforms) {
  const files = [];
  walkFiles(stageDir, '', files);
  const totals = { count: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) };
  const critical = [
    'dsh-server.js',
    'harmony.patch.yml',
    'jitless/index.js',
    'jitless/fetch-shim.js',
    'bootstrap.js',
    'node_modules/@deepseek-ai/dsh/lib/bin.js',
    'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html',
    'node_modules/@deepseek-ai/dsh-web-app/cua.patch.yml',
    'node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml',
    'node_modules/@deepseek-ai/dsh-web-app/presets/ptc.patch.yml',
    'node_modules/@deepseek-ai/dsh-harmonyos-tools/lib/index.js',
    'node_modules/node-addon-require-builtin/lib/index.js',
    'node_modules/@deepseek-ai/node-addon-system/lib/flock.js',
  ].map((rel) => {
    const abs = path.join(stageDir, ...rel.split('/'));
    if (!existsSync(abs)) throw new Error(`manifest critical file missing: ${rel}`);
    return { path: rel, sha256: sha256(abs), size: statSync(abs).size };
  });
  const manifest = {
    schema: 1,
    baseline: BASELINE,
    dshVersion: DSH_VERSION,
    node: NODE_VERSION,
    target: 'harmonyos-arm64',
    transforms,
    pruning: {
      removedDirs: report.removedDirs.sort((a, b) => b.mb - a.mb).slice(0, 40),
      removedFiles: report.removedFiles,
      removedMB: +(report.removedBytes / 1048576).toFixed(1),
    },
    totals,
    critical,
  };
  writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

function safeNpmVersion() {
  try {
    const r = spawnNpm(['--version'], undefined, ['ignore', 'pipe', 'ignore']);
    return r.status === 0 ? r.stdout.toString().trim() : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

mkdirSync(path.dirname(out), { recursive: true });
const stage = mkdtempSync(path.join(path.dirname(out), '.collect-stage-'));
let manifest;
try {
  installDependencies(stage);
  pruneTree(stage);
  const transforms = applyTransforms(stage);
  cpSync(path.join(payloadSrc, 'README.payload.md'), path.join(stage, 'README.md'));
  manifest = writeManifest(stage, transforms);
} catch (error) {
  rmSync(stage, { recursive: true, force: true });
  console.error(`x assembly failed (staging cleaned): ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
}

console.log(`-- collect audit (${APPLY ? 'apply' : 'dry-run'}) --`);
console.log(`dsh ${manifest.dshVersion} / node ${manifest.node} / baseline ${manifest.baseline.slice(0, 12)}`);
console.log(`files: ${manifest.totals.count} / ${(manifest.totals.bytes / 1048576).toFixed(1)} MB`);
console.log(`pruned: ${manifest.pruning.removedFiles} files, ${manifest.pruning.removedMB} MB (largest dirs: `
  + manifest.pruning.removedDirs.slice(0, 5).map((r) => `${r.path} ${r.mb}MB`).join(', ') + ')');
console.log(`transforms: ${manifest.transforms.length}`);
for (const t of manifest.transforms) console.log(`  - ${t}`);
console.log(`npm: ${safeNpmVersion()}`);

if (!APPLY) {
  rmSync(stage, { recursive: true, force: true });
  console.log('dry-run passed; rerun with --apply to replace resfile/dsh');
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
renameSync(stage, out);
console.log(`ok: wrote ${out}`);
