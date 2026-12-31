/**
 * In-process `glob` and `grep` tools for DeepSeek Harness on HarmonyOS.
 *
 * The upstream `dsh-tool-fs-search` plugin spawns the packaged ripgrep binary. HarmonyOS app
 * sandboxes cannot execute an external ELF binary, so this plugin registers the same two tool
 * names backed by Node's fs APIs. It is intentionally small and bounded: walks skip `.git`
 * internals, cap visited entries, and return at most 200 results.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'tool-harmonyos-tools'
export const inject = ['tools', 'workingDirectory']

const MAX_RESULTS = 200
const MAX_VISITED = 20000
const MAX_FILE_BYTES = 1024 * 1024
const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn'])

function toPosix(p) {
  return p.split(path.sep).join('/')
}

/** Convert a glob pattern (supporting **, *, ?, {a,b} and [abc]) to a RegExp. */
function globToRegExp(pattern) {
  let re = ''
  let i = 0
  const n = pattern.length
  while (i < n) {
    const c = pattern[i]
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { re += '(?:.*/)?'; i += 3; continue }
        re += '.*'; i += 2; continue
      }
      re += '[^/]*'; i++; continue
    }
    if (c === '?') { re += '[^/]'; i++; continue }
    if (c === '[') {
      const end = pattern.indexOf(']', i + 1)
      if (end > i) {
        let cls = pattern.slice(i + 1, end)
        if (cls.startsWith('!')) cls = '^' + cls.slice(1)
        re += '[' + cls.replace(/\\/g, '\\\\') + ']'
        i = end + 1
        continue
      }
    }
    if (c === '{') {
      const end = pattern.indexOf('}', i + 1)
      if (end > i) {
        re += '(?:' + pattern.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&')).join('|') + ')'
        i = end + 1
        continue
      }
    }
    re += c.replace(/[.+^$()|\\]/g, '\\$&')
    i++
  }
  return new RegExp('^' + re + '$')
}

async function resolveRoot(ctx, exec, requested) {
  const workdir = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  if (requested === undefined || requested === '') return { workdir, root: workdir }
  const root = path.resolve(workdir, requested)
  return { workdir, root }
}

async function walkFiles(root, signal, onFile) {
  let visited = 0
  const stack = [root]
  while (stack.length > 0) {
    if (signal?.aborted) throw new Error('search aborted')
    const dir = stack.pop()
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (++visited > MAX_VISITED) return
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(abs)
      } else if (entry.isFile()) {
        if (await onFile(abs) === false) return
      }
    }
  }
}

function relativeDisplay(root, abs) {
  const rel = path.relative(root, abs)
  if (rel === '') return '.'
  if (rel.startsWith('..')) return abs
  return toPosix(rel)
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'glob',
    description: 'Find files whose paths match a glob pattern, including hidden files. '
      + 'A pattern with no "/" matches the basename at any depth. Returns up to 200 paths; '
      + '`.git` and `node_modules` are skipped on HarmonyOS.',
    parameters: {
      pattern: { type: 'string', required: true, description: 'Glob pattern such as "**/*.ts" or "*.md".' },
      path: { type: 'string', description: 'Directory to search in; defaults to the session workspace.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          paths: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.paths.length === 0 ? 'No files found' : value.paths.join('\n'),
      }],
    },
    host: 'bound',
    async execute(args, exec) {
      const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : ''
      if (pattern === '') throw new Error('glob: pattern must be a non-empty string')
      const { root } = await resolveRoot(ctx, exec, args.path)
      const matcher = globToRegExp(toPosix(pattern).replace(/^\.\//, ''))
      const basenameOnly = !toPosix(pattern).includes('/')
      const found = []
      await walkFiles(root, exec.signal, async (abs) => {
        const rel = toPosix(path.relative(root, abs))
        const ok = basenameOnly ? matcher.test(path.posix.basename(rel)) : matcher.test(rel)
        if (ok) {
          let mtime = 0
          try { mtime = (await fsp.stat(abs)).mtimeMs } catch { /* race with deletion */ }
          found.push({ rel, mtime })
        }
        return found.length < 2000
      })
      found.sort((a, b) => b.mtime - a.mtime || a.rel.localeCompare(b.rel))
      return { paths: found.slice(0, MAX_RESULTS).map((item) => item.rel) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'grep',
    description: 'Search UTF-8 text file contents with a JavaScript regular expression. '
      + 'Returns matching lines with line numbers, grouped by file (up to 200 matches); '
      + '`.git` and `node_modules` are skipped on HarmonyOS.',
    parameters: {
      pattern: { type: 'string', required: true, description: 'Regular expression to search for.' },
      path: { type: 'string', description: 'File or directory to search; defaults to the session workspace.' },
      include: { type: 'string', description: 'Optional glob filter for file paths, e.g. "*.ts".' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          matches: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                lineNumber: { type: 'number', required: true },
                line: { type: 'string', required: true },
              },
            },
          },
          filesSearched: { type: 'number', required: true },
        },
      },
      render: (_args, value) => {
        if (value.matches.length === 0) return [{ type: 'text', text: `No matches found (${value.filesSearched} files searched)` }]
        const byFile = new Map()
        for (const m of value.matches) {
          const rows = byFile.get(m.path) ?? []
          rows.push(`Line ${m.lineNumber}: ${m.line}`)
          byFile.set(m.path, rows)
        }
        const body = [...byFile].map(([file, rows]) => `${file}\n${rows.join('\n')}`).join('\n\n')
        return [{ type: 'text', text: `Found ${value.matches.length} matches\n\n${body}` }]
      },
    },
    host: 'bound',
    async execute(args, exec) {
      const pattern = typeof args.pattern === 'string' ? args.pattern : ''
      if (pattern === '') throw new Error('grep: pattern must be a non-empty string')
      let regex
      try {
        regex = new RegExp(pattern)
      } catch (error) {
        throw new Error(`grep: invalid regular expression: ${error instanceof Error ? error.message : String(error)}`)
      }
      const include = typeof args.include === 'string' && args.include.trim() !== '' ? args.include.trim() : undefined
      const includeRe = include === undefined ? undefined : globToRegExp(toPosix(include).replace(/^\.\//, ''))
      const includeBaseOnly = include !== undefined && !toPosix(include).includes('/')
      const { root } = await resolveRoot(ctx, exec, args.path)
      const matches = []
      let filesSearched = 0
      let stop = false

      const searchFile = async (abs) => {
        if (stop) return false
        const rel = relativeDisplay(root, abs)
        if (includeRe !== undefined) {
          const ok = includeBaseOnly ? includeRe.test(path.posix.basename(rel)) : includeRe.test(rel)
          if (!ok) return true
        }
        let stat
        try { stat = await fsp.stat(abs) } catch { return true }
        if (stat.size > MAX_FILE_BYTES) return true
        let buf
        try { buf = await fsp.readFile(abs) } catch { return true }
        if (buf.includes(0)) return true
        filesSearched++
        const lines = buf.toString('utf8').split(/\r?\n/)
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]
          if (line.length > 2000) continue
          if (regex.test(line)) {
            matches.push({ path: rel, lineNumber: i + 1, line: line.length > 400 ? line.slice(0, 400) + '…' : line })
            if (matches.length >= MAX_RESULTS) { stop = true; return false }
          }
        }
        return true
      }

      let stat
      try { stat = await fsp.stat(root) } catch { throw new Error(`grep: path does not exist: ${args.path ?? root}`) }
      if (stat.isFile()) await searchFile(root)
      else await walkFiles(root, exec.signal, searchFile)
      return { matches, filesSearched }
    },
  }))
}
