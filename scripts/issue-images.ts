// Issue agent: make the images in an issue, its comments and its PR readable (#962).
//   GH_TOKEN=... GH_REPO=owner/name npx tsx scripts/issue-images.ts <issue|pr number>... [--out scratch/issue-images]
// Downloads each GitHub-hosted image to <out>/<n>.<ext> and writes <out>/manifest.md (what the agent reads first).
// The manifest is data only; how to treat it is in .github/issue-agent-prompt.md.
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gh } from './issue-sweep.js'

/** Rendered bodies (`body_html`): every attachment there is an <img> with a short-lived signed private-user-images URL that needs no auth; the raw user-attachments link in `body` redirects. */
const ghHtml = (path: string): any[] => {
  const out = JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', '-H', 'Accept: application/vnd.github.full+json', path], { encoding: 'utf8', maxBuffer: 1 << 26 }))
  return out.flat()
}
/** A signed URL is a short-lived credential: never print its query. */
export const redactUrl = (u: string): string => u.replace(/\?.*$/, '?…')

const MAX_IMAGES = 12
const MAX_BYTES = 8 * 1024 * 1024
const MD_IMG = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g
const HTML_IMG = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"\s]+)"|'([^'\s]+)')/gi
const IMG_EXT = /\.(png|jpe?g|gif|webp)(?:[?#]|$)/i
/** Hosts the run may fetch from (never an arbitrary host named in untrusted text). */
const HOSTS = /^(github\.com|(?:[\w-]+\.)?githubusercontent\.com)$/

/** Every image link in the texts, once, in order. Markdown and <img> forms; a plain link that is not an image is skipped. */
export function extractImageLinks(texts: string[]): string[] {
  const seen = new Set<string>()
  for (const text of texts) {
    const found: { at: number; url: string }[] = []
    for (const m of (text ?? '').matchAll(MD_IMG)) found.push({ at: m.index!, url: m[1] })
    for (const m of (text ?? '').matchAll(HTML_IMG)) found.push({ at: m.index!, url: m[1] ?? m[2] })
    found.sort((a, b) => a.at - b.at)
    for (const { url } of found) {
      const u = url.replace(/&amp;/g, '&').replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\/blob\//i, '$1/raw/')
      if (/^https:\/\//i.test(u) && isImageUrl(u)) seen.add(u)
    }
  }
  return [...seen]
}

/** A user-attachments/assets link has no extension; an extension-less link there counts, one on any other path does not. */
export function isImageUrl(u: string): boolean {
  let url: URL
  try { url = new URL(u) } catch { return false }
  if (!HOSTS.test(url.hostname)) return false
  if (IMG_EXT.test(url.pathname)) return true
  return /^\/(?:user-attachments\/assets\/|[^/]+\/[^/]+\/assets\/\d+\/)/.test(url.pathname) || /(^|\.)user-images\.githubusercontent\.com$/.test(url.hostname) || /^private-user-images\./.test(url.hostname)
}

const sniff = (b: Buffer): string | null =>
  b.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : b.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg'
  : b.subarray(0, 3).toString('latin1') === 'GIF' ? 'gif' : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null

/** Fetch with the token sent only to github.com; redirects (to a signed storage URL) are followed without it. */
export async function fetchImage(url: string, token: string, fetchFn: typeof fetch = fetch): Promise<{ ok: true; bytes: Buffer; ext: string } | { ok: false; reason: string }> {
  let cur = url
  for (let hop = 0; hop < 4; hop++) {
    const host = new URL(cur).hostname
    const headers: Record<string, string> = host === 'github.com' && token ? { Authorization: `Bearer ${token}` } : {}
    let res: Response
    try { res = await fetchFn(cur, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) }) } catch (e) { return { ok: false, reason: `request failed: ${(e as Error).message}` } }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location')
      if (!next) return { ok: false, reason: `redirect ${res.status} with no location` }
      cur = new URL(next, cur).toString()
      if (!/^https:/.test(cur) || !HOSTS.test(new URL(cur).hostname)) return { ok: false, reason: 'redirect to a host that is not GitHub-hosted' }
      continue
    }
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` }
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > MAX_BYTES) return { ok: false, reason: `larger than ${MAX_BYTES / 1048576} MB` }
    const chunks: Buffer[] = []
    let total = 0
    if (res.body) for await (const c of res.body as any) {
      total += c.length
      if (total > MAX_BYTES) { await res.body.cancel().catch(() => {}); return { ok: false, reason: `larger than ${MAX_BYTES / 1048576} MB` } }
      chunks.push(Buffer.from(c))
    }
    const bytes = Buffer.concat(chunks)
    const ext = sniff(bytes)
    return ext ? { ok: true, bytes, ext } : { ok: false, reason: 'not a png, jpeg, gif or webp' }
  }
  return { ok: false, reason: 'too many redirects' }
}

async function main() {
  const argv = process.argv.slice(2)
  const oi = argv.indexOf('--out')
  const out = oi >= 0 ? argv.splice(oi, 2)[1] : 'scratch/issue-images'
  const nums = argv.filter((a) => /^\d+$/.test(a))
  const repo = process.env.GH_REPO ?? ''
  const token = process.env.GH_TOKEN ?? ''
  if (!nums.length || !repo) { console.error('usage: GH_REPO=o/n GH_TOKEN=... issue-images.ts <number>... [--out dir]'); process.exit(2) }
  const texts: string[] = []
  for (const n of nums) {
    // Rendered bodies first (signed image URLs, fetched right away), then the markdown as a fallback.
    const item = ghHtml(`repos/${repo}/issues/${n}`)[0]
    texts.push(item.body_html ?? '', item.body ?? '')
    for (const c of ghHtml(`repos/${repo}/issues/${n}/comments?per_page=100`)) texts.push(c.body_html ?? '', c.body ?? '')
    if (item.pull_request) for (const part of ['comments', 'reviews']) for (const c of gh(`repos/${repo}/pulls/${n}/${part}?per_page=100`)) texts.push(c.body ?? '')
  }
  const links = extractImageLinks(texts)
  mkdirSync(out, { recursive: true })
  const lines: string[] = []
  let failed = 0
  for (const [i, url] of links.slice(0, MAX_IMAGES).entries()) {
    const r = await fetchImage(url, token)
    if (r.ok) { const f = `${out}/${i + 1}.${r.ext}`; writeFileSync(f, r.bytes); lines.push(`- ${f}`) } else { failed++; lines.push(`- NOT READ ${redactUrl(url)}: ${(r as { reason: string }).reason}`) }
  }
  const manifest = [`images: ${links.length}`, `not read: ${failed}`, `over cap, not fetched: ${Math.max(0, links.length - MAX_IMAGES)}`, ...lines, ''].join('\n')
  writeFileSync(`${out}/manifest.md`, manifest)
  console.log(manifest)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(0) })
