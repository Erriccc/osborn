// SigV4 presigned URLs for Cloudflare R2 (S3-compatible), minted here so that
// machines never hold the bucket credential (see MACHINE_ENV_DENYLIST).
// Presigned (query-string) SigV4: the signature covers only the `host` header
// and an UNSIGNED-PAYLOAD body, which is what makes it usable by a client that
// holds nothing but the URL.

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

/** RFC 3986 encoding (encodeURIComponent leaves !'()* bare); `keepSlash` for a canonical URI path. */
function enc(s: string, keepSlash: boolean): string {
  const e = encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return keepSlash ? e.replace(/%2F/g, '/') : e
}
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest()
const sha256hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex')

/** The per-user workspace object key. The agent never computes it — it only uses the URL minted here. */
export function workspaceStateKey(userId: string): string {
  return `state/${userId}/workspace.tar.gz`
}

export const R2_METHODS = ['GET', 'PUT', 'POST', 'DELETE'] as const
export type R2Method = (typeof R2_METHODS)[number]

/**
 * The multipart subresource query for one verb, or null when the combination is
 * not a documented one. A param the verb does not use is refused, never dropped:
 * a PUT asking for a part without an uploadId must not become a whole-object PUT.
 */
export function presignSubQuery(method: R2Method, uploadId: string, partNumber: string): [string, string][] | null {
  if (uploadId.length > 1024 || (partNumber && !/^[1-9]\d{0,4}$/.test(partNumber))) return null
  if (method === 'PUT') {
    if (!uploadId && !partNumber) return []
    return uploadId && partNumber ? [['partNumber', partNumber], ['uploadId', uploadId]] : null
  }
  if (partNumber) return null
  if (method === 'POST') return uploadId ? [['uploadId', uploadId]] : [['uploads', '']]
  if (method === 'DELETE') return uploadId ? [['uploadId', uploadId]] : null
  return uploadId ? null : []
}

/**
 * A presigned URL for one method on one object, valid for `expiresSec`.
 * GET for hydrate, PUT for a whole-object checkpoint; the S3 multipart verbs
 * (POST ?uploads, PUT ?partNumber&uploadId, POST ?uploadId, DELETE ?uploadId)
 * take their subresource query via `subQuery`. Nothing else is signable from here.
 */
export function presignR2(cfg: R2PresignConfig, method: R2Method, key: string, expiresSec: number, subQuery: [string, string][] = []): string {
  const region = cfg.region || 'auto'
  const host = new URL(cfg.endpoint).host
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const scope = `${dateStamp}/${region}/s3/aws4_request`
  const canonicalUri = enc(`/${cfg.bucket}/${key}`, true)
  // The canonical query is in byte order of the encoded names.
  const query: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', 'host'],
    ...subQuery,
  ]
  query.sort(([a], [b]) => (enc(a, false) < enc(b, false) ? -1 : 1))
  const canonicalQuery = query.map(([k, v]) => `${enc(k, false)}=${enc(v, false)}`).join('&')
  const canonicalRequest = [method, canonicalUri, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + cfg.secretAccessKey, dateStamp), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')
  return `${cfg.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}
