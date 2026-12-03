/** Small shared input checks. */
import { CONTROL_OR_BIDI } from '../dispatch.js'

/** A whole number above zero. */
export const posInt = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0

/** Control, bidi, zero-width, variation-selector and tag characters: text that can hide from a reader. */
export const HIDDEN_CHARS = new RegExp(`(?:${CONTROL_OR_BIDI.source})|[\\u00ad\\u061c\\u180e\\u200b-\\u200d\\u2060\\ufe00-\\ufe0f\\ufeff\\ufff9-\\ufffb\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]`, 'gu')
