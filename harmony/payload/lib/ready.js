'use strict';
/**
 * Small file helpers for the Node host entry: append-only server log and an atomic JSON
 * ready marker read by the ArkTS side (Ports.ets).
 */
const fs = require('node:fs');
const path = require('node:path');

/** Append one line to the host server log; never throws. */
function appendLog(file, line) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch {
    // Logging must never take down the runtime.
  }
}

/** Write the ready marker atomically (temp file + rename) and return its contents. */
function writeReady(file, info) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(info)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return info;
}

module.exports = { appendLog, writeReady };
