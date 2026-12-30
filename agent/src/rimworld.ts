import {existsSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {XMLBuilder, XMLParser} from 'fast-xml-parser'
import type {Incident} from './content.ts'

export const CONFIG_DIR = join(homedir(), 'AppData', 'LocalLow', 'Ludeon Studios', 'RimWorld by Ludeon Studios')
export const MODS_CONFIG = join(CONFIG_DIR, 'Config', 'ModsConfig.xml')
export const PLAYER_LOG = join(CONFIG_DIR, 'Player.log')
export const PLAYER_LOG_17 = join(CONFIG_DIR, 'Logs', 'Player.log')

const parser = new XMLParser({parseTagValue: false, isArray: (name) => name === 'li'})

function parseMajorMinor(raw?: string): [number, number] | null {
  const m = raw?.trim().match(/^v?(\d+)\.(\d+)/i)
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** Extract major.minor (e.g. "1.7" from "1.7.4976 rev1043"), or "" if absent. */
export function shortVersion(raw?: string): string {
  const parsed = parseMajorMinor(raw)
  return parsed ? `${parsed[0]}.${parsed[1]}` : ''
}

/** Locate RimWorld's Player.log across 1.6 (Player.log) and 1.7 Waylith (Logs/Player.log). */
export function resolvePlayerLog(gameVersion?: string, configDir = CONFIG_DIR): string {
  const log16 = join(configDir, 'Player.log')
  const log17 = join(configDir, 'Logs', 'Player.log')
  const has16 = existsSync(log16)
  const has17 = existsSync(log17)
  const parsed = parseMajorMinor(gameVersion)
  if (parsed) {
    const is17 = parsed[0] > 1 || (parsed[0] === 1 && parsed[1] >= 7)
    if (is17 && has17) return log17
    if (!is17 && has16) return log16
  }
  if (has16 && has17) return statSync(log17).mtimeMs >= statSync(log16).mtimeMs ? log17 : log16
  if (has17) return log17
  if (has16) return log16
  return log16
}

/** Active mods from a ModsConfig.xml, top to bottom, lowercased the way the game compares them. */
export function readModList(path = MODS_CONFIG): {version: string; order: string[]} {
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  const data = parser.parse(raw).ModsConfigData ?? {}
  const list = Array.isArray(data.activeMods?.li) ? data.activeMods.li : []
  return {
    version: data.version ? String(data.version).trim() : '',
    order: list.map((id: unknown) => String(id).trim().toLowerCase()).filter(Boolean),
  }
}

/** Write `order` as a ModsConfig.xml, keeping the version and expansions of `template`. Refuses to overwrite. */
export function writeModList(order: string[], path: string, template = MODS_CONFIG) {
  if (existsSync(path)) throw new Error(`${path} already exists`)
  const data = parser.parse(readFileSync(template, 'utf8').replace(/^\uFEFF/, '')).ModsConfigData
  data.activeMods = {li: order}
  const xml = new XMLBuilder({format: true, indentBy: '  '}).build({ModsConfigData: data})
  writeFileSync(path, `<?xml version="1.0" encoding="utf-8"?>\n${xml}`)
}

export interface LogEntry {
  message: string
  count: number
  incident?: string
}

// RimWorld 1.7 (Waylith) prefixes every log line with timestamp, level, and optional [category].
// Exclude [Ref ...] and [0x...] so category-less stack-trace lines still match TRACE after stripping.
const WAYLITH_PREFIX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+ +(INFO|WARN|ERROR|FATAL|DEBUG|TRACE) +(?:\[(?!Ref |0x)[^\]]*\](?: |$))?/

/** Strip the RimWorld 1.7 (Waylith) timestamp, level, and optional [category] prefix. */
export function stripWaylithPrefix(line: string): string {
  return line.replace(WAYLITH_PREFIX, '')
}

// Stack frames: "  at ...", "--- End of ...", "(Filename: ...)", "[0x...]", "[Ref ...] Duplicate stacktrace"
// and Unity's "Namespace.Type:Method (args)".
const TRACE = /^\s*(at |---|\(Filename:|\[0x|\[Ref |\(wrapper|- )|^[\w.`<>+|,\[\] ]+:[\w.`<>|]+ ?\(.*\)\s*$/
// Whole-word null, so "PublicKeyToken=null" and "System.Nullable" in assembly and method listings don't count.
const PROBLEM = /exception|error|could not|couldn't|failed|failure|missing|not found|invalid|(?<!=)\bnull\b|conflict|duplicate/i
// Collapse the parts of a message that differ between otherwise identical lines.
const normalize = (s: string) => s.replace(/\b0x[0-9a-f]+|\b(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/gi, '0x_').replace(/\d+(\.\d+)?/g, '#').trim()

/**
 * The problem lines of a Player.log, deduplicated, most frequent first. RimWorld prints a
 * stack trace under every message, so frames are skipped (after stripping any 1.7 Waylith
 * prefix). Lines matching an owner incident's signature are tagged with its id.
 */
export function readPlayerLog(path = resolvePlayerLog(), incidents: Incident[] = [], limit = 60) {
  const seen = new Map<string, LogEntry>()
  let total = 0
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  for (const rawLine of raw.split(/\r?\n/)) {
    const match = WAYLITH_PREFIX.exec(rawLine)
    const level = match?.[1]
    const line = match ? rawLine.slice(match[0].length) : rawLine
    if (!line.trim() || TRACE.test(line)) continue
    const isErrorLevel = level === 'ERROR' || level === 'FATAL'
    if (!isErrorLevel && !PROBLEM.test(line)) continue
    total++
    const key = normalize(line)
    const entry = seen.get(key)
    if (entry) {
      entry.count++
      continue
    }
    const incident = incidents.find((i) => i.signature && line.includes(i.signature))
    seen.set(key, {message: line.slice(0, 400), count: 1, ...(incident && {incident: incident._id})})
  }
  const entries = [...seen.values()].sort((a, b) => b.count - a.count)
  return {problemLines: total, distinct: entries.length, entries: entries.slice(0, limit)}
}
