// Archive of a cold file to an object store, with a hash check (#429, phase 2).
// Built against `ArchiveStore`; `memoryStore` is the mock. No R2 client is wired yet: it needs a bucket, account id and keys
// (owner to supply), and must be run against that bucket once before anything is deleted on its word.
// Scaffolding: nothing calls it yet. Upload streams from a path; the restore side still holds the object in memory.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface ArchiveStore {
  put(key: string, path: string, meta: { sha256: string }): Promise<void>
  get(key: string): Promise<{ body: Buffer; meta: { sha256: string } } | null>
  delete(key: string): Promise<void>
}

export interface ArchiveResult { key: string; sha256: string; bytes: number }

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** In-memory ArchiveStore for tests and dry runs. */
export function memoryStore(): ArchiveStore & { objects: Map<string, { body: Buffer; meta: { sha256: string } }> } {
  const objects = new Map<string, { body: Buffer; meta: { sha256: string } }>()
  return {
    objects,
    async put(key, path, meta) { objects.set(key, { body: await readFile(path), meta }) },
    async get(key) { const o = objects.get(key); return o ? { body: Buffer.from(o.body), meta: o.meta } : null },
    async delete(key) { objects.delete(key) },
  }
}

/** Local file hash, streamed. */
export async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Upload `path` as `key`, then read it back and compare hashes. Throws, leaving the local file alone, on any mismatch. */
export async function archiveFile(store: ArchiveStore, key: string, path: string): Promise<ArchiveResult> {
  const digest = await hashFile(path)
  const { size } = await stat(path)
  await store.put(key, path, { sha256: digest }) // a real store streams from the path
  const back = await store.get(key)
  if (!back || back.meta.sha256 !== digest || sha256(back.body) !== digest) {
    await store.delete(key).catch(() => {})
    throw new Error(`archive of ${key} failed verification`)
  }
  return { key, sha256: digest, bytes: size }
}

/** Download `key` to `dest` only if its bytes hash to `expected`; written beside the target and renamed, so a bad copy never replaces a file. */
export async function restoreFile(store: ArchiveStore, key: string, dest: string, expected: string): Promise<void> {
  const obj = await store.get(key)
  if (!obj) throw new Error(`archive ${key} not found`)
  if (obj.meta.sha256 !== expected || sha256(obj.body) !== expected) throw new Error(`archive ${key} does not match its recorded hash`)
  await mkdir(dirname(dest), { recursive: true })
  const tmp = `${dest}.restore-${process.pid}`
  try { await writeFile(tmp, obj.body); await rename(tmp, dest) } catch (e) { await rm(tmp, { force: true }); throw e }
}

/** Archive then delete the local copy, only after verification and a size re-check (a file that changed meanwhile is kept). */
export async function archiveAndRemove(store: ArchiveStore, key: string, path: string): Promise<ArchiveResult | null> {
  const before = await stat(path)
  const res = await archiveFile(store, key, path)
  const after = await stat(path)
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || (await hashFile(path)) !== res.sha256) {
    await store.delete(key).catch(() => {}) // the object no longer matches the file, so it is not left behind
    return null
  }
  await rm(path)
  return res
}
