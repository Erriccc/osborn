// The `gh pr create` trigger in .claude/hooks/pre-pr-gate.py recognises command position like the TS gate,
// and checks the PR's own head, repo and compound shape.
// Run: npx tsx agent/tests/pre-pr-gate-trigger.test.ts
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const HOOK = join(ROOT, '.claude', 'hooks', 'pre-pr-gate.py')

const mkRepo = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), name))
  const git = (...a: string[]) => String(execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir })).trim()
  git('init', '-q')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
  return { dir, git, gd: git('rev-parse', '--absolute-git-dir') }
}
const main = mkRepo('pre-pr-trigger-')
const other = mkRepo('pre-pr-trigger-other-')
const sha = (r: ReturnType<typeof mkRepo>, ref: string) => r.git('rev-parse', ref)
const sign = (r: ReturnType<typeof mkRepo>, s: string) => {
  for (const m of ['pre-pr-reviewed', 'steward-reviewed']) writeFileSync(join(r.gd, m), s + '\n')
}
const unsign = (r: ReturnType<typeof mkRepo>) => {
  for (const m of ['pre-pr-reviewed', 'steward-reviewed']) try { unlinkSync(join(r.gd, m)) } catch { /* absent */ }
}

/** The deny reason for a Bash command run from `repo`, or '' when the hook allows it. */
function bash(command: string, repo = main): string {
  const r = spawnSync('python3', [HOOK], {
    cwd: repo.dir, env: { ...process.env, GITHUB_ACTIONS: '', CLAUDE_PROJECT_DIR: repo.dir },
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
  })
  const out = String(r.stdout).trim()
  if (!out) return ''
  const o = JSON.parse(out).hookSpecificOutput
  return o.permissionDecision === 'deny' ? String(o.permissionDecisionReason) : ''
}

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

try {
  main.git('branch', 'otherbranch')
  main.git('checkout', '-q', 'otherbranch')
  writeFileSync(join(main.dir, 'b.txt'), 'b\n')
  main.git('add', '-A')
  main.git('commit', '-qm', 'second')
  main.git('checkout', '-q', '-')
  const headSha = sha(main, 'HEAD')
  const otherSha = sha(main, 'otherbranch')
  assert.notEqual(headSha, otherSha)

  t('an unreviewed HEAD: every command-position form of gh pr create is denied', () => {
    for (const c of [' gh pr create --fill', '\tgh pr create', 'FOO=1 gh pr create', 'sudo gh pr create', 'env gh pr create',
      'eval gh pr create', "bash -c 'gh pr create'", 'if true; then gh pr create; fi', 'timeout 30 gh pr create',
      '/usr/bin/gh pr create', '{ gh pr create; }', 'setsid gh pr create'])
      assert.notEqual(bash(c), '', `should deny: ${JSON.stringify(c)}`)
  })
  t('text that only mentions gh pr create is allowed', () => {
    for (const c of ['echo "gh pr create"', 'grep -r "gh pr create" .']) assert.equal(bash(c), '', c)
  })
  t('--head names the ref whose markers are checked', () => {
    const cmd = 'gh pr create --head otherbranch --fill'
    sign(main, headSha)
    assert.notEqual(bash(cmd), '', 'markers for HEAD do not cover otherbranch')
    unsign(main)
    sign(main, otherSha)
    assert.equal(bash(cmd), '', 'markers for otherbranch allow it')
    unsign(main)
  })
  t('a commit compounded with gh pr create is denied even when HEAD is signed', () => {
    sign(main, headSha)
    assert.match(bash('git commit -qm x && gh pr create --fill'), /separate/)
    unsign(main)
  })
  t('cd into another repo checks that repo', () => {
    const cmd = `cd ${other.dir} && gh pr create --fill`
    sign(main, headSha)
    assert.notEqual(bash(cmd), '', 'the other repo is unsigned')
    sign(other, sha(other, 'HEAD'))
    assert.equal(bash(cmd), '', 'signed for its own HEAD')
    unsign(main)
    unsign(other)
  })
  t('the steward deny message gives the exact sign-off command for the PR head, and says retry', () => {
    const head = bash('gh pr create --fill')
    assert.ok(head.includes('git rev-parse HEAD > "$(git rev-parse --git-dir)/steward-reviewed"'), head)
    assert.match(head, /retry/i)
    const oth = bash('gh pr create --head otherbranch --fill')
    assert.ok(oth.includes('git rev-parse otherbranch > "$(git rev-parse --git-dir)/steward-reviewed"'), oth)
    assert.match(oth, /retry/i)
  })
} finally {
  rmSync(main.dir, { recursive: true, force: true })
  rmSync(other.dir, { recursive: true, force: true })
}

console.log(`\n${pass} passed`)
console.log('all assertions passed')
