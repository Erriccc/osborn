/**
 * One-time setup (#993): points the GitHub App's webhook at the website.
 *   GITHUB_WEBHOOK_SECRET=... LOOP_APP_CLIENT_ID=... LOOP_APP_PRIVATE_KEY=... npx tsx scripts/set-github-webhook.ts
 * Uses the www host: deep paths on the apex return 404. Set the same GITHUB_WEBHOOK_SECRET on the website.
 * Prints no secret.
 */
import { appCredentials, ghHeaders, GITHUB_API, signAppJwt } from '../src/lib/github-app-token'

const URL_TO_SET = process.env.GITHUB_WEBHOOK_URL || 'https://www.voice-native.com/api/github/webhook'
const secret = (process.env.GITHUB_WEBHOOK_SECRET || '').trim()
const creds = appCredentials()
if (!secret || !creds) { console.error('Set GITHUB_WEBHOOK_SECRET, LOOP_APP_CLIENT_ID and LOOP_APP_PRIVATE_KEY.'); process.exit(1) }

const res = await fetch(`${GITHUB_API}/app/hook/config`, {
  method: 'PATCH',
  headers: { ...ghHeaders(signAppJwt(creds.clientId, creds.privateKey)), 'Content-Type': 'application/json' },
  body: JSON.stringify({ url: URL_TO_SET, content_type: 'json', secret, insecure_ssl: '0' }),
})
console.log(res.ok ? `Webhook set to ${URL_TO_SET}` : `GitHub refused: HTTP ${res.status}`)
process.exit(res.ok ? 0 : 1)
