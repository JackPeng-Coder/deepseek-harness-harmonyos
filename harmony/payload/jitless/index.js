'use strict';
/*
 * HarmonyOS compat layer for Node.js v24.2.0 run with `--jitless`.
 *
 * HarmonyOS app processes cannot allocate writable+executable pages without a restricted
 * ACL, so the default runtime disables V8's JIT and with it WebAssembly. Node 24.2's built-in
 * undici initializes a WebAssembly llhttp parser when fetch (or the lazy fetch globals) is
 * touched, which fails with `WebAssembly is not defined`.
 *
 * This module installs two pure-JS replacements before DSH is imported:
 *   1. node:http / node:https lazy undici getters are sealed with inert placeholders;
 *   2. globalThis.fetch and the Headers/Request/Response/FormData/Blob/File globals are
 *      replaced with the http/https-backed implementations in fetch-shim.js.
 *
 * When WebAssembly is available (optional JIT builds) this module is a no-op.
 */

const { sealHttpLazyUndici } = require('./http-lazy-undici.js');
const { installFetchShim } = require('./fetch-shim.js');

const NOOP = () => {};
let state = null;

/**
 * Install the compat layer when WebAssembly is unavailable.
 * @param {{log?: (line: string) => void}} [options]
 * @returns {object} installation facts for diagnostics.
 */
function installIfNeeded(options) {
  const opts = options || {};
  const say = typeof opts.log === 'function' ? opts.log : NOOP;
  if (state !== null) return state;
  if (typeof WebAssembly !== 'undefined') {
    state = { active: false, webAssembly: 'defined', httpLazy: 'kept', sealed: [], fetch: 'kept', globals: {} };
    say('[jitless] WebAssembly available; compat layer not installed');
    return state;
  }

  let httpLazy = 'failed';
  let sealed = [];
  try {
    const report = sealHttpLazyUndici(say);
    sealed = Array.from(report);
    httpLazy = typeof report.status === 'string' ? report.status : 'installed';
  } catch (error) {
    say('[jitless] sealing node:http lazy getters failed: ' + String(error));
  }

  let fetchStatus = 'failed';
  let globals = {};
  try {
    const result = installFetchShim({ force: true });
    fetchStatus = result.status;
    globals = result.globals;
  } catch (error) {
    say('[jitless] installing fetch shim failed: ' + String(error));
  }

  state = { active: true, webAssembly: 'undefined', httpLazy, sealed, fetch: fetchStatus, globals };
  say('[jitless] compat layer installed: httpLazy=' + httpLazy + ' fetch=' + fetchStatus
    + ' globals=' + Object.entries(globals).map(([k, v]) => k + ':' + v).join(','));
  return state;
}

module.exports = { installIfNeeded };
