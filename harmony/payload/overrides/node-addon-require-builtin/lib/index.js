"use strict";
/*
 * HarmonyOS override for `node-addon-require-builtin`.
 *
 * The published package loads a native N-API addon to reach Node's internal ESM/CJS loader
 * modules. HarmonyOS cannot load that glibc-linked addon, so this drop-in uses Node's
 * `--expose-internals` flag (passed by NodeMode.ets) and the built-in `require` instead.
 * `dsh-app-boot` and the Cordis loader depend on this surface to install profile routing.
 */
function requireBuiltin(moduleId) {
  return require(moduleId);
}

function isAllowedInternalId() {
  return true;
}

function getBindingInfo() {
  return { backend: "expose-internals", native: false };
}

module.exports = { requireBuiltin, isAllowedInternalId, getBindingInfo };
module.exports.default = module.exports;
