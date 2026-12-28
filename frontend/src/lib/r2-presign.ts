// SigV4 presigned URLs for Cloudflare R2 (S3-compatible), minted by the
// frontend so that machines never hold the bucket credential.
//
// WHY: R2_ACCESS_KEY_ID/SECRET are bucket-wide. Forwarding them to every
// machine (the first stateless-sandbox design) would have let any user's
// agent read or overwrite any other user's `state/<userId>/workspace.tar.gz`.
// Instead the frontend — which already holds the key host-side, under
// MACHINE_ENV_DENYLIST — signs a short-lived URL scoped to exactly one
// object, and the agent does a plain GET/PUT with no credentials at all.
//
// Presigned (query-string) SigV4: the signature covers only the `host`
// header and an UNSIGNED-PAYLOAD body, which is what makes it usable by a
// client that holds nothing but the URL.

import { createHash, createHmac } from 'node:crypto'

export type R2PresignConfig = {
  endpoint: string // https://<account>.r2.cloudflarestorage.com
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  region?: string
}

/** Read the host-side R2 config; null when not configured (feature off). */
export function r2PresignConfig(): R2PresignConfig | null {
  const endpoint = (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, '')
  const bucket = (process.env.R2_BUCKET || '').trim()
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim()
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: (process.env.R2_REGION || 'auto').trim() }
}

const UNRESERVED = /[A-Za-z0-9\-._~]/
/** RFC 3986 encoding; `keepSlash` for a canonical URI path, false for a query value. */
function enc(s: string, keepSlash: boolean): string {
  let out = ''
  for (const ch of s) {
    if ((keepSlash && ch === '/') || UNRESERVED.test(ch)) out += ch
    else for (const b of Buffer.from(ch, 'utf8')) out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest()
const sha256hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex')

/** The per-user workspace object key. The agent never computes it — it only uses the URL minted here. */
export function workspaceStateKey(userId: string): string {
  return `state/${userId}/workspace.tar.gz`
}

/**
 * A presigned URL for one method on one object, valid for `expiresSec`.
 * GET for hydrate, PUT for checkpoint. Nothing else is signable from here.
 */
export function presignR2(cfg: R2PresignConfig, method: 'GET' | 'PUT', key: string, expiresSec = 900): string {
  const region = cfg.region || 'auto'
  const host = new URL(cfg.endpoint).host
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const scope = `${dateStamp}/${region}/s3/aws4_request`
  const canonicalUri = enc(`/${cfg.bucket}/${key}`, true)
  const query: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
  query.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const canonicalQuery = query.map(([k, v]) => `${enc(k, false)}=${enc(v, false)}`).join('&')
  const canonicalRequest = [method, canonicalUri, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + cfg.secretAccessKey, dateStamp), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')
  return `${cfg.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}
