/**
 * osborn-funding <check|answer> <project-id> [no|yes|later]: lets a skill ask once and remember the answer (#572).
 * `check` prints "offer" or "skip" (exit 0 either way).
 */
import { recordAnswer, shouldOffer, type FundingAnswer } from './funding-hook.js'

const [cmd, id, answer] = process.argv.slice(2)
if (cmd === 'check' && id) {
  console.log(shouldOffer(id) ? 'offer' : 'skip')
} else if (cmd === 'answer' && id && answer) {
  try { recordAnswer(id, answer as FundingAnswer); console.log('recorded') } catch (e: any) { console.error(e.message); process.exit(2) }
} else {
  console.error('usage: osborn-funding check <project-id> | answer <project-id> <no|yes|later>')
  process.exit(2)
}
