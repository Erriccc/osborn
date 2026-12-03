/** Small shared input checks. */

/** A whole number above zero. */
export const posInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0

/** Control characters other than tab and newline: NUL, C0/C1 (incl. U+0085, U+009B), bidi marks and overrides (U+200E/F, U+202A-E, U+2066-9). */
export const CONTROL_OR_BIDI = new RegExp('[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]')

/** Non-blank text of at most `max` characters with no control characters (newline and tab allowed). */
export const safeText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max && !CONTROL_OR_BIDI.test(v)

/** Control, bidi, zero-width, variation-selector and tag characters: text that can hide from a reader. */
export const HIDDEN_CHARS = new RegExp(`(?:${CONTROL_OR_BIDI.source})|[\\u00ad\\u061c\\u180e\\u200b-\\u200d\\u2060\\ufe00-\\ufe0f\\ufeff\\ufff9-\\ufffb\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]`, 'gu')
