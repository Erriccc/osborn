// The central-agent guard re-checks who wrote the item it was dispatched about (GHSA-x3jv-hqfr-c682).
// The webhook route and this workflow hold the same App token, so a repository_dispatch proves only that the route
// sent it, never that the owner asked for it — and on a public repo anyone can open an issue or leave a comment.
// Run: npx tsx agent/tests/central-agent-guard.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const wf: any = parseYaml(readFileSync(join(ROOT, '.github', 'workflow-proposals', 'central-agent.yml'), 'utf8'))
const t = (name: string, fn: () => void) => { fn(); console.log('ok -', name) }

const guard = wf.jobs.guard
const check = String(guard.steps.find((s: any) => s.id === 'check').run)

t('the guard can read the issue it is about to act on', () => {
  assert.equal(guard.steps.find((s: any) => s.id === 'mint').with['permission-issues'], 'read')
})

t('an item the owner did not write is refused', () => {
  assert.match(check, /author=\$\(gh api "repos\/\$REPO\/issues\/\$NUMBER" --jq \.user\.login\)/, 'an opened trigger re-reads the issue author')
  assert.match(check, /author=\$\(gh api "repos\/\$REPO\/issues\/comments\/\$CID" --jq \.user\.login\)/, 'a comment trigger re-reads the comment author')
  assert.equal((check.match(/\[ "\$author" = "\$OWNER" \]/g) ?? []).length, 2, 'both triggers compare it to the owner')
})

t('a comment id from another issue, or one that is not an /agent command, is refused', () => {
  assert.match(check, /\[ "\$\{url##\*\/\}" = "\$NUMBER" \]/, 'the comment must be on the issue it was dispatched for')
  assert.match(check, /case "\$body" in \/agent\*\)/)
  assert.match(check, /\[ -n "\$CID" \] \|\| \{ echo "comment trigger with no comment id/, 'a comment trigger with no id cannot fall through to the opened branch')
})

t('the owner check runs before anything is dispatched on', () => {
  const authorAt = check.indexOf('is not the owner')
  const outputAt = check.indexOf('echo "repo=$REPO"')
  assert.ok(authorAt > 0 && authorAt < outputAt, 'the refusal comes before the job hands the repo on')
})
