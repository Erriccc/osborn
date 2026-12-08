// Run: npx tsx agent/tests/pre-push-hook.test.ts
// The git-level push gate (.githooks/pre-push) refuses a branch push without the steward marker
// for the pushed commit, and an auto/* push without the pre-PR review marker too (#629); pre-pr-findings-open
// (fix rounds ran out, draft PR) stands in for the pre-PR marker so the work is pushed, not lost.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, copyFileSync, chmodSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const hook = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.githooks', 'pre-push')
const root = mkdtempSync(join(tmpdir(), 'pre-push-'))
try {
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim()
const remote = join(root, 'remote.git'), work = join(root, 'work')
git(root, 'init', '-q', '--bare', remote)
mkdirSync(work); git(work, 'init', '-q', '-b', 'main')
git(work, 'config', 'user.email', 't@example.com'); git(work, 'config', 'user.name', 't'); git(work, 'config', 'commit.gpgsign', 'false')
git(work, 'remote', 'add', 'origin', remote)
mkdirSync(join(work, '.githooks')); copyFileSync(hook, join(work, '.githooks', 'pre-push')); chmodSync(join(work, '.githooks', 'pre-push'), 0o755)
git(work, 'config', 'core.hooksPath', '.githooks')
writeFileSync(join(work, 'a'), '1'); git(work, 'add', '-A'); git(work, 'commit', '-qm', 'one')
const gd = git(work, 'rev-parse', '--absolute-git-dir')
// Local unless `ci`: in GitHub Actions an auto/* push skips the markers (agent-review.yml reviews it there).
const push = (branch: string, ci = false, agentBranch = '') => spawnSync('git', ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`],
  { cwd: work, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: ci ? 'true' : '', OSBORN_AGENT_BRANCH: agentBranch } })
const head = () => git(work, 'rev-parse', 'HEAD')

let r = push('feature/x')
assert.notEqual(r.status, 0, 'no steward marker: refused'); assert.match(r.stderr, /no steward sign-off/)
writeFileSync(join(gd, 'steward-reviewed'), 'deadbeef\n')
assert.notEqual(push('feature/x').status, 0, 'stale steward marker: refused')
writeFileSync(join(gd, 'steward-reviewed'), head() + '\n')
assert.equal(push('feature/x').status, 0, 'matching steward marker: allowed on a non-auto branch')
r = push('auto/1-x')
assert.notEqual(r.status, 0, 'auto/* needs the pre-PR marker too'); assert.match(r.stderr, /no pre-PR review/)
writeFileSync(join(gd, 'pre-pr-findings-open'), head() + '\n')
rmSync(join(gd, 'steward-reviewed'))
assert.notEqual(push('auto/1-x').status, 0, 'pre-pr-findings-open never replaces the steward marker')
writeFileSync(join(gd, 'steward-reviewed'), head() + '\n')
assert.equal(push('auto/1-x').status, 0, 'steward + pre-pr-findings-open: allowed (draft PR)')
rmSync(join(gd, 'pre-pr-findings-open'))
assert.notEqual(push('auto/3-x').status, 0, 'steward alone still refused on auto/*')
writeFileSync(join(gd, 'pre-pr-reviewed'), head() + '\n')
assert.equal(push('auto/3-x').status, 0, 'both markers: allowed')
writeFileSync(join(work, 'a'), '2'); git(work, 'commit', '-qam', 'two')
assert.notEqual(push('auto/1-x').status, 0, 'new commit invalidates both markers')
assert.equal(push('auto/1-x', true).status, 0, 'GitHub Actions: an auto/* push needs no marker')
assert.match(push('feature/y', true).stderr, /push only to this run's own branch/, 'GitHub Actions: no other branch, markers or not')
assert.equal(push('feature/y', true, 'feature/y').status, 0, "GitHub Actions: the owner /agent PR's branch needs no marker")
assert.notEqual(push('feature/z', true, 'feature/y').status, 0, 'GitHub Actions: only that branch')
assert.notEqual(push('feature/w', false, 'feature/w').status, 0, 'local: OSBORN_AGENT_BRANCH does nothing')
// GitHub Actions backstop, whatever the command text: no delete, no non-fast-forward, no other ref.
const ciRun = (...a: string[]) => spawnSync('git', ['push', '-q', 'origin', ...a], { cwd: work, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', OSBORN_AGENT_BRANCH: '' } })
r = ciRun(':refs/heads/auto/1-x')
assert.notEqual(r.status, 0, 'GitHub Actions: a delete is refused'); assert.match(r.stderr, /no branch delete/)
r = ciRun('+HEAD~1:refs/heads/auto/1-x') // forced, so git hands it to the hook instead of rejecting it itself
assert.notEqual(r.status, 0, 'GitHub Actions: a forced non-fast-forward is refused'); assert.match(r.stderr, /not a fast-forward/)
r = ciRun('HEAD:refs/heads/main')
assert.notEqual(r.status, 0, 'GitHub Actions: another ref is refused'); assert.match(r.stderr, /own branch/)
assert.notEqual(ciRun('HEAD:refs/tags/v2').status, 0, 'GitHub Actions: a tag is another ref')
// Local runs: the runner's own GITHUB_ACTIONS must not leak in, or the CI rules above apply.
const localEnv = { ...process.env, GITHUB_ACTIONS: '', OSBORN_AGENT_BRANCH: '' }
assert.equal(spawnSync('git', ['push', '-q', 'origin', ':refs/heads/auto/1-x'], { cwd: work, env: localEnv }).status, 0, 'deleting a branch is not gated')
assert.equal(spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/tags/v1'], { cwd: work, env: localEnv }).status, 0, 'tags are not gated')
const wt = join(root, 'wt'); git(work, 'worktree', 'add', '-q', '-b', 'auto/2-wt', wt)
const wtPush = () => spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/auto/2-wt'], { cwd: wt, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } })
assert.notEqual(wtPush().status, 0, 'a fresh worktree with no markers is refused')
const wgd = git(wt, 'rev-parse', '--absolute-git-dir'), wh = git(wt, 'rev-parse', 'HEAD')
writeFileSync(join(wgd, 'steward-reviewed'), wh + '\n'); writeFileSync(join(wgd, 'pre-pr-reviewed'), wh + '\n')
assert.equal(wtPush().status, 0, 'markers written in the worktree git dir allow the push')
console.log('pre-push-hook ok')
} finally { rmSync(root, { recursive: true, force: true }) }
