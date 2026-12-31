#!/usr/bin/env node
/**
 * Host-side smoke gate for the collected HarmonyOS payload (no device needed).
 *
 * It starts the real payload entry (`dsh-server.js`) with the host Node executable using the
 * same flags as the phone's default compat runtime (`--jitless --expose-internals`), then checks:
 *   - the ready marker, ARK_SERVER_READY stdout line and redacted server log;
 *   - the one-time token exchange (303 + HttpOnly cookie) and unauthenticated 401;
 *   - the authenticated Web UI shell (`__DSH_BOOT__`, title, entry script, plugin bundle);
 *   - DSH profile/workspace files created under the sandbox HOME.
 *
 * Usage:
 *   node scripts/smoke-node24.mjs [--jit] [--keep]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const payloadDir = path.join(root, 'entry', 'src', 'main', 'resources', 'resfile', 'dsh');
const serverEntry = path.join(payloadDir, 'dsh-server.js');
const useJit = process.argv.includes('--jit');
const keep = process.argv.includes('--keep');
const mode = useJit ? 'jit' : 'compat';
const TARGET_NODE = 'v24.2.0';

let failures = 0;
const pass = (name, detail = '') => console.log(`  PASS  ${name}${detail ? ' - ' + detail : ''}`);
const fail = (name, detail = '') => {
  failures += 1;
  console.error(`  FAIL  ${name}${detail ? ' - ' + detail : ''}`);
};
const check = (condition, name, detail = '') => {
  if (condition) pass(name, detail);
  else fail(name, detail);
};

if (!existsSync(serverEntry)) {
  console.error(`x missing payload entry: ${serverEntry} (run collect-dsh.mjs --apply first)`);
  process.exit(2);
}

console.log(`runtime: host=${process.version} target=${TARGET_NODE} mode=${mode}`);
if (!process.version.startsWith('v24.2.')) {
  console.warn('  note: host Node differs from the device runtime; results are host-equivalence evidence, not a device run');
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-harmony-smoke-'));
const filesDir = path.join(tmp, 'files');
const workspace = path.join(filesDir, 'workspace');
mkdirSync(workspace, { recursive: true });
const readyFile = path.join(filesDir, 'payload', 'server.ready.json');
const serverLog = path.join(filesDir, 'logs', 'server.log');

const env = {
  ...process.env,
  HOME: filesDir,
  USERPROFILE: filesDir,
  NODE_BRIDGE_READONLY_ROOT: payloadDir,
  DSH_WRAPPER_READY_FILE: readyFile,
  DSH_WRAPPER_SERVER_LOG: serverLog,
  DSH_WRAPPER_HOST: '127.0.0.1',
  DSH_WRAPPER_VERSION: '0.4.1',
  NO_PROXY: '127.0.0.1,localhost,::1',
  no_proxy: '127.0.0.1,localhost,::1',
};
delete env.DSH_HOME;
delete env.DEEPSEEK_BASE_URL;
delete env.HTTP_PROXY;
delete env.HTTPS_PROXY;
delete env.ALL_PROXY;
delete env.http_proxy;
delete env.https_proxy;
delete env.all_proxy;

const flags = [...(useJit ? [] : ['--jitless']), '--expose-internals', serverEntry];
const child = spawn(process.execPath, flags, { cwd: payloadDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
child.stdout.on('data', (d) => (stdout += d.toString()));
child.stderr.on('data', (d) => (stderr += d.toString()));

function waitReady(timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      try {
        if (existsSync(readyFile)) {
          const info = JSON.parse(readFileSync(readyFile, 'utf8'));
          if (info && info.port > 0 && typeof info.url === 'string') {
            clearInterval(timer);
            resolve(info);
            return;
          }
        }
      } catch {
        // Marker may be mid-rename; retry next tick.
      }
      if (child.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`server exited early with code ${child.exitCode}\n${stderr.slice(-1500)}\n${stdout.slice(-1500)}`));
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`server did not become ready in ${timeoutMs} ms\n${stderr.slice(-1500)}\n${stdout.slice(-1500)}`));
        return;
      }
    }, 250);
  });
}

async function http(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
}

async function run() {
  const info = await waitReady(180000);
  pass('server ready', `port=${info.port} version=${info.version}`);
  const origin = `http://127.0.0.1:${info.port}`;
  const token = new URL(info.url).searchParams.get('token') || '';
  check(token.length >= 20, 'ready marker carries one-time launch token', `length=${token.length}`);

  // Secret hygiene: the raw token must never reach stdout or the host server log.
  check(stdout.includes('ARK_SERVER_READY'), 'ARK_SERVER_READY emitted on stdout');
  check(!stdout.includes(token), 'launch token absent from stdout');
  const logText = existsSync(serverLog) ? readFileSync(serverLog, 'utf8') : '';
  check(logText.length > 0 && logText.includes('web ready'), 'host server.log records web ready');
  check(!logText.includes(token), 'launch token absent from server.log');
  if (!useJit) check(logText.includes('compat active=true'), 'compat layer active in --jitless mode');

  // Unauthenticated index request is rejected.
  const unauth = await http(`${origin}/`, { redirect: 'manual' });
  check(unauth.status === 401, 'unauthenticated / rejected', `status=${unauth.status}`);

  // Token exchange: 303 + HttpOnly cookie, redirect to clean `./`.
  const exchange = await http(info.url, { redirect: 'manual' });
  const cookies = typeof exchange.headers.getSetCookie === 'function'
    ? exchange.headers.getSetCookie()
    : [exchange.headers.get('set-cookie') || ''];
  const setCookie = cookies.find((c) => c && c.startsWith('dsh-auth-')) || '';
  check(exchange.status === 303, 'token URL redirects', `status=${exchange.status} location=${exchange.headers.get('location')}`);
  check(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'), 'token exchange sets HttpOnly SameSite=Strict cookie');
  const cookie = setCookie.split(';')[0];

  // Authenticated Web UI shell.
  const page = await http(`${origin}/`, { headers: { cookie, accept: 'text/html' } });
  const html = await page.text();
  check(page.status === 200 && /<title>DeepSeek Harness<\/title>/.test(html), 'Web UI shell served', `${html.length} B`);
  check(html.includes('__DSH_BOOT__') && html.includes('@deepseek-ai/dsh-client-'), 'boot manifest and client plugin roster injected');
  const entryMatch = html.match(/<script type="module"[^>]*src="\.\/(assets\/[^"]+\.js)"/);
  if (entryMatch) {
    const asset = await http(`${origin}/${entryMatch[1]}`, { headers: { cookie } });
    const body = await asset.text();
    check(asset.status === 200 && body.length > 1000, 'Web UI entry script served', `${entryMatch[1]} (${body.length} B)`);
  } else {
    fail('Web UI entry script served', 'no module entry script in index HTML');
  }
  const pluginMatch = html.match(/(?:href|src)="(plugins\/\?\?[^"]+)"/);
  if (pluginMatch) {
    const pluginUrl = `${origin}/${pluginMatch[1].replace(/&amp;/g, '&')}`;
    const plugin = await http(pluginUrl, { headers: { cookie } });
    const body = await plugin.text();
    check(plugin.status === 200 && body.length > 1000, 'client plugin bundle served', `${body.length} B`);
  } else {
    fail('client plugin bundle served', 'no combined plugins/?? URL in index HTML');
  }

  // Sandbox state created by DSH itself.
  const profilePkg = path.join(filesDir, 'dsh', 'profiles', 'web', 'package.json');
  check(existsSync(profilePkg) && statSync(profilePkg).size > 0, 'DSH profile initialized under sandbox DSH_HOME', profilePkg);
  const workspaceStore = path.join(filesDir, 'dsh', 'storages', 'workspace.json');
  check(existsSync(workspaceStore) && statSync(workspaceStore).size > 0, 'workspace store initialized under sandbox', workspaceStore);
  const manifest = JSON.parse(readFileSync(path.join(payloadDir, 'manifest.json'), 'utf8'));
  check(manifest.dshVersion === '0.4.1-alpha.1' && manifest.transforms.some((t) => t.includes('dsh-harmonyos-tools')),
    'payload manifest present', `${manifest.totals.count} files / ${(manifest.totals.bytes / 1048576).toFixed(1)} MB`);
}

let failure;
try {
  await run();
} catch (error) {
  failure = error;
  fail('smoke run', error && error.message ? error.message : String(error));
} finally {
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (keep) console.log(`  kept sandbox: ${filesDir}`);
  else rmSync(tmp, { recursive: true, force: true });
}

if (failure) console.error(String(failure.stack || failure));
if (failures > 0) {
  console.error(`\nFAILED: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nOK: host payload smoke passed');
