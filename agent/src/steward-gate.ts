// Steward sign-off gate (#218). The steward agent records the tree it approved;
// a commit, push or PR whose tree differs is reported (advise) or refused (block).
// The marker is a git TREE id, so it covers the content, not a commit sha that
// does not exist yet when the steward runs (it runs before the commit).
// Scope: the Osborn agent's own sessions. This repo's dev tooling has its own
// pre-PR gate (.claude/hooks/pre-pr-gate.py); the two do not share a marker.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type StewardMode = 'advise' | 'block' | 'off'
export type GitAction = 'commit' | 'push' | 'pr'
/** `gh issue create` / `gh repo create`: not steward-checked; issue-gate.ts rules on them, and on push and pr (#651, #689). */
export type GhAction = 'issue' | 'repo'

export const MARKER_FILE = 'osborn-steward'

// Tree of the working tree (tracked + untracked, .gitignore respected), built in a
// throwaway index so the real index is left alone. Works in a repo with no commits.
export const TREE_COMMAND =
  `I=$(mktemp -u) && { GIT_INDEX_FILE=$I git read-tree HEAD 2>/dev/null || GIT_INDEX_FILE=$I git read-tree --empty; } && ` +
  `GIT_INDEX_FILE=$I git add -A && GIT_INDEX_FILE=$I git write-tree; S=$?; rm -f "$I"; exit $S`

// Run in the repo root after a CLEAN or REFACTORED verdict.
export const SIGNOFF_COMMAND = `T=$(sh -c '${TREE_COMMAND}') && echo "$T" > "$(git rev-parse --git-dir)/${MARKER_FILE}"`

export function stewardMode(env: Record<string, string | undefined> = process.env): StewardMode {
  const m = (env.OSBORN_STEWARD_MODE || 'block').toLowerCase()
  return m === 'advise' || m === 'off' ? m : 'block'
}

// Split a shell command into simple commands (outside quotes) and read each one's
// words, tracking `cd` (subshells restore it). Only a word in command position
// counts: not `grep "git push"` or `echo "... git commit"`.
// `dir: null` = the shell's directory there could not be worked out, so the
// action is skipped rather than checked against a guess.
// Not modelled (a guardrail, not a sandbox): variables holding a command name,
// other interpreters' scripts beyond the text they name, `source` chains deeper
// than MAX_DEPTH, and a script written and run in the same command.
type Hit = { action: GitAction | GhAction; dir: string | null; args?: string[] }
// Words that can precede a command: keywords and wrappers. An unknown word in
// command position that is followed by a git or gh word is treated as a wrapper
// too (see `presumptiveWrapper`), so a wrapper nobody catalogued is still seen.
const PREFIX = new Set(['sudo', 'command', 'exec', 'env', 'nohup', 'time', 'builtin', 'nice', 'xargs', 'timeout', 'setsid', 'stdbuf', 'doas', 'ionice',
  'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}'])
// Options that take a value, per wrapper: single letters (a cluster is read letter
// by letter; a value left in the cluster is attached) and long names (any
// unambiguous prefix counts, as in GNU getopt_long).
const OPTS: Record<string, { short: string; long: string[] }> = {
  sudo: { short: 'ugphUCDrtTRc', long: ['user', 'group', 'host', 'prompt', 'other-user', 'close-from', 'chdir', 'chroot', 'role', 'type', 'command-timeout', 'login-class'] },
  timeout: { short: 'sk', long: ['signal', 'kill-after'] },
  nice: { short: 'n', long: ['adjustment'] },
  xargs: { short: 'adEILnPs', long: ['arg-file', 'delimiter', 'eof', 'max-lines', 'max-procs', 'max-args', 'max-chars', 'process-slot-var'] },
  time: { short: 'fo', long: ['format', 'output'] },
  env: { short: 'uCSa', long: ['unset', 'chdir', 'split-string', 'argv0'] },
  exec: { short: 'a', long: [] },
  stdbuf: { short: 'ioe', long: ['input', 'output', 'error'] },
  doas: { short: 'uCa', long: [] },
  ionice: { short: 'cnpPu', long: ['class', 'classdata', 'pid', 'pgid', 'uid'] },
}
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'ash', 'csh', 'tcsh', 'mksh', 'busybox'])
// Shell options that take the next word (so it is not mistaken for the script).
const SHELL_ARG_OPTS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])
// Interpreters (version suffixes allowed: ruby3.2, php8.2, pypy3) and shells outside SHELLS (nu, pwsh) whose quoted -c/-e payload is text-scanned.
const INTERPRETERS = /^(python[\d.]*|pypy[\d.]*|node(js)?[\d.]*|deno|bun|perl[\d.]*|ruby[\d.]*|php[\d.]*|lua(jit)?[\d.]*|nu|pwsh|powershell)$/
// Words in command position that only print or look at their arguments.
const NOT_WRAPPERS = new Set(['echo', 'printf', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'man', 'which', 'type', 'whereis', 'less', 'more', 'head', 'tail',
  'sed', 'awk', 'wc', 'diff', 'vi', 'vim', 'nano', 'code', 'open', 'touch', 'rm', 'mv', 'cp', 'mkdir', 'ls', 'tee', 'test', '[', '[[', 'read', 'export',
  'alias', 'unset', 'set', 'true', 'false', 'find', 'sort', 'uniq', 'tr', 'cut', 'jq', 'basename', 'dirname', 'readlink', 'realpath', 'stat', 'file'])
const MAX_DEPTH = 6
const MAX_FILE = 256 * 1024
let depth = 0

const base = (w: string) => w.split('/').pop() || w

/** Words consumed by one option of `wrapper` (1, or 2 when its value is the next word); `split` is env -S's string, `chdir` env/sudo's directory. */
function optionLen(wrapper: string, w: string[]): { n: number; split?: string; chdir?: string } {
  const t = w[0], spec = OPTS[wrapper]
  if (!spec || t === '-') return { n: 1 }
  if (t.startsWith('--')) {
    if (t === '--') return { n: 1 }
    const eq = t.indexOf('='), name = t.slice(2, eq < 0 ? undefined : eq)
    const long = spec.long.find((l) => name.length > 0 && l.startsWith(name))
    if (!long) return { n: 1 }
    const value = eq >= 0 ? t.slice(eq + 1) : w[1], n = eq >= 0 ? 1 : 2
    return { n, split: long === 'split-string' ? value : undefined, chdir: long === 'chdir' ? value : undefined }
  }
  for (let i = 1; i < t.length; i++) {
    if (!spec.short.includes(t[i])) continue
    const attached = t.slice(i + 1), value = attached || w[1], n = attached ? 1 : 2
    return { n, split: wrapper === 'env' && t[i] === 'S' ? value : undefined, chdir: t[i] === 'C' && wrapper === 'env' ? value : undefined }
  }
  return { n: 1 }
}

/** git actions named in plain text (an interpreter's -c/-e string or a script it runs). */
function textHits(s: string, dir: string | null): Hit[] {
  const t = s.replace(/['"`,\[\]()]/g, ' ')
  const out: Hit[] = []
  if (/\bgit\b(?:\s+\S+){0,40}?\s+(push|send-pack)\b/.test(t)) out.push({ action: 'push', dir })
  if (/\bgit\b(?:\s+\S+){0,40}?\s+(commit|commit-tree)\b/.test(t)) out.push({ action: 'commit', dir })
  if (/\bgh\b(?:\s+\S+){0,40}?\s+pr\s+(create|new)\b/.test(t)) out.push({ action: 'pr', dir })
  return out
}

/** `gh api` is gh's escape hatch: a POST to .../pulls opens a PR, a POST/PATCH/PUT to .../git/refs creates or moves a ref. */
function ghApiHits(args: string[], dir: string | null): Hit[] {
  const withValue = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '-q', '--jq', '-t', '--template', '--input', '--hostname', '--cache', '-p', '--preview'])
  let method = '', fields = false, endpoint = ''
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { endpoint = endpoint || args[i + 1] || ''; break }
    if (a === '-X' || a === '--method') { method = (args[++i] ?? '').toUpperCase(); continue }
    const m = a.match(/^(?:--method=|-X)(.+)$/)
    if (m) { method = m[1].toUpperCase(); continue }
    if (/^(-[fF]|--field|--raw-field|--input)/.test(a)) fields = true
    if (withValue.has(a)) { i++; continue }
    if (!a.startsWith('-') && !endpoint) endpoint = a
  }
  if (!method) method = fields ? 'POST' : 'GET'
  const path = endpoint.replace(/^https?:\/\/[^/]+\//, '').replace(/^\/+/, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
  const out: Hit[] = []
  if (method === 'POST' && /(^|\/)pulls$/.test(path)) out.push({ action: 'pr', dir })
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && /(^|\/)git\/refs(\/|$)/.test(path)) out.push({ action: 'push', dir })
  // GraphQL: the mutation text sits in a field value, so scan every argument.
  if (path === 'graphql') {
    const q = args.join(' ')
    if (/\bcreatePullRequest\b/.test(q)) out.push({ action: 'pr', dir })
    if (/\b(createRef|updateRef|deleteRef|createCommitOnBranch)\b/.test(q)) out.push({ action: 'push', dir })
  }
  return out
}

/** An alias saved in the repo's (or the user's) git config by an earlier command (#1090). */
function configAlias(dir: string | null, name: string, cache?: Map<string, string | undefined>): string | undefined {
  if (!name || name.startsWith('-')) return undefined
  const key = `${dir}\0${name}`
  if (cache?.has(key)) return cache.get(key)
  let out: string | undefined
  try {
    // An unresolvable directory is looked up from the process's own directory (user config included), never skipped.
    const v = execFileSync('git', ['config', '--get', `alias.${name}`], { cwd: dir ?? undefined, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/, '')
    out = v || undefined
  } catch { out = undefined }
  cache?.set(key, out)
  return out
}

function readText(path: string): string | null {
  try {
    if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size > MAX_FILE) return null
    const s = readFileSync(path, 'utf8')
    return s.includes('\0') ? null : s
  } catch { return null }
}

/** Recipe lines of the make targets a `make` command runs (the first target when none is named), read
 *  from the makefile(s) `-f` names in the directory `-C` names; the recipes run in that directory. */
function makeRecipe(dir: string, args: string[]): { text: string; dir: string } {
  const files: string[] = [], wanted: string[] = []
  const LONG: Record<string, string> = { file: 'f', makefile: 'f', directory: 'C' }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const m = a.match(/^--(file|makefile|directory|include-dir|old-file|assume-old|what-if|eval)(?:=(.*))?$/s)
      ?? a.match(/^-([fCIoWE])(.*)$/s)
    if (!m) { if (!a.startsWith('-') && !a.includes('=')) wanted.push(a); continue }
    const kind = m[1].length === 1 ? m[1] : LONG[m[1]]
    const value = m[2] ? m[2] : args[++i] ?? ''
    if (kind === 'f') files.push(value)
    else if (kind === 'C') dir = isAbsolute(value) ? value : resolve(dir, value)
  }
  const text = files.length
    ? files.map((f) => readText(resolve(dir, f)) ?? '').join('\n')
    : ['GNUmakefile', 'makefile', 'Makefile'].map((f) => readText(join(dir, f))).find((s) => s !== null)
  if (!text) return { text: '', dir }
  const out: string[] = []
  let current: string[] = [], first = true
  for (const line of text.split('\n')) {
    const m = line.match(/^([^\s#:=][^:=]*?)\s*:(?!=)(.*)$/)
    if (m) {
      current = m[1].split(/\s+/)
      if (first && !wanted.length) wanted.push(current[0])
      first = false
      const semi = m[2].indexOf(';')  // `target: deps ; recipe` keeps the recipe on the target line
      if (semi >= 0 && current.some((c) => wanted.includes(c))) out.push(m[2].slice(semi + 1).replace(/^\s*[@+-]*/, ''))
      continue
    }
    if (line.startsWith('\t')) { if (current.some((c) => wanted.includes(c))) out.push(line.replace(/^\t[@+-]*/, '')) }
    else if (/\$[({]shell\b|!=/.test(line)) out.push(line)  // runs at parse time, whatever the target
  }
  return { text: out.join('\n'), dir }
}

export function gitActions(cmd: string, cwd: string): Hit[] {
  return scan(cmd, cwd).hits
}

/** gitActions' worker: also returns the directory the shell is left in, so a
 *  `cd` inside `eval`'s argument carries over to the commands after it. */
function scan(cmd: string, cwd: string | null): { hits: Hit[]; dir: string | null } {
  const hits: Hit[] = []
  if (depth >= MAX_DEPTH) return { hits, dir: cwd }
  depth++
  try { return scanInner(cmd, cwd, hits) } finally { depth-- }
}

function scanInner(cmd: string, cwd: string | null, hits: Hit[]): { hits: Hit[]; dir: string | null } {
  const home = process.env.HOME || '~'
  const aliasCache = new Map<string, string | undefined>()
  const resolveDir = (base: string | null, raw?: string) => {
    if (raw === undefined) return home  // bare `cd`
    if (raw === '') return base          // `cd ""` leaves the shell where it is
    // `-` is $OLDPWD, and a variable or command substitution is expanded by the
    // shell, not here — resolving one literally would invent `<cwd>/$HOME/x`.
    if (raw === '-' || /[$`]/.test(raw)) return null
    const p = raw.replace(/^~(?=\/|$)/, home)
    if (isAbsolute(p)) return p
    return base === null ? null : resolve(base, p)
  }
  let dir = cwd
  let segDir = cwd  // dir at the start of the current simple command, for subshell revert
  const stack: (string | null)[] = []
  let words: string[] = [], word = '', inWord = false, quote: string | null = null, inBacktick = false
  let lastWords: string[] = [], pipedSrc: string[] | null = null
  const endWord = () => { if (inWord) words.push(word); word = ''; inWord = false }
  const endCommand = () => {
    endWord()
    const piped = pipedSrc; pipedSrc = null
    lastWords = words
    processWords(words, piped)
    words = []
  }
  /** One simple command's words. `piped` = the words of the command whose output feeds it. */
  const processWords = (all: string[], piped: string[] | null) => {
    let w = all
    let wrapper = '', cmdDir = dir, needDuration = false
    while (w.length) {
      const redir = w[0].match(/^(\d*>>?&?|\d*<&?|&>>?|\d*>\|)(.*)$/s)
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1)
      else if (redir) w = w.slice(redir[2] === '' ? 2 : 1)  // a leading redirection is not the command
      else if (PREFIX.has(w[0])) { wrapper = w[0]; needDuration = wrapper === 'timeout'; w = w.slice(1) }
      else if (wrapper && w[0].startsWith('-')) {
        const o = optionLen(wrapper, w)
        if (o.split !== undefined) {  // env -S runs its string as a command
          // The string is the command; the words after it are its arguments, unless it names only a wrapper or a shell.
          const first = base(o.split.trim().split(/\s+/)[0] ?? '')
          const takesRest = PREFIX.has(first) || SHELLS.has(first) || ['git', 'gh', 'eval'].includes(first)
          hits.push(...scan([o.split, ...(takesRest ? w.slice(o.n) : [])].join(' '), cmdDir).hits)  // env execs: a cd inside cannot outlive it
          return
        }
        if (o.chdir !== undefined) cmdDir = resolveDir(cmdDir, o.chdir)
        w = w.slice(o.n)
      }
      else if (needDuration && /^\d+(\.\d+)?[smhd]?$/.test(w[0])) { needDuration = false; w = w.slice(1) }  // timeout's duration
      else break
    }
    if (!w.length || needDuration) return  // (timeout with no duration is a usage error: it runs nothing)
    // eval runs its arguments as a command in THIS shell, so a `cd` among them
    // persists — whether it arrived bare (`eval cd sub`) or quoted (`eval 'cd sub'`).
    if (w[0] === 'eval') {
      const sub = scan(w.slice(1).join(' '), cmdDir)
      hits.push(...sub.hits)
      if (cmdDir === dir) dir = sub.dir ?? dir  // an unknowable cd inside eval must not blank what follows
      return
    }
    const name = base(w[0])
    // `cd` takes options before the operand, so the operand is not always w[1]:
    // `cd -- sub` used to be read as a directory literally named "--".
    // (`pushd` is deliberately NOT tracked: without modelling `popd` too, a
    // `pushd sub; popd` pair would leave the tracked dir in sub, which is more
    // wrong than not following it at all.)
    if (name === 'cd') {
      // Skip options (-L -P -e -@, zsh's -q -s, ...) to reach the operand; `--`
      // ends them. `-` alone is not an option, it is $OLDPWD.
      let j = 1, longOpt = false
      while (j < w.length && w[j].startsWith('-') && w[j] !== '-') { if (w[j] === '--') { j++; break } if (w[j++].startsWith('--')) longOpt = true }
      // An unknown long option (`cd --help`) makes cd fail: the shell stays where it was.
      if (longOpt && w[j] === undefined) return
      dir = resolveDir(dir, w[j])
      return
    }
    // A shell's -c can carry other flags with it (`sh -ec`, `bash -lc`,
    // `bash -o pipefail -c`, `bash --rcfile f -c`); its command runs in a
    // subshell, so no cd escapes. Without -c it runs a script file or stdin.
    if (SHELLS.has(name)) {
      let i = 1
      if (name === 'busybox') { if (!SHELLS.has(w[1] ?? '')) return; i = 2 }
      let stdinText: string | null = null  // `bash < f.sh`, `bash <<< 'git push'`
      for (; i < w.length; i++) {
        const rd = w[i].match(/^\d*<(<<)?(?![&(<])(.*)$/s)
        if (rd) {
          const operand = rd[2] !== '' ? rd[2] : w[++i]
          if (operand !== undefined) stdinText = rd[1] ? operand : cmdDir === null ? null : readText(resolve(cmdDir, operand))
          continue
        }
        if (SHELL_ARG_OPTS.has(w[i])) { i++; continue }
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(w[i])) {
          const arg = w[i + 1] === '--' ? w[i + 2] : w[i + 1]
          if (arg) hits.push(...scan(arg, cmdDir).hits)
          return
        }
        if (w[i] === '-s' || w[i] === '--') continue
        if (!w[i].startsWith('-')) {
          const text = cmdDir === null ? null : readText(resolve(cmdDir, w[i]))
          if (text !== null) hits.push(...scan(text, cmdDir).hits)
          return
        }
      }
      if (stdinText !== null) hits.push(...scan(stdinText, cmdDir).hits)
      else if (piped) hits.push(...scan(piped.slice(1).join(' '), cmdDir).hits)  // `echo 'git push' | bash`
      return
    }
    if (name === 'gh') {
      if (w.slice(1).find((x) => !x.startsWith('-')) === 'api') { hits.push(...ghApiHits(w.slice(w.indexOf('api') + 1), cmdDir)); return }
      const rest = w.slice(1).filter((x, j, a) => !x.startsWith('-') && !['--repo', '-R', '--hostname'].includes(a[j - 1]))
      const create = rest[1] === 'create' || rest[1] === 'new'  // gh's own alias
      if (rest[0] === 'pr' && create) hits.push({ action: 'pr', dir: cmdDir, args: w.slice(1) })
      if ((rest[0] === 'issue' || rest[0] === 'repo') && create) hits.push({ action: rest[0] as GhAction, dir: cmdDir, args: w.slice(1) })
      return
    }
    if (name !== 'git') {
      // A script the command runs: the gate reads the file, one level of scripts at a time.
      if (name === 'source' || w[0] === '.') {
        const f = w.slice(1).find((x) => !x.startsWith('-'))
        const text = f && cmdDir !== null ? readText(resolve(cmdDir, f)) : null
        if (text !== null) hits.push(...scan(text, cmdDir).hits)
        return
      }
      if (name === 'make' || name === 'gmake') {
        if (cmdDir !== null) { const r = makeRecipe(cmdDir, w.slice(1)); hits.push(...scan(r.text, r.dir).hits) }
        return
      }
      if (INTERPRETERS.test(name)) {
        for (const a of w.slice(1)) hits.push(...textHits(a, cmdDir))  // the -c / -e string (a script file is not read)
        return
      }
      if (w[0].includes('/') && cmdDir !== null) {
        const text = readText(resolve(cmdDir, w[0]))
        if (text !== null && !text.startsWith('\x7fELF')) { hits.push(...scan(text, cmdDir).hits); return }
      }
      // Presumptive wrapper: `frobnicator --flag git push` runs git for all we know.
      if (NOT_WRAPPERS.has(name)) {
        // These can run another command: scan what they would run, but not a plain pattern or filename.
        const args = w.slice(1)
        if (name === 'find') {
          const e = args.findIndex((x) => /^-(exec|execdir|ok|okdir)$/.test(x))
          if (e >= 0) processWords(args.slice(e + 1), piped)
        } else if (name === 'awk') {
          if (args.some((a) => /system\s*\(|\|/.test(a))) for (const a of args) hits.push(...textHits(a, cmdDir))
        } else if (name === 'sed') {
          if (args.some((a) => /s(.).*\1.*\1[a-zA-Z0-9]*e|(^|[;{}\n])\s*e\b/.test(a))) for (const a of args) hits.push(...textHits(a, cmdDir))
        } else if (name === 'vi' || name === 'vim') {
          args.forEach((a, k) => { if (/^-[cS]$|^--cmd$/.test(a) && args[k + 1]) hits.push(...textHits(args[k + 1], cmdDir)); else if (/^\+/.test(a)) hits.push(...textHits(a, cmdDir)) })
        }
        return
      }
      const j = w.findIndex((x, k) => k > 0 && (['git', 'gh', 'eval'].includes(base(x)) || SHELLS.has(base(x)) || x === 'cd'))
      if (j > 0 && w[j] !== 'cd') processWords(w.slice(j), piped)
      return
    }
    let gdir = cmdDir, i = 1
    const aliases: Record<string, string> = {}
    const setAlias = (kv: string) => { const m = kv.match(/^alias\.([^=]+)=(.*)$/s); if (m) aliases[m[1]] = m[2] }
    const gitDir = (v: string) => { const d = resolveDir(gdir, v); return d !== null && base(d) === '.git' ? dirname(d) : d }
    while (i < w.length && w[i].startsWith('-')) {
      const o = w[i]
      if (o === '-C') { gdir = resolveDir(gdir, w[i + 1]); i += 2 }
      else if (o.startsWith('-C')) { gdir = resolveDir(gdir, o.slice(2)); i += 1 }
      else if (o === '-c') { setAlias(w[i + 1] ?? ''); i += 2 }
      else if (o === '--git-dir' || o === '--work-tree') { const d = o === '--git-dir' ? gitDir(w[i + 1] ?? '') : resolveDir(gdir, w[i + 1]); gdir = d; i += 2 }
      else if (o.startsWith('--git-dir=')) { gdir = gitDir(o.slice(10)); i += 1 }
      else if (o.startsWith('--work-tree=')) { gdir = resolveDir(gdir, o.slice(12)); i += 1 }
      else if (o === '--namespace' || o === '--exec-path' || o === '--super-prefix' || o === '--config-env') i += 2
      else i += 1
    }
    let sub = w[i]
    let rest = w.slice(i + 1)
    // Git's own command names cannot be aliased; any other name may be an alias an earlier command saved.
    const BUILTIN = ['commit', 'commit-tree', 'push', 'send-pack', 'update-ref']
    const aliasOf = (name: string) => aliases[name] ?? (BUILTIN.includes(name) ? undefined : configAlias(gdir, name, aliasCache))
    for (let n = 0, val: string | undefined; n < 3 && sub !== undefined && (val = aliasOf(sub)) !== undefined; n++) {
      if (val.startsWith('!')) { hits.push(...scan([val.slice(1), ...rest].join(' '), gdir).hits); return }
      // git reads the value as shell-style words: drop quotes and backslashes.
      const parts = val.split(/\s+/).map((x) => x.replace(/["'\\]/g, '')).filter(Boolean)
      sub = parts[0]; rest = [...parts.slice(1), ...rest]
    }
    if (sub === 'commit' || sub === 'commit-tree') hits.push({ action: 'commit', dir: gdir })
    // send-pack and update-ref move a branch without saying push
    else if (sub === 'push' || sub === 'send-pack' || sub === 'update-ref') hits.push({ action: 'push', dir: gdir })
  }
  for (let k = 0; k < cmd.length; k++) {
    const c = cmd[k]
    // Heredoc: its body is data, not commands, unless a shell reads it (`sh <<EOF`,
    // `cat <<EOF | bash`): then it is a script. Skip to the line holding only the delimiter.
    if (!quote && c === '<' && cmd[k + 1] === '<' && cmd[k + 2] !== '<') {
      const m = cmd.slice(k).match(/^<<-?\s*(['"]?)([A-Za-z0-9_]+)\1/)
      if (m) {
        const nl = cmd.indexOf('\n', k)
        const head = nl < 0 ? cmd.slice(k + m[0].length) : cmd.slice(k + m[0].length, nl)
        const close = nl < 0 ? -1 : cmd.slice(nl + 1).search(new RegExp(`^\\s*${m[2]}\\s*$`, 'm'))
        const receiver = [...words, ...(inWord ? [word] : [])]
        if (nl >= 0 && (receiver.some((x) => SHELLS.has(base(x))) || /\|\s*(\S*\/)?(sh|bash|zsh|dash|ksh|fish|ash)\b/.test(head))) {
          hits.push(...scan(close < 0 ? cmd.slice(nl + 1) : cmd.slice(nl + 1, nl + 1 + close), dir).hits)
        }
        cmd = cmd.slice(0, k) + head + '\n' + (close < 0 ? '' : cmd.slice(nl + 1 + close).replace(/^[^\n]*\n?/, ''))
        k -= 1; continue
      }
    }
    if (c === '\\' && cmd[k + 1] === '\n' && quote !== "'") { k++; continue }  // line continuation
    if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') word += cmd[++k] ?? ''; else word += c; continue }
    if (c === '"' || c === "'") { quote = c; inWord = true; continue }
    if (c === '\\') { word += cmd[++k] ?? ''; inWord = true; continue }
    // `$'...'` (ANSI-C) and `$"..."` quote like their plain forms; the `$` is not part of the word.
    if (c === '$' && (cmd[k + 1] === "'" || cmd[k + 1] === '"')) continue
    // An unquoted $IFS splits words like a space.
    if (c === '$') {
      const ifs = cmd.startsWith('${IFS}', k) ? 6 : /^\$IFS(?![A-Za-z0-9_])/.test(cmd.slice(k, k + 5)) ? 4 : 0
      if (ifs) { endWord(); k += ifs - 1; continue }
    }
    if (c === ';' || c === '\n') { endCommand(); segDir = dir; continue }
    // `&&` / `||` continue in this shell; a bare `|` (pipeline element) or `&`
    // (background job) runs its command in a SUBSHELL, so its `cd` dies with it.
    if (c === '&' || c === '|') {
      // Not a separator at all inside a redirection: `>&2`, `2>&1`, `&>log`.
      if (c === '&' && (word.endsWith('>') || cmd[k + 1] === '>')) { word += c; inWord = true; continue }
      const chained = cmd[k + 1] === c
      endCommand()
      if (chained) k++
      else { dir = segDir; if (c === '|') pipedSrc = lastWords }
      segDir = dir
      continue
    }
    // A substitution splits the token stream here, so the word it belongs to is
    // only half-read. Feed it a `$` so resolveDir reads it as unresolvable —
    // otherwise `cd `pwd`` ends a BARE `cd` and resolves it to $HOME, and
    // `cd `echo child`` would check the parent repo's marker for a child commit.
    if (c === '(' || (c === '`' && !inBacktick)) {
      word += '$'; inWord = true
      endCommand(); stack.push(dir); if (c === '`') inBacktick = true; continue
    }
    if (c === ')' || c === '`') { endCommand(); dir = stack.pop() ?? dir; segDir = dir; if (c === '`') inBacktick = false; continue }
    if (c === ' ' || c === '\t') { endWord(); continue }
    word += c; inWord = true
  }
  endCommand()
  return { hits, dir }
}


const git = async (dir: string, args: string[]) => (await run('git', args, { cwd: dir })).stdout.trim()
const workingTree = async (dir: string) => (await run('sh', ['-c', TREE_COMMAND], { cwd: dir })).stdout.trim()

/** Is the content this action ships the content the steward signed off? */
async function signedFor(dir: string, action: GitAction, marker: string): Promise<boolean> {
  // A commit ships the working tree (`git add -A && git commit` is checked before the add runs).
  if (action === 'commit') return (await workingTree(dir)) === marker
  // Push / PR ship HEAD: signed if HEAD is exactly the signed tree, or nothing tracked
  // changed since and the working tree still matches (untracked leftovers allowed).
  if ((await git(dir, ['rev-parse', 'HEAD^{tree}'])) === marker) return true
  const trackedClean = await run('git', ['diff', '--quiet', 'HEAD'], { cwd: dir }).then(() => true, () => false)
  return trackedClean && (await workingTree(dir)) === marker
}

export type GateResult = { decision: 'allow' | 'advise' | 'deny'; message?: string }

/** Check a Bash command against the steward sign-off: every git action in it, most restrictive wins. */
export async function stewardGate(cmd: string, cwd: string, mode: StewardMode = stewardMode()): Promise<GateResult> {
  if (mode === 'off') return { decision: 'allow' }
  let unsigned: GitAction | null = null, failed: string | null = null
  for (const hit of gitActions(cmd, cwd)) {
    if (hit.action === 'issue' || hit.action === 'repo') continue
    // An unknown directory (`cd $VAR`, `cd -`) or one the command has not created
    // yet is skipped, as before: there is no repo to read, and nothing the agent
    // could do about a complaint. `git worktree add w && cd w && git commit` is
    // the ordinary case, not an evasion.
    if (hit.dir === null || !existsSync(hit.dir)) continue
    let gitDir: string
    try { gitDir = await git(hit.dir, ['rev-parse', '--absolute-git-dir']) } catch { continue }  // not a repo
    try {
      const markerPath = join(gitDir, MARKER_FILE)
      const marker = existsSync(markerPath) ? (await readFile(markerPath, 'utf8')).trim() : ''
      if (!marker || !await signedFor(hit.dir, hit.action, marker)) { unsigned = unsigned ?? hit.action }
    } catch (e) {
      failed = (e as Error).message.split('\n')[0].slice(0, 160)
      console.log(`[steward-gate] could not check ${hit.action} in ${hit.dir}: ${failed}`)
    }
  }
  if (!unsigned && !failed) return { decision: 'allow' }
  const message = unsigned
    ? `The steward has not signed off on the code in ${unsigned === 'pr' ? 'opening this PR' : `this ${unsigned}`}: run the \`steward\` agent on the change first ` +
      `(it records its sign-off for this exact content; any later edit needs a new sign-off).`
    : `The steward sign-off could not be checked (${failed}).`
  return mode === 'block' ? { decision: 'deny', message } : { decision: 'advise', message }
}
