#!/usr/bin/env node
/**
 * Mobile browser smoke for the collected DeepSeek Harness HarmonyOS payload.
 *
 * Boots the real payload entry with the host Node executable in compat mode
 * (`--jitless --expose-internals`), points DEEPSEEK_BASE_URL at an in-process mock Anthropic
 * Messages server, opens the authenticated loopback URL in headless Chromium/Edge at a phone
 * viewport (390x844, touch, DPR 2), and exercises:
 *   - preview notice + "add API key" onboarding, model auto-selection;
 *   - home, sidebar, composer, no horizontal overflow;
 *   - a text chat turn, a `write` tool turn, and our in-process `glob` + `grep` tools;
 *   - session persistence under the sandbox DSH_HOME and the written workspace file.
 *
 * Usage:
 *   node scripts/mobile-web-smoke.mjs [--headful] [--keep] [--out <dir>]
 * Env:
 *   PLAYWRIGHT_CORE_PATH  path to playwright-core/index.mjs (default: resolve 'playwright-core')
 *   BROWSER_PATH          Chromium/Edge executable (default: known paths or playwright's Chromium)
 *   DSH_KOFFI_WIN_DIR     Windows host only: directory of @koromix/koffi-win32-x64 used during the run
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const payloadDir = path.join(root, 'entry', 'src', 'main', 'resources', 'resfile', 'dsh');
const serverEntry = path.join(payloadDir, 'dsh-server.js');
const outDir = path.resolve(root, process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'docs/screenshots');
const headful = process.argv.includes('--headful');
const keep = process.argv.includes('--keep');

async function loadPlaywright() {
  const normalize = (mod) => {
    const pw = mod.chromium ? mod : (mod.default ?? {});
    if (!pw.chromium) throw new Error('playwright-core did not export chromium');
    return pw;
  };
  if (process.env.PLAYWRIGHT_CORE_PATH) {
    return normalize(await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_CORE_PATH)).href));
  }
  try {
    const require = createRequire(import.meta.url);
    return normalize(await import(pathToFileURL(require.resolve('playwright-core')).href));
  } catch {
    throw new Error('playwright-core not found; run `npm install` in harmony/ or set PLAYWRIGHT_CORE_PATH');
  }
}

function findBrowser(chromium) {
  if (process.env.BROWSER_PATH && existsSync(process.env.BROWSER_PATH)) return process.env.BROWSER_PATH;
  try {
    const bundled = chromium.executablePath();
    if (bundled && existsSync(bundled)) return bundled;
  } catch {
    // Playwright browser not installed.
  }
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

if (!existsSync(serverEntry)) {
  console.error(`missing payload: ${serverEntry}`);
  process.exit(2);
}

// Windows host only: DSH uses koffi for Win32 file/process helpers during agent turns. The
// shipped payload intentionally prunes native modules; temporarily borrow the host build.
let borrowedKoffi = '';
if (process.platform === 'win32') {
  const dest = path.join(payloadDir, 'node_modules', '@koromix', 'koffi-win32-x64');
  if (!existsSync(dest)) {
    const source = process.env.DSH_KOFFI_WIN_DIR
      ? [process.env.DSH_KOFFI_WIN_DIR].find((p) => existsSync(path.join(p, 'win32_x64', 'koffi.node')))
      : undefined;
    if (source) {
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(source, dest, { recursive: true });
      borrowedKoffi = dest;
    } else {
      console.warn('  note: @koromix/koffi-win32-x64 not available; Windows host agent tool turns may fail (set DSH_KOFFI_WIN_DIR)');
    }
  }
}

const { chromium } = await loadPlaywright();
const executablePath = findBrowser(chromium);
if (!executablePath) {
  console.error('No Chromium-based browser found; set BROWSER_PATH');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------
// Mock Anthropic Messages endpoint (DeepSeek adapter uses POST <base>/v1/messages SSE).
// ---------------------------------------------------------------------------
const mock = {
  requests: 0,
  toolNames: [],
  scenarios: [],
  firstToolList: [],
};
const toolResultCount = (body) => (body.messages || []).reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result').length : 0), 0);
const textOf = (msg) => typeof msg.content === 'string' ? msg.content : (msg.content || []).map((b) => b.type === 'text' ? b.text : '').join('');
const latestPrompt = (body) => {
  const users = (body.messages || []).filter((m) => m.role === 'user');
  for (let i = users.length - 1; i >= 0; i--) {
    const text = textOf(users[i]);
    if (text.trim().length > 0 && !text.trim().startsWith('Generate the session title')) return text;
  }
  return '';
};

const mockServer = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = JSON.parse(raw); } catch { /* non-JSON probe */ }
    mock.requests += 1;
    if (req.method === 'POST' && /\/messages(\?|$)/.test(req.url) && body) {
      const tools = (body.tools || []).map((t) => t.name);
      if (mock.firstToolList.length === 0 && tools.length > 0) mock.firstToolList = tools;
      for (const t of tools) if (!mock.toolNames.includes(t)) mock.toolNames.push(t);
      const model = body.model || 'deepseek-flash';
      const prompt = latestPrompt(body);
      const results = toolResultCount(body);
      const isTitle = /Generate the session title/.test(textOf((body.messages || []).find((m) => m.role === 'user') || {}));
      const scenario = isTitle ? 'title' : /SEARCH_FILES/.test(prompt) ? 'search' : /WRITE_FILE/.test(prompt) ? 'write' : 'chat';
      if (!isTitle && mock.scenarios[mock.scenarios.length - 1] !== scenario + ':' + results) mock.scenarios.push(scenario + ':' + results);
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const textTurn = (text, stopReason = 'end_turn') => {
        send('message_start', { type: 'message_start', message: { id: 'msg_mock_' + mock.requests, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 1 } } });
        send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
        send('content_block_stop', { type: 'content_block_stop', index: 0 });
        send('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 } });
        send('message_stop', { type: 'message_stop' });
      };
      const toolTurn = (name, input) => {
        send('message_start', { type: 'message_start', message: { id: 'msg_mock_' + mock.requests, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 1 } } });
        send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_mock_' + mock.requests, name, input: {} } });
        send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        send('content_block_stop', { type: 'content_block_stop', index: 0 });
        send('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 12 } });
        send('message_stop', { type: 'message_stop' });
      };
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      if (isTitle) {
        textTurn('手机端测试会话');
      } else if (scenario === 'write') {
        if (results === 0 && tools.includes('write')) toolTurn('write', { file_path: 'harmony-note.txt', content: 'hello from mock tool\n' });
        else textTurn('TOOL_OK 文件已通过 write 工具写入 harmony-note.txt。');
      } else if (scenario === 'search') {
        if (results === 0 && tools.includes('glob')) toolTurn('glob', { pattern: '*.txt' });
        else if (results === 1 && tools.includes('grep')) toolTurn('grep', { pattern: 'hello from mock', include: '*.txt' });
        else textTurn('SEARCH_OK 已用进程内 glob 与 grep 找到 harmony-note.txt。');
      } else {
        textTurn('MOCK_OK 这是来自本地模拟模型的中文回复。');
      }
    } else if (req.method === 'GET' && /\/models/.test(req.url)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash', object: 'model' }, { id: 'deepseek-pro', object: 'model' }] }));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }
  });
});
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const mockPort = mockServer.address().port;

// ---------------------------------------------------------------------------
// Start the real payload host entry in compat mode.
// ---------------------------------------------------------------------------
const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-harmony-mobile-'));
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
  DEEPSEEK_BASE_URL: `http://127.0.0.1:${mockPort}`,
  NO_PROXY: '127.0.0.1,localhost,::1',
  no_proxy: '127.0.0.1,localhost,::1',
};
delete env.DSH_HOME;
delete env.HTTP_PROXY;
delete env.HTTPS_PROXY;
delete env.ALL_PROXY;
delete env.http_proxy;
delete env.https_proxy;
delete env.all_proxy;
const child = spawn(process.execPath, ['--jitless', '--expose-internals', serverEntry], { cwd: payloadDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
child.stdout.on('data', (d) => (stdout += d.toString()));
child.stderr.on('data', (d) => (stderr += d.toString()));

function waitReady(timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      try {
        if (existsSync(readyFile)) {
          const info = JSON.parse(readFileSync(readyFile, 'utf8'));
          if (info && info.port > 0 && info.url) {
            clearInterval(timer);
            resolve(info);
            return;
          }
        }
      } catch {
        // retry while the marker is being renamed
      }
      if (child.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`server exited early (${child.exitCode}): ${stderr.slice(-1500)}`));
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`server not ready after ${timeoutMs} ms: ${stderr.slice(-1500)}`));
      }
    }, 250);
  });
}

const results = { passed: [], failed: [] };
const pass = (name, detail = '') => { results.passed.push({ name, detail }); console.log(`  PASS  ${name}${detail ? ' - ' + detail : ''}`); };
const fail = (name, detail = '') => { results.failed.push({ name, detail }); console.error(`  FAIL  ${name}${detail ? ' - ' + detail : ''}`); };
const check = (condition, name, detail = '') => { if (condition) pass(name, detail); else fail(name, detail); };

function findFile(dir, name) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return ''; }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return abs;
    if (e.isDirectory()) {
      const found = findFile(abs, name);
      if (found) return found;
    }
  }
  return '';
}

let browser;
let pageErrors = [];
let consoleErrors = [];
let failure = null;
try {
  const info = await waitReady();
  const origin = `http://127.0.0.1:${info.port}`;
  console.log(`server=${origin} node=${process.version} browser=${executablePath}`);
  browser = await chromium.launch({ executablePath, headless: !headful, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN',
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(String(error && error.message ? error.message : error)));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

  const overflow = async () => page.evaluate(() => ({
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  const bodyText = async () => (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const waitForText = async (needle, timeoutMs = 60000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const text = await bodyText();
      if (text.includes(needle)) return true;
      if (/处理失败|本轮运行失败|内部出错/.test(text) && !needle.includes('FAIL')) return false;
      await page.waitForTimeout(500);
    }
    return false;
  };
  const sendMessage = async (text) => {
    const composer = page.locator('[contenteditable="true"]:visible, textarea:visible').first();
    await composer.click({ force: true });
    await composer.pressSequentially(text, { delay: 6 });
    await page.waitForTimeout(350);
    const send = page.locator('button[aria-label="发送消息"]:visible, button[aria-label="Send message"]:visible').first();
    await send.click({ force: true });
  };

  // 1. Load authenticated URL; the server exchanges the token for a cookie and redirects to `/`.
  const response = await page.goto(info.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  check(response && response.status() === 200, 'index.html loaded', `status=${response?.status()}`);
  await page.waitForTimeout(6500);
  const title = await page.title();
  const finalUrl = page.url();
  check(title === 'DeepSeek Harness', 'document title', title);
  check(!/[?&]token=/.test(finalUrl), 'launch token removed from address bar', finalUrl);
  const viewport = await overflow();
  check(viewport.scrollWidth <= viewport.clientWidth + 1, 'no horizontal overflow on phone home', `${viewport.scrollWidth} <= ${viewport.clientWidth}`);

  // 2. Preview notice + onboarding: add the mock API key.
  const preview = page.getByRole('button', { name: /继续|Continue/i }).first();
  if (await preview.count()) { await preview.click({ force: true }); await page.waitForTimeout(1500); }
  const addKey = page.getByRole('button', { name: /添加 API Key|Add API Key/i }).first();
  check(await addKey.count() > 0, 'onboarding offers API key setup');
  if (await addKey.count()) {
    await addKey.click({ force: true });
    await page.waitForTimeout(1200);
    await page.locator('input[type="password"]:visible').first().fill('sk-mock-harmonyos-smoke');
    await page.getByRole('button', { name: /保存并继续|Save/i }).first().click({ force: true });
    await page.waitForTimeout(2500);
  }
  // The first load creates the default workspace asynchronously; reload once so the home screen
  // picks up the now-existing default workspace (subsequent launches show it immediately).
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  // On a brand-new DSH home the default workspace is created during the first page load; select
  // it from the workspace menu so the composer becomes active.
  const workspaceButton = page.locator('button[aria-label="选择工作区"]:visible, button[aria-label="Select workspace"]:visible').first();
  if (await workspaceButton.count()) {
    await workspaceButton.click({ force: true });
    await page.waitForTimeout(900);
    const workspaceOption = page.getByRole('menuitem', { name: /默认工作区|default-workspace/i }).first();
    if (await workspaceOption.count()) {
      await workspaceOption.click({ force: true });
      await page.waitForTimeout(2200);
    }
  }
  let homeText = await bodyText();
  // Select the DeepSeek model when the fresh home did not auto-select one (the empty-state label
  // differs between builds/locales, so click whenever no DeepSeek model is shown).
  const modelButton = page.locator('button[aria-label^="选择模型"]:visible, button[aria-label^="Select model"]:visible').first();
  for (let attempt = 0; attempt < 6; attempt++) {
    const buttonText = (await modelButton.count()) ? await modelButton.innerText().catch(() => '') : '';
    if (/DeepSeek-V4/i.test(buttonText) || /DeepSeek-V4/i.test(homeText)) break;
    if (await modelButton.count()) {
      await modelButton.click({ force: true });
      await page.waitForTimeout(900);
      const modelOption = page.getByRole('menuitem').filter({ hasText: /DeepSeek/i }).first();
      try {
        await modelOption.waitFor({ state: 'visible', timeout: 6000 });
        await modelOption.click({ force: true });
      } catch {
        await page.keyboard.press('Escape').catch(() => {});
      }
      await page.waitForTimeout(1600);
    } else {
      await page.waitForTimeout(1000);
    }
    homeText = await bodyText();
  }
  const modelSelected = /DeepSeek-V4/i.test(homeText);
  check(modelSelected && /探索未至之境/.test(homeText), 'home screen with model selected', homeText.slice(0, 180));
  const homeShot = path.join(outDir, 'mobile-home.png');
  await page.screenshot({ path: homeShot });
  console.log(`  screenshot: ${homeShot}`);

  // 3. Phone sidebar.
  const sidebarToggle = page.locator('button[aria-label="打开侧边栏"]:visible, button[aria-label="Open sidebar"]:visible').first();
  if (await sidebarToggle.count()) { await sidebarToggle.click({ force: true }); await page.waitForTimeout(1400); }
  const sidebarText = await bodyText();
  check(/新会话|New session/i.test(sidebarText) && /默认工作区|default-workspace/i.test(sidebarText), 'phone sidebar opens with workspace and new session');
  const sidebarViewport = await overflow();
  check(sidebarViewport.scrollWidth <= sidebarViewport.clientWidth + 1, 'sidebar has no horizontal overflow', `${sidebarViewport.scrollWidth} <= ${sidebarViewport.clientWidth}`);
  const sidebarShot = path.join(outDir, 'mobile-sidebar.png');
  await page.screenshot({ path: sidebarShot });
  console.log(`  screenshot: ${sidebarShot}`);
  const closeSidebar = page.locator('button[aria-label="关闭侧边栏"]:visible, button[aria-label="Close sidebar"]:visible').first();
  if (await closeSidebar.count()) await closeSidebar.click({ force: true });
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(900);

  // 4. Text chat turn.
  await sendMessage('你好，请介绍一下你自己');
  const chatOk = await waitForText('MOCK_OK');
  if (!chatOk) {
    const detailButton = page.getByRole('button', { name: /详情|Details/i }).last();
    if (await detailButton.count()) {
      await detailButton.click({ force: true }).catch(() => {});
      await page.waitForTimeout(700);
    }
  }
  check(chatOk, 'chat reply rendered on phone', chatOk ? 'MOCK_OK' : (await bodyText()).slice(0, 420));
  await page.waitForTimeout(1200);
  const chatViewport = await overflow();
  check(chatViewport.scrollWidth <= chatViewport.clientWidth + 1, 'chat screen has no horizontal overflow', `${chatViewport.scrollWidth} <= ${chatViewport.clientWidth}`);
  const chatShot = path.join(outDir, 'mobile-chat.png');
  await page.screenshot({ path: chatShot });
  console.log(`  screenshot: ${chatShot}`);

  // 5. Tool turn: write a file into the session workspace.
  await sendMessage('WRITE_FILE 请把一段内容写入 harmony-note.txt');
  const toolOk = await waitForText('TOOL_OK');
  check(toolOk, 'write tool turn completed', toolOk ? 'TOOL_OK' : (await bodyText()).slice(0, 220));
  const noteFile = findFile(filesDir, 'harmony-note.txt');
  check(noteFile !== '' && readFileSync(noteFile, 'utf8') === 'hello from mock tool\n', 'write tool created workspace file', noteFile || 'not found');

  // 6. Search turn: in-process glob + grep (no ripgrep binary, no subprocess).
  await sendMessage('SEARCH_FILES 请找到 harmony-note.txt 并搜索其中的内容');
  const searchOk = await waitForText('SEARCH_OK');
  check(searchOk, 'in-process glob + grep turn completed', searchOk ? 'SEARCH_OK' : (await bodyText()).slice(0, 260));
  check(mock.toolNames.includes('glob') && mock.toolNames.includes('grep'), 'glob and grep tools advertised', mock.toolNames.filter((n) => /glob|grep|write|read|bash|pwsh/.test(n)).join(', '));
  check(!mock.toolNames.includes('bash') && !mock.toolNames.includes('pwsh'), 'shell tools disabled in HarmonyOS standard preset');
  await page.waitForTimeout(1200);
  const toolShot = path.join(outDir, 'mobile-tool.png');
  await page.screenshot({ path: toolShot });
  console.log(`  screenshot: ${toolShot}`);

  // 7. Sandbox persistence and secret hygiene.
  const sessionsDir = path.join(filesDir, 'dsh', 'sessions');
  const sessionFiles = [];
  const collectSessions = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) collectSessions(abs);
      else if (/session\.v\d+\.jsonl/.test(e.name)) sessionFiles.push(abs);
    }
  };
  collectSessions(sessionsDir);
  check(sessionFiles.length > 0, 'sessions persisted under sandbox DSH_HOME', `${sessionFiles.length} file(s)`);
  const workspaceStore = path.join(filesDir, 'dsh', 'storages', 'workspace.json');
  const storeText = existsSync(workspaceStore) ? readFileSync(workspaceStore, 'utf8') : '';
  let workspaceInsideSandbox = false;
  try {
    const realHome = realpathSync.native(filesDir).replace(/\\/g, '/').toLowerCase();
    const environments = JSON.parse(storeText).tables?.environments || {};
    workspaceInsideSandbox = Object.values(environments).some((env) => (env.resources || []).some((r) =>
      typeof r.path === 'string' && r.path.replace(/\\/g, '/').toLowerCase().startsWith(realHome + '/')));
  } catch {
    // Reported by the check below.
  }
  check(storeText.includes('default-workspace') && workspaceInsideSandbox,
    'default workspace lives inside sandbox HOME', 'Documents/deepseek-harness/default-workspace');
  const logText = existsSync(serverLog) ? readFileSync(serverLog, 'utf8') : '';
  const token = new URL(info.url).searchParams.get('token') || '';
  check(token.length > 0 && !logText.includes(token) && !stdout.includes(token), 'launch token redacted from logs/stdout');
  check(pageErrors.length === 0, 'no page errors', pageErrors.slice(0, 2).join(' | '));
  if (consoleErrors.length > 0) console.warn(`  note: console errors (${consoleErrors.length}): ${consoleErrors.slice(0, 3).join(' | ')}`);

  writeFileSync(path.join(outDir, 'mobile-smoke.json'), JSON.stringify({
    at: new Date().toISOString(),
    hostNode: process.version,
    mode: 'compat (--jitless --expose-internals)',
    viewport,
    title,
    finalUrl,
    model: /DeepSeek-V4\.1[^ ]*|DeepSeek[^ ]*/i.exec(homeText)?.[0] || '',
    mock: { requests: mock.requests, firstToolList: mock.firstToolList, scenarios: mock.scenarios },
    workspaceFile: noteFile.replace(filesDir, '<filesDir>').replace(/\\/g, '/'),
    sessionFiles: sessionFiles.length,
    passed: results.passed.length,
    failed: results.failed.length,
    consoleErrors,
  }, null, 2) + '\n');
} catch (error) {
  failure = error;
  fail('mobile smoke run', error && error.stack ? error.stack : String(error));
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  mockServer.close();
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (borrowedKoffi) rmSync(path.join(payloadDir, 'node_modules', '@koromix'), { recursive: true, force: true });
  if (keep) console.log(`  kept sandbox: ${filesDir}`);
  else rmSync(tmp, { recursive: true, force: true });
}

if (failure) console.error(String(failure.stack || failure));
if (results.failed.length > 0) {
  console.error(`\nFAILED: ${results.failed.length} check(s) failed`);
  process.exit(1);
}
console.log(`\nOK: mobile web smoke passed (${results.passed.length} checks)`);
