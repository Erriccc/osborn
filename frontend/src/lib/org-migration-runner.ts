/**
 * Unattended runner for the org migration stepper (#864, part of #507). Server-only.
 *
 * Runs enumerate -> replicate -> pull -> verify, stops at the two gated steps (confirm users,
 * cutover) until the owner has approved each, then backs up the rows and flips them. "Delete old
 * org" is never run: its 7-day window (deleteOldGate) is only reported. The runner owns no I/O:
 * Fly, the row store, the notices and the approvals are all injected, so a test fakes them and
 * scripts/org-migration-runner.ts wires the real ones inside a GitHub Actions workflow_dispatch.
 *
 * Every step is the stepper's own function and is safe to repeat (replicateApp reuses what a
 * failed run left, a pull starts over), so a paused or failed run is resumed by dispatching again.
 */
import { commitCutover, makeBackup, type CommitResult, type CutoverStore, type NameMap } from './org-migration'
import { deleteOldGate } from './org-migration-steps'
import {
  DEFAULT_OPTS, enumerateFleet, pullData, replicateApp,
  type MigrationDeps, type MigrationOpts, type MigrationTokens, type PullResult,
} from './org-migration-fleet'

export type GatedStep = 'confirm' | 'cutover'

export type RunnerNotice = { kind: 'progress' | 'gate' | 'done' | 'failed'; text: string }

export interface RunnerOptions {
  deps: MigrationDeps
  tokens: MigrationTokens
  srcOrg: string
  /** Gates the owner has approved for this run. */
  approved: ReadonlySet<GatedStep>
  notify: (n: RunnerNotice) => Promise<void>
  /** Cutover: only used once both gates are approved. */
  cutover: { store: CutoverStore; secret: string; deployLive: Parameters<typeof commitCutover>[0]['deployLive']; namemap?: NameMap; sleep?: (ms: number) => Promise<void> }
  opts?: MigrationOpts
  /** Only these source apps (default: the whole fleet). */
  only?: string[]
  now?: () => Date
}

export type RunnerResult =
  | { status: 'paused'; at: GatedStep }
  | { status: 'failed'; at: string; reason: string }
  | { status: 'done'; cutover: CommitResult; cutoverAt: string; deleteOpensAt: string | null }

type Pair = { src: string; dst: string }

/** Secrets never leave through a notice, whatever a failure message carried. */
function scrub(text: string, secrets: string[]): string {
  return secrets.filter(Boolean).reduce((t, s) => t.split(s).join('[redacted]'), text)
}

export async function runMigration(o: RunnerOptions): Promise<RunnerResult> {
  const opts = o.opts ?? DEFAULT_OPTS
  const secrets = [o.tokens.src, o.tokens.dst, o.cutover.secret]
  const say = (kind: RunnerNotice['kind'], text: string) => o.notify({ kind, text: scrub(text, secrets) })
  let step = 'enumerate'
  try {
    const fleet = (await enumerateFleet(o.deps, o.srcOrg, o.tokens.src)).filter((f) => !o.only || o.only.includes(f.app))
    if (!fleet.length) return fail('enumerate', 'no fleet apps found in the source org')
    await say('progress', `Fleet: ${fleet.length} app(s) (${fleet.filter((f) => f.kind === 'pool').length} pool). Replicating.`)

    step = 'replicate'
    const pairs: Pair[] = []
    for (const f of fleet) {
      const r = await replicateApp(o.deps, o.tokens, f.app, opts)
      pairs.push({ src: f.app, dst: r.dst })
    }
    await say('progress', `Replicated ${pairs.length} app(s) into the new org. Pulling data.`)

    step = 'pull'
    const pulls: PullResult[] = []
    for (const p of pairs) pulls.push(await pullData(o.deps, o.tokens, p.src, p.dst))
    const failed = pulls.filter((p) => p.status === 'failed')
    if (failed.length) return fail('pull', `pull failed for ${failed.map((p) => `${p.src} (${p.reason})`).join(', ')}`)
    const dormant = pulls.filter((p) => p.status === 'skipped')
    await say('progress', `Pulled ${pulls.length - dormant.length}; skipped ${dormant.length} dormant (they self-heal).`)

    step = 'verify'
    const bad = pulls.filter((p) => p.status === 'ok' && p.parity && !p.parity.equal)
    if (bad.length) {
      return fail('verify', `session counts differ: ${bad.map((p) => `${p.src} ${p.parity!.src} vs ${p.parity!.dst}`).join(', ')}`)
    }
    const summary = `Parity holds for ${pulls.filter((p) => p.status === 'ok').length} machine(s).`

    if (!o.approved.has('confirm')) return gate('confirm', `${summary} Confirm every migrated user is fine before the flip.`)
    if (!o.approved.has('cutover')) {
      return gate('cutover', 'Cutover backs up the instances and machine_pool rows, then flips the pointers. Approve only once the new Railway env (FLY_API_TOKEN, FLY_SANDBOX_APP, FLY_SANDBOX_IMAGE, FLY_HARNESS_APP, BROWSER_ENGINE_HOST) is deployed and serving.')
    }

    step = 'cutover'
    const { store, secret, deployLive, sleep } = o.cutover
    const backup = makeBackup(await store.listInstances(), await store.listPool(), secret, o.now?.())
    const namemap: NameMap = { ...(o.cutover.namemap ?? {}) }
    for (const p of pairs) if (!namemap[p.src]) namemap[p.src] = p.dst // pool apps get fresh names
    const result = await commitCutover({ backup, secret, namemap, store, deployLive, sleep })
    const cutoverAt = (o.now?.() ?? new Date()).toISOString()
    const gateInfo = deleteOldGate(cutoverAt, 0)
    await say('done', `Cutover done: ${result.applied.length} row(s) flipped, ${result.repaired.length} repaired, ${result.pool} pool. The old org stays as the rollback; "Delete old org" opens ${gateInfo.opensAt} and is not run by this runner.`)
    return { status: 'done', cutover: result, cutoverAt, deleteOpensAt: gateInfo.opensAt }
  } catch (err) {
    return fail(step, err instanceof Error ? err.message : String(err))
  }

  async function gate(at: GatedStep, text: string): Promise<RunnerResult> {
    await say('gate', `Waiting on you at "${at}": ${text} Dispatch the workflow again with approve=${at === 'confirm' ? 'confirm' : 'confirm,cutover'}.`)
    return { status: 'paused', at }
  }
  async function fail(at: string, reason: string): Promise<RunnerResult> {
    const text = scrub(reason, secrets)
    await say('failed', `Failed at ${at}: ${text}. Dispatch again to resume (every step is safe to repeat).${at === 'cutover' ? ' Check the rows against the backup before retrying.' : ''}`).catch(() => {})
    return { status: 'failed', at, reason: text }
  }
}
