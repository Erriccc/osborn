// Claude Code adds "Co-Authored-By" and "Generated with" lines to commits and PRs.
// Osborn's sessions never carry them (#696): passed as the SDK's flag settings, the
// highest layer a user can reach, so a project or user settings file cannot turn them back on.
export const NO_CREDIT_LINES_SETTINGS = {
  attribution: { commit: '', pr: '', sessionUrl: false },
} as const
