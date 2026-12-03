// No credit lines in a commit (#696). The `attribution` setting (NO_CREDIT_SETTINGS) only asks the
// model to leave them out; a project CLAUDE.md or skill can still tell it to add a `Co-Authored-By`
// trailer. A `git commit` whose command text carries one is refused, so the model commits again
// without it. Like the other Bash gates it guides the agent and is not a sandbox (a message read
// from a file with `-F` is not seen).
import { gitActions } from './steward-gate.js'

const CREDIT_LINE = /^[ \t]*(?:co-authored-by[ \t]*:.*(?:claude|anthropic)|claude-session[ \t]*:|.*generated (?:with|by) \[?claude)|claude\.ai\/code\/session_/im

export const CREDIT_LINE_REFUSED =
  'Commit refused: the message has an AI credit line (a Co-Authored-By trailer naming Claude or Anthropic, "Generated with Claude", or a session link). Commits stay the user\'s own: commit again without it.'

/** The refusal message when the command runs `git commit` and its text holds a credit line, else null. */
export function creditLineRefusal(cmd: string, cwd: string): string | null {
  if (!CREDIT_LINE.test(cmd)) return null
  return gitActions(cmd, cwd).some(h => h?.action === 'commit') ? CREDIT_LINE_REFUSED : null
}
