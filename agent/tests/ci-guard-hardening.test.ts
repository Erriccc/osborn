// #1033: the CI push guard (a) refuses edits to guard files and hook-skipping in CI, (b) ties "own branch" to the run's
// issue (OSBORN_AGENT_ISSUE), and (a) loads git hooks from the default branch (.claude/hooks/ci-hooks.sh), driven through the real files.
// Run: npx tsx agent/tests/ci-guard-hardening.test.ts
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const HOOK = join(ROOT, '.claude', 'hooks', 'pre-pr-gate.py')
const CI_HOOKS = join(ROOT, '.claude', 'hooks', 'ci-hooks.sh')

const repo = mkdtempSync(join(tmpdir(), 'ci-guard-'))
const git = (...a: string[]) => String(execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo })).trim()
git('init', '-q', '-b', 'main')
mkdirSync(join(repo, '.githooks'))
writeFileSync(join(repo, '.githooks', 'pre-push'), '#!/bin/sh\n# from main\nexit 0\n', { mode: 0o755 })
git('add', '-A'); git('commit', '-qm', 'init')
git('update-ref', 'refs/remotes/origin/main', 'HEAD')

const ci = (env: Record<string, string> = {}) => ({ GITHUB_ACTIONS: 'true', ...env })
/** The deny reason, or '' when the hook allows. */
function gate(tool: string, input: object, env: Record<string, string> = ci()): string {
  const r = spawnSync('python3', [HOOK], { cwd: repo, env: { ...process.env, GITHUB_ACTIONS: '', CLAUDE_PROJECT_DIR: repo, ...env }, input: JSON.stringify({ tool_name: tool, tool_input: input }) })
  const out = String(r.stdout).trim()
  return out ? String(JSON.parse(out).hookSpecificOutput.permissionDecisionReason) : ''
}
const bash = (command: string, env?: Record<string, string>) => gate('Bash', { command }, env)

let pass = 0
const t = (name: string, fn: () => unknown) => {
  try { fn(); pass++; console.log('ok   ', name) }
  catch (e: any) { console.log('FAIL ', name, '\n     ', String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}

try {
  t('(a) CI: Edit/Write/MultiEdit/NotebookEdit on .git, .githooks and .claude are refused; other files are not', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit'])
      for (const p of ['.githooks/pre-push', '.claude/hooks/pre-pr-gate.py', '.claude/settings.json', '.git/hooks/pre-push', join(repo, '.claude/agents/x.md'), './.githooks/../.githooks/pre-push'])
        assert.match(gate(tool, { file_path: p }), /guard file/, `${tool} ${p}`)
    assert.match(gate('NotebookEdit', { notebook_path: '.claude/n.ipynb' }), /guard file/)
    for (const p of ['agent/src/index.ts', 'docs/x.md', 'scratch/issue-agent-comment.md', 'my.claude/x', '.claudex/y'])
      assert.equal(gate('Write', { file_path: p }), '', p)
  })
  t('(a) locally the file guard does nothing', () => {
    assert.equal(gate('Edit', { file_path: '.githooks/pre-push' }, {}), '')
    assert.doesNotMatch(bash('git push --no-verify origin HEAD', {}), /Refused in CI/)
  })
  t('(a) CI: skipping or repointing hooks, and Bash writes under guard paths, are refused; reads and record-review pass', () => {
    for (const bad of ['git push --no-verify origin HEAD', 'git -c core.hooksPath=/dev/null push', 'git config core.hooksPath x', 'GIT_CONFIG_COUNT=1 git push',
      'sed -i s/a/b/ .githooks/pre-push', 'echo x > .githooks/pre-push', 'cp /tmp/x .claude/hooks/pre-pr-gate.py', 'rm -rf .git/hooks', 'tee .claude/settings.json < /tmp/x',
      // A read verb at the start does not make the command a read: both of these overwrite a guard.
      'cat /tmp/x > .claude/hooks/pre-pr-gate.py', 'git status; rm -rf .githooks', 'ls && cp /tmp/x .githooks/pre-push', 'cat $(echo /tmp/x) > .git/hooks/pre-push'])
      assert.match(bash(bad), /Refused in CI/, bad)
    for (const ok of ['cat .githooks/commit-msg', 'git log --oneline -3 -- .claude/hooks', 'ls .claude/hooks', 'git status', 'date +%s',
      '.claude/hooks/record-review.sh comment-id 123'])
      assert.equal(bash(ok), '', ok)
  })
  t('(b) CI: auto/<n>-* counts as the agent\'s own only for the run\'s issue (OSBORN_AGENT_ISSUE)', () => {
    git('checkout', '-q', '-B', 'auto/1033-x')
    try {
      const own = ci({ OSBORN_AGENT_ISSUE: '1033' })
      assert.equal(bash('git push origin HEAD', own), '', 'own issue')
      for (const other of ['1', '10', '103', '10330'])
        assert.match(bash('git push origin HEAD', ci({ OSBORN_AGENT_ISSUE: other })), /not this run's own branch/, `issue ${other} on auto/1033-x`)
      assert.equal(bash('git push origin HEAD', ci()), '', 'workflow not passing the issue yet: any auto/* (until /apply-workflows)')
      assert.match(bash('git push origin HEAD', { OSBORN_AGENT_ISSUE: '1033' }), /Steward sign-off required/, 'local: the variable does nothing')
      for (const bad of ['OSBORN_AGENT_ISSUE=1033 git push origin HEAD', 'env OSBORN_AGENT_ISSUE=1 git push'])
        for (const env of [{}, ci()]) assert.match(bash(bad, env), /OSBORN_AGENT_ISSUE is set only by issue-agent\.yml/, bad)
    } finally { git('checkout', '-q', 'main'); git('branch', '-qD', 'auto/1033-x') }
  })
  t('(d) CI: $ and ` refuse only in the git subcommand position; the refusal names the Grep tool', () => {
    for (const bad of ['git $sub origin HEAD', 'git -C "$d" status', 'git `echo p`ush origin HEAD'])
      assert.match(bash(bad), /Refused in GitHub Actions/, bad)
    for (const ok of ['git log --format=$x', 'echo $HOME && git status', 'git diff "$(date +%s)" -- a', 'for f in a b; do git show HEAD:$f; done'])
      assert.equal(bash(ok), '', ok)
    assert.match(bash('grep -rn push agent/src'), /Grep tool/)
  })
  t('(a) .claude/hooks/ci-hooks.sh: in CI core.hooksPath is the default branch\'s copy outside the checkout; locally .githooks', () => {
    const dest = join(mkdtempSync(join(tmpdir(), 'ci-hooks-dest-')), 'hooks')
    try {
      writeFileSync(join(repo, '.githooks', 'pre-push'), '#!/bin/sh\n# TAMPERED\nexit 0\n') // the run edited its own copy
      const run = (env: Record<string, string>) => spawnSync('sh', [CI_HOOKS, repo], { env: { ...process.env, GITHUB_ACTIONS: '', CI_HOOKS_DEST: dest, ...env } })
      assert.equal(run({ GITHUB_ACTIONS: 'true' }).status, 0)
      const path = git('config', 'core.hooksPath')
      assert.equal(path, join(dest, '.githooks'))
      assert.match(readFileSync(join(path, 'pre-push'), 'utf8'), /# from main/)
      assert.doesNotMatch(readFileSync(join(path, 'pre-push'), 'utf8'), /TAMPERED/)
      run({})
      assert.equal(git('config', 'core.hooksPath'), '.githooks')
      git('update-ref', '-d', 'refs/remotes/origin/main')
      assert.equal(run({ GITHUB_ACTIONS: 'true' }).status, 0, 'no default branch to read: falls back, never fails the session')
      assert.equal(git('config', 'core.hooksPath'), '.githooks')
    } finally { rmSync(dirname(dest), { recursive: true, force: true }) }
  })
  console.log(`${pass} passed`)
} finally { rmSync(repo, { recursive: true, force: true }) }
