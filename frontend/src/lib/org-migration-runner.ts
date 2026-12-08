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
 * The cutover dispatch (both gates approved) does not replicate or pull: it flips onto what the
 * confirm dispatch moved, so the flip lands minutes after the new deploy, not hours.
 */
import { CutoverRefusal, commitCutover, makeBackup, restoreBackup, type CommitResult, type CutoverStore, type NameMap } from './org-migration'
import { deleteOldGate } from './org-migration-steps'
import {
  DEFAULT_OPTS, DORMANT_REASON, dstAppFor, enumerateFleet, listMachines, pullData, replicateApp,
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
  /** Cutover: only used once both gates are approved. deployLive is required: the cutover refuses to flip rows unless it answers true. */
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

/** Secrets never leave through a result or notice, whatever a failure message carried. */
function scrub(text: string, secrets: string[]): string {
  return secrets.filter(Boolean).reduce((t, s) => t.split(s).join('[redacted]'), text)
}

/** Text safe for a public log or comment: no secret, and no app name (names embed user ids). */
export const publicText = (text: string, secrets: string[]): string => scrub(text, secrets).replace(/\bosborn-[\w-]+/g, '[app]')

export async function runMigration(o: RunnerOptions): Promise<RunnerResult> {
  const opts = o.opts ?? DEFAULT_OPTS
  const secrets = [o.tokens.src, o.tokens.dst, o.cutover.secret]
  const say = (kind: RunnerNotice['kind'], text: string) => o.notify({ kind, text: publicText(text, secrets) })
  let step = 'enumerate'
  try {
    const fleet = (await enumerateFleet(o.deps, o.srcOrg, o.tokens.src)).filter((f) => !o.only || o.only.includes(f.app))
    if (!fleet.length) return fail('enumerate', 'no fleet apps found in the source org')
    await say('progress', `Fleet: ${fleet.length} app(s) (${fleet.filter((f) => f.kind === 'pool').length} pool). Replicating.`)

    // After a cutover the rows already name the new machines, and a pull would unpack the old org's export over their
    // newer data: a dispatch that finds a flipped row stops here (restore the backup first to redo the flip).
    const nm = o.cutover.namemap ?? {}
    const planned = new Set(fleet.map((f) => dstAppFor(f.app, nm, opts.suffix)).filter((d): d is string => !!d && !fleet.some((f) => f.app === d)))
    // The rows are read before replicating and pulling: the new deploy may clear a row whose machine it cannot find, and the backup must still hold it.
    const [rows0, pool0] = [await o.cutover.store.listInstances(), await o.cutover.store.listPool()]
    const flipped = rows0.filter((r) => r.sandbox_id && planned.has(r.sandbox_id)).length + pool0.filter((r) => planned.has(r.app_name)).length
    if (flipped) return fail('enumerate', `${flipped} row(s) already point at the new org, so the cutover has run; not replicating or pulling again, which would overwrite the new machines' data`)

    const pairs: Pair[] = []
    if (o.approved.has('confirm') && o.approved.has('cutover')) {
      // The cutover dispatch flips only: the confirm dispatch replicated, pulled and verified, and redoing that here
      // would take hours while the new deploy already serves. It checks the new apps exist, then flips.
      step = 'check'
      const missing: string[] = []
      for (const f of fleet) {
        const dst = dstAppFor(f.app, nm, opts.suffix)
        if (!dst || !(await listMachines(o.deps, dst, o.tokens.dst)).length) missing.push(f.app)
        else pairs.push({ src: f.app, dst })
      }
      if (missing.length) return fail('check', `not replicated in the new org: ${missing.join(', ')}; dispatch with approve=confirm first`)
    } else {
      step = 'replicate'
      for (const f of fleet) {
        const r = await replicateApp(o.deps, o.tokens, f.app, opts, nm[f.app])
        pairs.push({ src: f.app, dst: r.dst })
      }
      await say('progress', `Replicated ${pairs.length} app(s) into the new org. Pulling data.`)

      step = 'pull'
      const pulls: PullResult[] = []
      for (const p of pairs) pulls.push(await pullData(o.deps, o.tokens, p.src, p.dst))
      const failed = pulls.filter((p) => p.status === 'failed')
      if (failed.length) return fail('pull', `pull failed for ${failed.map((p) => `${p.src} (${p.reason})`).join(', ')}`)
      const skipped = pulls.filter((p) => p.status === 'skipped')
      // A source or destination that did not wake, or a bad sync token, is not dormant: its data would be left behind.
      const unpulled = skipped.filter((p) => p.reason !== DORMANT_REASON)
      if (unpulled.length) return fail('pull', `not pulled: ${unpulled.map((p) => `${p.src} (${p.reason})`).join(', ')}`)
      await say('progress', `Pulled ${pulls.length - skipped.length}; skipped ${skipped.length} dormant (they self-heal).`)

      step = 'verify'
      const bad = pulls.filter((p) => p.status === 'ok' && p.parity && !p.parity.equal)
      if (bad.length) {
        return fail('verify', `session counts differ: ${bad.map((p) => `${p.src} ${p.parity!.src} vs ${p.parity!.dst}`).join(', ')}`)
      }
      const summary = `Parity holds for ${pulls.filter((p) => p.status === 'ok').length} machine(s).`

      if (!o.approved.has('confirm')) return gate('confirm', `${summary} Confirm every migrated user is fine before the flip.`)
      return gate('cutover', `${summary} Cutover backs up the instances and machine_pool rows, then flips the pointers. It does not replicate or pull again: deploy the new Railway env (FLY_API_TOKEN, FLY_ORG_SLUG, FLY_SANDBOX_APP, FLY_SANDBOX_IMAGE, FLY_HARNESS_APP, BROWSER_ENGINE_HOST), then dispatch at once; the runner cannot see the deploy.`)
    }

    step = 'cutover'
    const { secret, sleep } = o.cutover
    // Only rows of apps the check found in the new org are flipped: a row for any other app would point at a name that does not exist.
    const mine = new Set(pairs.flatMap((p) => [p.src, p.dst])) // a flipped row shows the new name
    let wrote = false
    const store: CutoverStore = {
      ...o.cutover.store,
      updateInstance: async (...a) => { wrote = true; return o.cutover.store.updateInstance(...a) },
      updatePool: async (...a) => { wrote = true; return o.cutover.store.updatePool(...a) },
      listInstances: async () => (await o.cutover.store.listInstances()).filter((r) => r.sandbox_id && mine.has(r.sandbox_id)),
      listPool: async () => (await o.cutover.store.listPool()).filter((r) => mine.has(r.app_name)),
    }
    // From the rows read before the pull, so a row cleared since is still backed up; commitCutover refuses if the table has moved on.
    const backup = makeBackup(rows0.filter((r) => r.sandbox_id && mine.has(r.sandbox_id)), pool0.filter((r) => mine.has(r.app_name)), secret, o.now?.())
    const namemap: NameMap = {}
    for (const p of pairs) { namemap[p.src] = p.dst; namemap[p.dst] = p.dst } // the names the check found; a row already flipped to one maps to itself
    let result: CommitResult
    try {
      result = await commitCutover({ backup, secret, namemap, store, deployLive: o.cutover.deployLive, sleep })
    } catch (err) {
      // Nothing written, nothing to roll back; a restore would also overwrite rows that changed since the backup.
      if (!wrote) throw err
      const n = await restoreBackup(backup, secret, store).then((k) => `Restored ${k} row(s) from the backup.`, () => 'Restoring the backup also failed: check the rows by hand.')
      throw new Error(`${err instanceof Error ? err.message : String(err)} ${n}`)
    }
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
    // The full reason (with app names) is the result, for the workflow log; the notice and the script's log go through publicText.
    await say('failed', `Failed at ${at}: ${text}. ${at === 'cutover' ? 'Check the instance rows before dispatching again: a second run would pull over machines the flip may already serve.' : 'Dispatch again to resume (every step before the cutover is safe to repeat).'}`).catch(() => {})
    return { status: 'failed', at, reason: text }
  }
}
