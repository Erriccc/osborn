/**
 * Task packet (#571): one reviewable JSON manifest (`.osborn/packets/*.json`) holding what a donor's agent needs for
 * one piece of work. It is data, never run by itself. `packetHash` is the hash a donor's approval will bind to (`approvalRefusals`).
 * Agents are stored-agent rows (`parseUserAgents`), so a packet cannot override a built-in agent.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { readRefusal } from './jsonl-sidecar.js'
import { join } from 'node:path'
import { isRepoSlug } from './config.js'
import { parseUserAgents, isRole, isAgentModel, type CoreAgents } from './agent-store.js'
import { storeName } from './store-name.js'
import { posInt, safeText, HIDDEN_CHARS, stableJson, COMMIT_SHA } from './lib/validate.js'

/** Text a donor reads: also no zero-width, variation-selector or tag characters. */
const text = (v: unknown, max: number): v is string => safeText(v, max) && v.replace(HIDDEN_CHARS, '') === v

const PACKET_VERSION = 1
const HASH = /^[0-9a-f]{64}$/
const MAX_BYTES = 200_000

/** Why a packet is refused (every reason), or an empty list. */
export function validatePacket(p: any, core: CoreAgents): string[] {
  const bad: string[] = []
  if (!p || typeof p !== 'object') return ['not an object']
  if (p.version !== PACKET_VERSION) bad.push(`version must be ${PACKET_VERSION}`)
  const t = p.task
  if (!isRepoSlug(t?.repo)) bad.push('task.repo must look like owner/name')
  if (!COMMIT_SHA.test(t?.commit ?? '')) bad.push('task.commit must be a full commit sha')
  if (!Array.isArray(t?.issues) || !t.issues.length || !t.issues.every(posInt)) bad.push('task.issues must list issue numbers')
  if (!text(t?.acceptance, 2000)) bad.push('task.acceptance (a failing test or repro) is required')
  if (!['pr', 'report', 'review'].includes(t?.output)) bad.push('task.output must be pr, report or review')
  for (const s of Array.isArray(p.skills) ? p.skills : []) if (!s?.name || storeName(s.name) !== s.name || !HASH.test(s?.sha256 ?? '')) bad.push(`skill ${JSON.stringify(s?.name)} needs a skill folder name (a-z, 0-9, -) and a sha256`)
  if (p.skills !== undefined && !Array.isArray(p.skills)) bad.push('skills must be a list')
  const rows = Array.isArray(p.agents) ? p.agents : []
  const { agents, dropped } = parseUserAgents(rows, core)
  if (!Object.keys(agents).length) bad.push('agents must list at least one agent')
  for (const d of dropped) bad.push(`agent ${d.name}: ${d.reason}`)
  // The hash covers the raw rows: a disabled row or a name that normalises differently must not ride along unreported.
  for (const r of rows) if (r?.enabled !== undefined || storeName(r?.name) !== r?.name) bad.push(`agent ${JSON.stringify(r?.name)}: must not set enabled, and its name must be a-z, 0-9, -`)
  const clean = (x: string) => x.replace(/\r\n/g, '\n').replace(HIDDEN_CHARS, '') === x.replace(/\r\n/g, '\n')
  for (const r of rows) {
    const n = r?.name
    for (const k of ['prompt', 'description']) if (typeof r?.[k] === 'string' && !clean(r[k])) bad.push(`agent ${n}: ${k} has hidden characters`)
    if (r?.forkedFrom !== undefined || r?.forked_from !== undefined) bad.push(`agent ${n}: must not set forkedFrom (a fork would inherit a role the donor is not shown)`)
    if (r?.role !== undefined && !isRole(r.role)) bad.push(`agent ${n}: unknown role`)
    if (r?.model !== undefined && !(isAgentModel(r.model) && clean(r.model))) bad.push(`agent ${n}: unknown model`)
    if (r?.tools !== undefined && !(Array.isArray(r.tools) && r.tools.every((t: unknown) => typeof t === 'string' && t.trim() === t && clean(t)))) bad.push(`agent ${n}: tools must be plain strings`)
  }
  const chain = p.workflow?.chain
  if (!Array.isArray(chain) || !chain.length) bad.push('workflow.chain must list the agents in order')
  else for (const c of chain) if (!Object.hasOwn(agents, c) && !Object.hasOwn(core, c)) bad.push(`workflow.chain names unknown agent ${JSON.stringify(c)}`)
  const b = p.budget
  if (!Number.isInteger(b?.maxTurns) || b.maxTurns < 1 || b.maxTurns > 500) bad.push('budget.maxTurns must be 1 to 500')
  if (typeof b?.maxUsd !== 'number' || !(b.maxUsd > 0) || b.maxUsd > 1000) bad.push('budget.maxUsd must be above 0 and at most 1000')
  const v = p.provenance
  if (!text(v?.sender, 100) || !text(v?.project, 100) || !isRepoSlug(v?.repo)) bad.push('provenance needs sender, project and repo')
  if (!text(v?.summary, 1000)) bad.push('provenance.summary (what the donor sees before approving) is required')
  if (t?.repo !== v?.repo) bad.push('provenance.repo must match task.repo')
  return bad
}

/** Hash of the exact content; key order and whitespace do not change it. */
export const packetHash = (p: unknown): string => createHash('sha256').update(stableJson(p)).digest('hex')

interface PacketListing { file: string; hash?: string; summary?: string; repo?: string; issues?: number[]; errors: string[] }

/** A packet that passed `validatePacket`: only `readPacket` and `approvePacket` hand one out. */
export interface ValidPacket {
  version: 1
  task: { repo: string; commit: string; issues: number[]; acceptance: string; output: 'pr' | 'report' | 'review' }
  skills?: { name: string; sha256: string }[]
  agents: unknown[]
  workflow: { chain: string[] }
  budget: { maxTurns: number; maxUsd: number }
  provenance: { sender: string; project: string; repo: string; summary: string }
}

/** One packet file under `<dir>/.osborn/packets`: the packet when valid, else every reason it is refused. `file` is a plain name, never a path. */
export function readPacket(dir: string, file: string, core: CoreAgents): { packet?: ValidPacket; errors: string[] } {
  if (!/^[\w.-]+\.json$/.test(file) || file.includes('..')) return { errors: ['not a packet file name'] }
  const path = join(dir, '.osborn', 'packets', file)
  const refused = readRefusal(path, MAX_BYTES)
  if (refused) return { errors: [refused === 'too large' ? `larger than ${MAX_BYTES / 1000} KB` : refused] }
  let p: any
  try { p = JSON.parse(readFileSync(path, 'utf8')) } catch (e: any) { return { errors: [e instanceof SyntaxError ? 'not valid JSON' : 'unreadable'] } }
  const errors = validatePacket(p, core)
  return errors.length ? { errors } : { packet: p as ValidPacket, errors }
}

/** The packets under `<dir>/.osborn/packets`, each validated, with the hash an approval would be bound to. */
export function listPackets(dir: string, core: CoreAgents): PacketListing[] {
  let names: string[]
  try { names = readdirSync(join(dir, '.osborn', 'packets')) } catch { return [] }  // missing, unreadable or not a folder
  return names.filter((f) => f.endsWith('.json')).sort().map((file) => {
    const { packet: p, errors } = readPacket(dir, file, core)
    return p ? { file, hash: packetHash(p), summary: p.provenance.summary, repo: p.task.repo, issues: p.task.issues, errors } : { file, errors }
  })
}

/** What a donor's approval records: the exact content hash, never a file name. The donor's own agent holds it; nothing is stored centrally. */
export interface PacketApproval { hash: string; approvedAt: string }

/** An approval for a packet; an invalid packet is refused with its reasons, never approved. */
export function approvePacket(p: unknown, core: CoreAgents): { approval: PacketApproval } | { errors: string[] } {
  const errors = validatePacket(p, core)
  return errors.length ? { errors } : { approval: { hash: packetHash(p), approvedAt: new Date().toISOString() } }
}

/** Why a run may not start: empty when the packet is valid and equals what the donor approved. */
export function approvalRefusals(p: unknown, a: PacketApproval | undefined, core: CoreAgents): string[] {
  const bad = validatePacket(p, core)
  if (bad.length) return bad
  if (!a) return ['no approval for this packet']
  return a.hash === packetHash(p) ? [] : ['packet changed since it was approved']
}
