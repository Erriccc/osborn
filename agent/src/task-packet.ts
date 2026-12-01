/**
 * Task packet (#571): one reviewable JSON manifest (`.osborn/packets/*.json`) holding what a donor's agent needs for
 * one piece of work. It is data, never run by itself. `packetHash` binds a donor's approval to the exact content.
 * Agents are stored-agent rows (`parseUserAgents`), so a packet cannot override a built-in agent.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isRepoSlug } from './config.js'
import { CONTROL_OR_BIDI } from './dispatch.js'
import { stableJson } from './approval-policy.js'
import { parseUserAgents, ROLE_NAMES, type AgentDef, type CoreAgents, type Role } from './agent-store.js'

export const PACKET_VERSION = 1
const COMMIT_SHA = /^[0-9a-f]{40}$/
const HASH = /^[0-9a-f]{64}$/
const MAX_BYTES = 200_000

export interface TaskPacket {
  version: 1
  task: { repo: string; commit: string; issues: number[]; acceptance: string; output: 'pr' | 'report' | 'review' }
  skills: { name: string; sha256: string }[]
  agents: Record<string, unknown>[]
  workflow: { chain: string[] }
  budget: { maxTurns: number; maxUsd: number; stop?: string }
  provenance: { sender: string; project: string; repo: string; summary: string }
}

const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !CONTROL_OR_BIDI.test(v.replace(/[\n\t]/g, ''))

/** Why a packet is refused (every reason), or an empty list. */
export function validatePacket(p: any, core: CoreAgents): string[] {
  const bad: string[] = []
  if (!p || typeof p !== 'object') return ['not an object']
  if (p.version !== PACKET_VERSION) bad.push(`version must be ${PACKET_VERSION}`)
  const t = p.task
  if (!isRepoSlug(t?.repo)) bad.push('task.repo must look like owner/name')
  if (!COMMIT_SHA.test(t?.commit ?? '')) bad.push('task.commit must be a full commit sha')
  if (!Array.isArray(t?.issues) || !t.issues.length || !t.issues.every((n: unknown) => Number.isInteger(n) && (n as number) > 0)) bad.push('task.issues must list issue numbers')
  if (!text(t?.acceptance, 2000)) bad.push('task.acceptance (a failing test or repro) is required')
  if (!['pr', 'report', 'review'].includes(t?.output)) bad.push('task.output must be pr, report or review')
  for (const s of Array.isArray(p.skills) ? p.skills : []) if (!text(s?.name, 80) || !HASH.test(s?.sha256 ?? '')) bad.push(`skill ${JSON.stringify(s?.name)} needs a name and a sha256`)
  if (p.skills !== undefined && !Array.isArray(p.skills)) bad.push('skills must be a list')
  const rows = Array.isArray(p.agents) ? p.agents : []
  if (!rows.length) bad.push('agents must list at least one agent')
  const { dropped } = parseUserAgents(rows, core)
  for (const d of dropped) bad.push(`agent ${d.name}: ${d.reason}`)
  for (const r of rows) if (r?.role !== undefined && !(ROLE_NAMES as readonly string[]).includes(r.role)) bad.push(`agent ${r?.name}: unknown role`)
  const chain = p.workflow?.chain
  const names = new Set(rows.map((r: any) => String(r?.name ?? '').toLowerCase()))
  if (!Array.isArray(chain) || !chain.length) bad.push('workflow.chain must list the agents in order')
  else for (const c of chain) if (!names.has(String(c)) && !Object.hasOwn(core, c)) bad.push(`workflow.chain names unknown agent ${JSON.stringify(c)}`)
  const b = p.budget
  if (!Number.isInteger(b?.maxTurns) || b.maxTurns < 1 || b.maxTurns > 500) bad.push('budget.maxTurns must be 1 to 500')
  if (typeof b?.maxUsd !== 'number' || !(b.maxUsd > 0) || b.maxUsd > 1000) bad.push('budget.maxUsd must be above 0 and at most 1000')
  const v = p.provenance
  if (!text(v?.sender, 100) || !text(v?.project, 100) || !isRepoSlug(v?.repo)) bad.push('provenance needs sender, project and repo')
  if (!text(v?.summary, 1000)) bad.push('provenance.summary (what the donor sees before approving) is required')
  if (p.provenance?.repo !== undefined && t?.repo !== v?.repo) bad.push('provenance.repo must match task.repo')
  return bad
}

/** Hash of the exact content; key order and whitespace do not change it. */
export const packetHash = (p: unknown): string => createHash('sha256').update(stableJson(p)).digest('hex')

/** A donor approval holds only for the content it was given for. */
export const approvalMatches = (approvedHash: unknown, p: unknown): boolean => typeof approvedHash === 'string' && approvedHash === packetHash(p)

export interface PacketListing { file: string; hash?: string; summary?: string; repo?: string; issues?: number[]; errors: string[] }

/** The packets under `<dir>/.osborn/packets`, each validated, with the hash an approval would be bound to. */
export function listPackets(dir: string, core: CoreAgents): PacketListing[] {
  const root = join(dir, '.osborn', 'packets')
  if (!existsSync(root)) return []
  return readdirSync(root).filter((f) => f.endsWith('.json')).sort().map((file) => {
    let p: any
    try {
      const raw = readFileSync(join(root, file), 'utf8')
      if (raw.length > MAX_BYTES) return { file, errors: ['larger than 200 KB'] }
      p = JSON.parse(raw)
    } catch { return { file, errors: ['not valid JSON'] } }
    const errors = validatePacket(p, core)
    return errors.length ? { file, errors } : { file, hash: packetHash(p), summary: p.provenance.summary, repo: p.task.repo, issues: p.task.issues, errors }
  })
}
