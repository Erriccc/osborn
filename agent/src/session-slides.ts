// Slides from a session's findings (#835): the "## Findings & Resources" section of the session's spec.md
// becomes one self-contained HTML deck (one slide per finding, then a sources slide) written into the
// session workspace, where the Outputs drawer already lists .html files. No network, no model call.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureSessionWorkspace, getSessionWorkspace, projectModeOf, readSessionSpec } from './config.js'
import { redactSecrets } from './content/secret-rules.js'

export interface Slide { heading: string; body: string[] }
export interface Deck { title: string; slides: Slide[]; sources: string[] }

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const URL_RE = /https?:\/\/[^\s)<>\]"']+/g
// Absolute home paths and anything the author tagged private never leave a public-mode project.
const PRIVATE_TAG = /\[private\]|\(private\)|\bprivate:/i
const HOME_PATH = /(?:\/home|\/Users)\/[^\s)"'`]+/g

function section(spec: string, name: RegExp): string {
  const lines = spec.split('\n')
  const start = lines.findIndex((l) => /^##\s/.test(l) && name.test(l))
  if (start < 0) return ''
  const out: string[] = []
  for (const l of lines.slice(start + 1)) {
    if (/^##\s/.test(l)) break
    out.push(l)
  }
  return out.join('\n')
}

/** The goal line and the findings of a spec.md; a "###" heading or a top-level bullet starts a finding. */
export function parseSpec(spec: string): { goal: string; findings: Slide[] } {
  const goal = oneLine(section(spec, /Goal/i).split('\n').find((l) => l.trim()) || '')
  const findings: Slide[] = []
  let cur: Slide | null = null
  let headed = false // a "###" heading owns the bullets under it
  for (const raw of section(spec, /Findings/i).split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    const h = /^#{3,6}\s+(.*)$/.exec(line)
    const top = /^[-*]\s+(.*)$/.exec(line)
    const text = oneLine(h ? h[1] : top ? top[1] : line.replace(/^\s*[-*]\s+/, ''))
    if (h || (top && !headed) || !cur) {
      findings.push((cur = { heading: text.replace(/^\*\*(.+?)\*\*[:\s-]*/, '$1: ').replace(/:\s*$/, ''), body: [] }))
      headed = !!h
    } else cur.body.push(text)
  }
  return { goal, findings }
}

/** Findings and sources for a deck. `publicMode` drops tagged-private lines and absolute home paths. */
export function buildDeck(spec: string, opts: { publicMode?: boolean; fallbackTitle?: string } = {}): Deck {
  const { goal, findings } = parseSpec(spec)
  const clean = (s: string) => {
    let t = redactSecrets(s, { assistant: true })
    if (opts.publicMode) t = t.replace(HOME_PATH, '[local path]')
    return t
  }
  const keep = (s: string) => !(opts.publicMode && PRIVATE_TAG.test(s))
  const sources: string[] = []
  const slides: Slide[] = []
  for (const f of findings) {
    if (!keep(f.heading)) continue
    const body = f.body.filter(keep)
    for (const m of [f.heading, ...body].join('\n').match(URL_RE) || []) {
      const u = clean(m.replace(/[.,;:]+$/, ''))
      if (!sources.includes(u)) sources.push(u)
    }
    slides.push({ heading: clean(f.heading), body: body.map(clean) })
  }
  return { title: clean(goal || opts.fallbackTitle || 'Research findings'), slides, sources }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// Escaped text with bare http(s) URLs made links (the URL pattern excludes the quote and angle characters).
const linkify = (s: string) => esc(s).replace(/https?:\/\/[^\s)&]+(?:&amp;[^\s)&]+)*/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`)

/** One self-contained HTML page: scroll-snap slides, light and dark by the viewer's setting, readable at 390 and 1280. */
export function renderDeck(deck: Deck): string {
  const slide = (n: number, total: number, h: string, items: string[]) =>
    `<section class="slide"><h2>${linkify(h)}</h2>${items.length ? `<ul>${items.map((i) => `<li>${linkify(i)}</li>`).join('')}</ul>` : ''}<footer>${n} / ${total}</footer></section>`
  const total = deck.slides.length + 2
  const parts = [
    `<section class="slide title"><h1>${esc(deck.title)}</h1><p>${deck.slides.length} finding${deck.slides.length === 1 ? '' : 's'}</p><footer>1 / ${total}</footer></section>`,
    ...deck.slides.map((s, i) => slide(i + 2, total, s.heading, s.body)),
    slide(total, total, 'Sources', deck.sources.length ? deck.sources : ['No sources were recorded for these findings.']),
  ]
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(deck.title)}</title>
<style>
:root{--bg:#0b0d12;--fg:#e8eaf0;--mut:#9aa3b2;--card:#141824;--acc:#7aa2ff}
@media (prefers-color-scheme:light){:root{--bg:#f6f7fa;--fg:#12151c;--mut:#566074;--card:#fff;--acc:#2f5bd8}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{height:100vh;overflow-y:auto;scroll-snap-type:y mandatory}
.slide{min-height:100vh;scroll-snap-align:start;display:flex;flex-direction:column;justify-content:center;padding:6vh 8vw;position:relative}
.slide h1{font-size:clamp(28px,5vw,56px);margin:0 0 12px}.slide h2{font-size:clamp(22px,3.4vw,38px);margin:0 0 20px;color:var(--acc)}
.slide ul{margin:0;padding-left:1.2em;font-size:clamp(16px,2vw,24px)}.slide li{margin:0 0 10px;overflow-wrap:anywhere}
.slide p{color:var(--mut);font-size:clamp(16px,2vw,22px)}a{color:var(--acc)}
footer{position:absolute;right:4vw;bottom:3vh;color:var(--mut);font-size:13px}
</style></head><body><main>
${parts.join('\n')}
</main></body></html>
`
}

export type SlidesResult =
  | { ok: true; path: string; slides: number; ms: number }
  | { ok: false; reason: 'no-spec' | 'no-findings' | 'write-failed' }

/** Write `slides.html` into the session workspace from its spec.md; logs the time beside the file write it replaces. */
export function writeSessionSlides(workingDir: string, sessionId: string): SlidesResult {
  const t0 = Date.now()
  const spec = readSessionSpec(workingDir, sessionId)
  if (!spec) return { ok: false, reason: 'no-spec' }
  const deck = buildDeck(spec, { publicMode: projectModeOf(workingDir) === 'public' })
  if (!deck.slides.length) return { ok: false, reason: 'no-findings' }
  try {
    ensureSessionWorkspace(workingDir, sessionId)
    const dir = getSessionWorkspace(workingDir, sessionId)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'slides.html')
    writeFileSync(path, renderDeck(deck))
    const ms = Date.now() - t0
    console.log(`🎞️ [slides] ${deck.slides.length} slides + sources written in ${ms} ms (${path})`)
    return { ok: true, path, slides: deck.slides.length, ms }
  } catch {
    return { ok: false, reason: 'write-failed' }
  }
}
