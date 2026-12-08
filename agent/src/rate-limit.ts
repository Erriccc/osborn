// No imports on purpose: scripts/gh-limit.ts runs in workflows with no npm install.
/** The status rule for a GitHub rate limit: any 429, or a 403 that came with no budget left (`x-ratelimit-remaining: 0`). */
export const isLimitStatus = (status: number | undefined, remaining: unknown): boolean => status === 429 || (status === 403 && String(remaining) === '0')
