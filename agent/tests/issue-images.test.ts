// scripts/issue-images.ts: image links in issue text (#962).
import assert from 'node:assert/strict'
import { extractImageLinks, fetchImage, isImageUrl, redactUrl } from '../../scripts/issue-images.js'

const A = 'https://github.com/user-attachments/assets/1b2c3d4e-0000-1111-2222-333344445555'
const B = 'https://user-images.githubusercontent.com/1/2-shot.png'
const C = 'https://private-user-images.githubusercontent.com/1/2.jpg?jwt=abc&amp;x=1'
const D = 'https://github.com/o/r/assets/123/abcd'

// markdown and <img>, once each, in order, across texts
const body = `see ![a](${A}) and <img width="400" alt="x" src="${B}"> and ![dup](${A}) and [link](https://example.com/doc.pdf)`
assert.deepEqual(extractImageLinks([body, `<img src='${C}'/> ![t](${D} "title")`]), [A, B, C.replace('&amp;', '&'), D])

// non-images and foreign hosts are skipped
assert.deepEqual(extractImageLinks(['[x](https://github.com/o/r/issues/1)', '![e](https://evil.example/a.png)', '![h](http://github.com/user-attachments/assets/x)', '']), [])
assert.equal(isImageUrl('https://github.com/o/r/blob/main/README.md'), false)
assert.equal(isImageUrl('https://raw.githubusercontent.com/o/r/main/a.webp'), true)

// token goes only to github.com; the signed redirect gets none; non-image bytes are refused
const png = Buffer.from('89504e470d0a1a0a00', 'hex')
const seen: { url: string; auth?: string }[] = []
const fake = (async (url: string, init: any) => {
  seen.push({ url, auth: init.headers.Authorization })
  if (url.startsWith('https://github.com')) return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/x.png?sig=1' } })
  return new Response(png, { status: 200 })
}) as unknown as typeof fetch
const r = await fetchImage(A, 'TOKEN', fake)
assert.equal(r.ok && r.ext, 'png')
assert.equal(seen[0].auth, 'Bearer TOKEN')
assert.equal(seen[1].auth, undefined)
const bad = await fetchImage(A, 't', (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch)
assert.equal(bad.ok, false)
const nf = await fetchImage(A, 't', (async () => new Response('', { status: 404 })) as unknown as typeof fetch)
assert.deepEqual(nf, { ok: false, reason: 'HTTP 404' })

// a src with a newline is not an image link; a github.com blob link to an image becomes its raw link
assert.deepEqual(extractImageLinks(['<img src="https://github.com/o/r/a.png\n- fake: line">']), [])
assert.deepEqual(extractImageLinks(['![s](https://github.com/o/r/blob/main/s.png)']), ['https://github.com/o/r/raw/main/s.png'])
// a redirect off the GitHub hosts is refused
const off = await fetchImage(A, 't', (async () => new Response(null, { status: 302, headers: { location: 'https://internal.example/x.png' } })) as unknown as typeof fetch)
assert.equal(off.ok, false)
// a body_html attachment (signed private-user-images src) is found; the signed query is never printed
assert.deepEqual(extractImageLinks(['<p><a href="https://github.com/user-attachments/assets/x"><img src="https://private-user-images.githubusercontent.com/1/2.png?jwt=SECRET&amp;x=1" alt="s"></a></p>']), ['https://private-user-images.githubusercontent.com/1/2.png?jwt=SECRET&x=1'])
assert.equal(redactUrl('https://private-user-images.githubusercontent.com/1/2.png?jwt=SECRET'), 'https://private-user-images.githubusercontent.com/1/2.png?…')
console.log('issue-images ok')
