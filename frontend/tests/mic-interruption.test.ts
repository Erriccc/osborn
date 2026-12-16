// Run: cd frontend && npx --yes tsx tests/mic-interruption.test.ts
// Spec (#1125): media in another app takes the iOS audio session. While the OS
// holds the mic, wait; when it comes back, resume; an ended track is re-acquired;
// the user's own mute is never overridden.
import { micRecovery } from '../src/lib/mic-interruption'

let pass = 0, fail = 0
function t(name: string, fn: () => void) {
  try { fn(); pass++; console.log('PASS', name) } catch (e: any) { fail++; console.log('FAIL', name, String(e?.message || e).slice(0, 400)) }
}
const eq = (a: unknown, b: unknown, m: string) => { if (a !== b) throw new Error(`${m}: expected ${b}, got ${a}`) }
const base = { readyState: 'live' as const, osMuted: false, visible: true, userMuted: false }

t('live and unmuted resumes audio', () => eq(micRecovery(base), 'resume', 'live'))
t('OS-muted track waits', () => eq(micRecovery({ ...base, osMuted: true }), 'wait', 'os muted'))
t('ended track is re-acquired', () => eq(micRecovery({ ...base, readyState: 'ended' }), 'reacquire', 'ended'))
t('hidden page waits, even when ended', () => eq(micRecovery({ ...base, readyState: 'ended', visible: false }), 'wait', 'hidden'))
t('the user\'s own mute is never overridden', () => eq(micRecovery({ ...base, readyState: 'ended', userMuted: true }), 'none', 'user muted'))
t('no published mic does nothing', () => eq(micRecovery({ ...base, readyState: null }), 'none', 'no mic'))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
