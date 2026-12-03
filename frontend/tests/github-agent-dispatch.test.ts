import assert from 'node:assert/strict'
import { generateKeyPairSync, createVerify } from 'node:crypto'
import { decideDispatch, appJwt } from '../src/lib/github-agent-dispatch'

const owners = ['Erriccc']
const base = {
  sender: { login: 'Erriccc', type: 'User' },
  repository: { full_name: 'Erriccc/jappa-labs', owner: { login: 'Erriccc' } },
}
const opened = { ...base, action: 'opened', issue: { number: 7, user: { login: 'Erriccc' }, labels: [] } }
const comment = { ...base, action: 'created', issue: { number: 7, user: { login: 'x' } }, comment: { id: 5, body: '/agent do it', user: { login: 'Erriccc' } } }

// owner-opened issue runs
assert.deepEqual(decideDispatch('issues', opened, owners), { run: true, repo: 'Erriccc/jappa-labs', number: 7, isPr: false, trigger: 'opened', commentId: null })
// owner /agent comment runs, on a PR too
const onPr = decideDispatch('issue_comment', { ...comment, issue: { number: 8, pull_request: {} } }, owners)
assert.equal(onPr.run && onPr.isPr, true)
assert.equal(decideDispatch('issue_comment', comment, owners).run, true)

// everything else is refused
const refused = (e: string, p: object) => assert.equal(decideDispatch(e, p, owners).run, false)
refused('issues', { ...opened, sender: { login: 'mallory', type: 'User' } })
refused('issues', { ...opened, sender: { login: 'Erriccc', type: 'Bot' } })
refused('issues', { ...opened, issue: { ...opened.issue, user: { login: 'mallory' } } }) // owner sender, someone else's issue
refused('issues', { ...opened, action: 'labeled' })
refused('issues', { ...opened, issue: { ...opened.issue, labels: [{ name: 'user-report' }] } })
refused('issues', { ...opened, repository: { full_name: 'mallory/x', owner: { login: 'mallory' } } })
refused('issues', { ...opened, repository: { full_name: 'Erriccc/osborn', owner: { login: 'Erriccc' } } })
refused('issue_comment', { ...comment, comment: { id: 5, body: 'please /agent', user: { login: 'Erriccc' } } })
refused('issue_comment', { ...comment, comment: { id: 5, body: '/agentx', user: { login: 'Erriccc' } } })
refused('issue_comment', { ...comment, comment: { id: 5, body: '/agent', user: { login: 'mallory' } } })
refused('issue_comment', { ...comment, action: 'edited' })
refused('pull_request', opened)
refused('issues', { ...opened, repository: { full_name: '../etc', owner: { login: 'Erriccc' } } })

// the App JWT verifies against the public key and carries the app id
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwt = appJwt('123', privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 1000)
const [h, b, s] = jwt.split('.')
assert.equal(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s, 'base64url')), true)
const claims = JSON.parse(Buffer.from(b, 'base64url').toString())
assert.deepEqual([claims.iss, claims.iat, claims.exp], ['123', 970, 1540])
console.log('github-agent-dispatch: ok')
