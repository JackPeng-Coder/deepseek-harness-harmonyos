#!/usr/bin/env node
/**
 * Verify the ohpm runtime pair against runtime.lock.json.
 *
 * Checks:
 *   - oh_modules/@fellow99/node-bridge exists with the pinned version
 *   - oh_modules/@fellow99/node-runtime exists with the pinned version
 *   - libs/arm64-v8a/libnode.so size and SHA-256 match the lock
 *   - libs/arm64-v8a/libc++_shared.so exists and is non-empty
 *   - entry/libs does not duplicate the runtime .so files (single source of truth)
 *
 * Run after `ohpm install` from the `harmony/` directory.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const lockPath = path.join(root, 'runtime.lock.json')
const ohModules = path.join(root, 'oh_modules')
const entryLibs = path.join(root, 'entry', 'libs', 'arm64-v8a')

function fail(messages) {
  for (const message of messages) console.error(`x ${message}`)
  console.error('\nRun `ohpm install` in harmony/ first and keep runtime.lock.json in sync.')
  process.exit(2)
}

if (!existsSync(lockPath)) fail([`missing ${lockPath}`])
const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
const problems = []
const runtimePkg = path.join(ohModules, '@fellow99', 'node-runtime')
const bridgePkg = path.join(ohModules, '@fellow99', 'node-bridge')

function readVersion(pkgDir) {
  const file = path.join(pkgDir, 'oh-package.json5')
  if (!existsSync(file)) return null
  const text = readFileSync(file, 'utf8')
  try {
    return JSON.parse(text).version ?? null
  } catch {
    const m = text.match(/"version"\s*:\s*"([^"]+)"/)
    return m ? m[1] : null
  }
}

if (!existsSync(runtimePkg)) {
  problems.push('missing runtime package: oh_modules/@fellow99/node-runtime')
} else {
  const version = readVersion(runtimePkg)
  if (version !== lock.runtime.version) {
    problems.push(`runtime version mismatch: expected ${lock.runtime.version}, got ${version ?? 'unknown'}`)
  }
}

const libnode = path.join(runtimePkg, ...lock.runtime.libnode.file.split('/'))
if (!existsSync(libnode)) {
  problems.push(`missing ${lock.runtime.libnode.file}`)
} else {
  const buf = readFileSync(libnode)
  const sha = createHash('sha256').update(buf).digest('hex')
  if (buf.length !== lock.runtime.libnode.size) {
    problems.push(`libnode.so size mismatch: expected ${lock.runtime.libnode.size} B, got ${buf.length} B`)
  }
  if (sha !== lock.runtime.libnode.sha256) {
    problems.push(`libnode.so SHA-256 mismatch: expected ${lock.runtime.libnode.sha256}, got ${sha}`)
  }
}

const libcxx = path.join(runtimePkg, 'libs', 'arm64-v8a', lock.runtime.libcxx)
if (!existsSync(libcxx) || statSync(libcxx).size === 0) {
  problems.push(`missing or empty libs/arm64-v8a/${lock.runtime.libcxx}`)
}

if (!existsSync(bridgePkg)) {
  problems.push('missing bridge package: oh_modules/@fellow99/node-bridge')
} else {
  const version = readVersion(bridgePkg)
  if (version !== lock.bridge.version) {
    problems.push(`bridge version mismatch: expected ${lock.bridge.version}, got ${version ?? 'unknown'}`)
  }
}

for (const name of ['libnode.so', lock.runtime.libcxx]) {
  if (existsSync(path.join(entryLibs, name))) {
    problems.push(`entry/libs/arm64-v8a/${name} must not exist; @fellow99/node-runtime is the only source`)
  }
}

if (problems.length > 0) fail(problems)
console.log(`ok: @fellow99/node-bridge@${lock.bridge.version} + @fellow99/node-runtime@${lock.runtime.version}`)
console.log(`  libnode.so ${lock.runtime.libnode.size} B / sha256=${lock.runtime.libnode.sha256.slice(0, 16)}... matches lock`)
