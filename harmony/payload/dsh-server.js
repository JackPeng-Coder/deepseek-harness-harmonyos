'use strict';
/**
 * HarmonyOS Node host entry for DeepSeek Harness (dsh).
 *
 * The HarmonyOS ArkTS shell starts the in-process Node v24.2.0 runtime with this file as
 * `NODE_BRIDGE_ENTRY`. Responsibilities:
 *   1. build the sandbox environment (HOME/DSH_HOME/TMPDIR/...) and working directories;
 *   2. install the `--jitless` compat layer before any DSH module is imported;
 *   3. intercept stdout, redact the one-time launch token, and write the ready marker;
 *   4. run `dsh web` in-process with the HarmonyOS overlay (direct-tool agent preset).
 *
 * `node::Start` can run only once per app process; failures are logged and reported through
 * `ARK_SERVER_FATAL` instead of calling `process.exit`, so the ArkTS UI can show diagnostics.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { buildEnv } = require('./lib/env');
const { appendLog, writeReady } = require('./lib/ready');

const FILES_DIR = process.env.HOME || process.env.USERPROFILE || '';
const HOST = process.env.DSH_WRAPPER_HOST || '127.0.0.1';
const VERSION = process.env.DSH_WRAPPER_VERSION || '0.4.1';
const READY_FILE = process.env.DSH_WRAPPER_READY_FILE
  || (FILES_DIR ? path.join(FILES_DIR, 'payload', 'server.ready.json') : '');
const SERVER_LOG = process.env.DSH_WRAPPER_SERVER_LOG
  || (FILES_DIR ? path.join(FILES_DIR, 'logs', 'server.log') : '');
const RUN_ROOT = process.env.NODE_BRIDGE_READONLY_ROOT || process.env.NODE_BRIDGE_PAYLOAD_ROOT || process.cwd();
const STARTED_AT = Date.now();
const TOKEN_PATTERN = /token=[A-Za-z0-9_-]+/g;

let ready = false;
let rawStdout = null;

function log(line) {
  appendLog(SERVER_LOG, line);
  try {
    (rawStdout || process.stdout.write.bind(process.stdout))(`[dsh-host] ${line}\n`);
  } catch {
    // stdout may be closed while the app is shutting down.
  }
}

function fatal(reason) {
  log(`FATAL ${reason}`);
  try {
    (rawStdout || process.stdout.write.bind(process.stdout))(`ARK_SERVER_FATAL ${JSON.stringify({ reason })}\n`);
  } catch {
    // The ArkTS side also times out and reads the server log.
  }
}

function redact(text) {
  return String(text).replace(TOKEN_PATTERN, 'token=<redacted>');
}

/**
 * Intercept `dsh web: http://127.0.0.1:<port>/?token=...` printed by the web runtime:
 * persist the URL with its one-time token in the sandbox marker, keep the token out of
 * stdout/logs, and announce `ARK_SERVER_READY` with non-secret fields.
 */
function installStdoutSniffer() {
  const originalWrite = process.stdout.write.bind(process.stdout);
  rawStdout = originalWrite;
  let pending = '';
  const emitReady = (urlString) => {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      return false;
    }
    const port = Number(url.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
    ready = true;
    const info = { port, host: HOST, url: url.href, version: VERSION, startedAt: STARTED_AT };
    try {
      writeReady(READY_FILE, info);
    } catch (error) {
      log(`failed to write ready marker ${READY_FILE}: ${error && error.message ? error.message : String(error)}`);
    }
    log(`web ready: http://${HOST}:${port}/ (launch token stored in ready marker, redacted from logs)`);
    originalWrite(`ARK_SERVER_READY ${JSON.stringify({ port, host: HOST, version: VERSION, startedAt: STARTED_AT })}\n`);
    return true;
  };

  const processLine = (line) => {
    const match = /dsh web:\s*(https?:\/\/\S+)/.exec(line);
    if (match && !ready && emitReady(match[1])) {
      // Do not echo the raw line: it contains the one-time launch token.
      return;
    }
    const safe = redact(line);
    appendLog(SERVER_LOG, `[stdout] ${safe}`);
    originalWrite(`${safe}\n`);
  };

  process.stdout.write = function patchedWrite(chunk, encoding, callback) {
    try {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      pending += text;
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index).replace(/\r$/, '');
        pending = pending.slice(index + 1);
        processLine(line);
      }
      if (pending.length > 8192) {
        processLine(pending);
        pending = '';
      }
    } catch (error) {
      originalWrite(chunk, encoding, callback);
      return true;
    }
    if (typeof callback === 'function') callback();
    return true;
  };
}

async function main() {
  if (!FILES_DIR) {
    fatal('HOME is not set; the ArkTS host must pass the app filesDir as HOME');
    return;
  }
  Object.assign(process.env, buildEnv(process.env, FILES_DIR));
  const workspace = path.join(FILES_DIR, 'workspace');
  for (const dir of [workspace, process.env.DSH_HOME, path.join(FILES_DIR, 'tmp'), path.dirname(READY_FILE), path.dirname(SERVER_LOG)]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      log(`mkdir failed (continuing): ${dir}: ${error && error.message ? error.message : String(error)}`);
    }
  }
  try {
    process.chdir(workspace);
  } catch (error) {
    log(`chdir failed (continuing): ${error && error.message ? error.message : String(error)}`);
  }

  const entry = path.join(RUN_ROOT, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const overlay = path.join(RUN_ROOT, 'harmony.patch.yml');
  if (!fs.existsSync(entry)) {
    fatal(`payload entry missing: ${entry}`);
    return;
  }
  if (!fs.existsSync(overlay)) {
    fatal(`HarmonyOS overlay missing: ${overlay}`);
    return;
  }

  // Must run before importing DSH: Node 24.2's native fetch globals lazily initialize
  // WebAssembly-backed undici when touched, which is unavailable under --jitless. Delete the
  // lazy globals BEFORE loading the compat module (matching the verified preload sequence).
  if (typeof WebAssembly === 'undefined') {
    for (const name of ['Headers', 'Request', 'Response', 'FormData', 'Blob', 'File']) {
      try {
        delete globalThis[name];
      } catch {
        // Non-configurable globals are replaced by the shim instead.
      }
    }
  }
  const { installIfNeeded } = require('./jitless');
  const jitless = installIfNeeded({ log });
  log(`compat active=${jitless.active} fetch=${jitless.fetch} httpLazy=${jitless.httpLazy}`);
  log(`cwd=${process.cwd()} dshHome=${process.env.DSH_HOME} entry=${entry} version=${VERSION}`);
  installStdoutSniffer();

  // `dsh web --patch <overlay> --no-open --host 127.0.0.1 --port 0`; the launcher consumes
  // `web --patch` and forwards the remaining flags to the web app.
  process.argv = ['node', 'dsh', 'web', '--patch', overlay, '--no-open', '--host', HOST, '--port', '0'];

  process.on('uncaughtException', (error) => {
    log(`uncaughtException: ${error && error.stack ? error.stack : String(error)}`);
  });
  process.on('unhandledRejection', (reason) => {
    log(`unhandledRejection: ${reason && reason.stack ? reason.stack : String(reason)}`);
  });
  process.on('exit', (code) => {
    if (!ready) {
      const reason = `dsh exited before ready (code=${code}); see ${SERVER_LOG}`;
      appendLog(SERVER_LOG, `FATAL ${reason}`);
      try {
        rawStdout(`ARK_SERVER_FATAL ${JSON.stringify({ reason })}\n`);
      } catch {
        // Nothing else can be done on process exit.
      }
    }
  });

  try {
    const cli = await import(pathToFileURL(entry).href);
    await cli.runCli();
  } catch (error) {
    fatal(`import/run failed: ${error && error.stack ? error.stack : String(error)}`);
    return;
  }
  if (!ready) {
    fatal(`dsh web finished before announcing a URL; inspect ${SERVER_LOG} and DSH_HOME/logs`);
  }
}

main().catch((error) => {
  fatal(`host entry failed: ${error && error.stack ? error.stack : String(error)}`);
});
