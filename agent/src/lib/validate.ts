/** Small shared input checks. */

/** A whole number above zero. */
export const posInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0
