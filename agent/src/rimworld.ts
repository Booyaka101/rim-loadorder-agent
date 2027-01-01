import {existsSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join, posix, win32} from 'node:path'
import {XMLBuilder, XMLParser} from 'fast-xml-parser'
import type {Incident} from './content.ts'

export const RIMWORLD_APP_ID = '294100'

export interface PathOptions {
  platform?: NodeJS.Platform
  home?: string
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
  steamLibraries?: string[]
}

interface VdfLibrary {
  path: string
  apps: string[]
}

export function pathModuleFor(platform: NodeJS.Platform = process.platform): typeof posix | typeof win32 {
  return platform === 'win32' ? win32 : posix
}

export function resolveHome(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home?: string): string {
  if (home !== undefined) return home
  if (platform === 'win32') return env.USERPROFILE || env.UserProfile || homedir()
  return env.HOME || homedir()
}

function normalizeLibKey(raw: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const slashed = raw.replaceAll('/', '\\')
    const trimmed = slashed.replace(/\\+$/, (m, offset: number) => (offset === 2 && slashed[1] === ':' ? '\\' : ''))
    return trimmed.toLowerCase()
  }
  return raw.replace(/\/+$/, '') || '/'
}

function tokenizeVdf(text: string): string[] {
  const tokens: string[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '{' || ch === '}') {
      tokens.push(ch)
      i++
      continue
    }
    if (ch === '"') {
      i++
      let value = ''
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          i++
          value += text[i]
        } else {
          value += text[i]
        }
        i++
      }
      i++
      tokens.push(value)
      continue
    }
    let value = ''
    while (i < text.length && !/[\s{}"]/.test(text[i])) value += text[i++]
    tokens.push(value)
  }
  return tokens
}

/** Parse Steam libraryfolders.vdf entries in both modern (nested object) and legacy (numeric string) formats. */
export function parseLibraryFoldersVdf(text: string): VdfLibrary[] {
  const tokens = tokenizeVdf(text.replace(/^\uFEFF/, ''))
  const libs: VdfLibrary[] = []
  const stack: string[] = []
  let current: VdfLibrary | null = null
  let pendingKey: string | null = null

  for (const tok of tokens) {
    if (tok === '{') {
      stack.push(pendingKey ?? '')
      if (stack.length === 2 && /^\d+$/.test(stack[1])) current = {path: '', apps: []}
      pendingKey = null
      continue
    }
    if (tok === '}') {
      if (stack.length === 2 && current?.path) libs.push(current)
      if (stack.length === 2) current = null
      stack.pop()
      pendingKey = null
      continue
    }
    if (pendingKey === null) {
      pendingKey = tok
      continue
    }
    if (stack.length === 1 && /^\d+$/.test(pendingKey)) {
      libs.push({path: tok, apps: []})
    } else if (stack.length === 2 && current && pendingKey.toLowerCase() === 'path') {
      current.path = tok
    } else if (stack.length === 3 && current && stack[2].toLowerCase() === 'apps') {
      current.apps.push(pendingKey)
    }
    pendingKey = null
  }
  return libs
}

export function steamRootCandidates(options: PathOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const p = pathModuleFor(platform)
  const env = options.env ?? process.env
  const home = resolveHome(platform, env, options.home)

  if (platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] ?? env['PROGRAMFILES(X86)']
    const pf = env.ProgramFiles ?? env.PROGRAMFILES
    if (pf86 || pf) {
      return [...new Set([pf86 && p.join(pf86, 'Steam'), pf && p.join(pf, 'Steam')].filter((v): v is string => Boolean(v)))]
    }
    return ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']
  }
  if (platform === 'darwin') {
    return [p.join(home, 'Library', 'Application Support', 'Steam')]
  }
  return [...new Set([
    p.join(home, '.local', 'share', 'Steam'),
    p.join(home, '.steam', 'steam'),
    p.join(home, '.steam', 'root'),
    p.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
    p.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.steam', 'steam'),
  ])]
}

/** Discover Steam library paths across OS roots and libraryfolders.vdf, prioritizing RimWorld (294100). */
export function discoverSteamLibraries(options: PathOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const p = pathModuleFor(platform)
  const exists = options.exists ?? existsSync
  const found = new Map<string, {path: string; hasRimWorld: boolean}>()

  const record = (rawPath: string, hasRimWorld: boolean) => {
    const cleaned = rawPath.trim()
    if (!cleaned) return
    const key = normalizeLibKey(cleaned, platform)
    const existing = found.get(key)
    if (existing) {
      existing.hasRimWorld = existing.hasRimWorld || hasRimWorld
      return
    }
    found.set(key, {path: cleaned, hasRimWorld})
  }

  for (const root of steamRootCandidates(options)) {
    if (exists(p.join(root, 'steamapps'))) record(root, false)
    for (const vdfRel of [p.join('steamapps', 'libraryfolders.vdf'), p.join('config', 'libraryfolders.vdf')]) {
      const vdfPath = p.join(root, vdfRel)
      if (!exists(vdfPath)) continue
      try {
        for (const lib of parseLibraryFoldersVdf(readFileSync(vdfPath, 'utf8'))) {
          record(lib.path, lib.apps.includes(RIMWORLD_APP_ID))
        }
      } catch {
        // Ignore unreadable or virtual libraryfolders.vdf entries.
      }
    }
  }

  const all = [...found.values()]
  return [...all.filter((l) => l.hasRimWorld), ...all.filter((l) => !l.hasRimWorld)].map((l) => l.path)
}

/** Resolve RimWorld's config directory across Windows, macOS, and Linux/Steam Deck (including Proton). */
export function resolveConfigDir(options: PathOptions = {}): string {
  const platform = options.platform ?? process.platform
  const p = pathModuleFor(platform)
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const override = env.RIMWORLD_CONFIG_DIR?.trim()
  if (override) return override

  const home = resolveHome(platform, env, options.home)
  if (platform === 'win32') {
    return p.join(home, 'AppData', 'LocalLow', 'Ludeon Studios', 'RimWorld by Ludeon Studios')
  }

  const candidates = platform === 'darwin'
    ? [
        p.join(home, 'Library', 'Application Support', 'RimWorld'),
        p.join(home, 'Library', 'Application Support', 'Ludeon Studios', 'RimWorld by Ludeon Studios'),
      ]
    : [
        p.join(home, '.config', 'unity3d', 'Ludeon Studios', 'RimWorld by Ludeon Studios'),
        p.join(home, '.config', 'RimWorld'),
        ...(options.steamLibraries ?? discoverSteamLibraries({...options, platform, env, exists, home})).map((lib) =>
          p.join(
            lib,
            'steamapps',
            'compatdata',
            RIMWORLD_APP_ID,
            'pfx',
            'drive_c',
            'users',
            'steamuser',
            'AppData',
            'LocalLow',
            'Ludeon Studios',
            'RimWorld by Ludeon Studios',
          ),
        ),
      ]

  return (
    candidates.find((dir) => exists(p.join(dir, 'Config', 'ModsConfig.xml')))
    ?? candidates.find((dir) => exists(dir))
    ?? candidates[0]
  )
}

/** Resolve the default ModsConfig.xml path for the active platform. */
export function resolveModsConfig(options: PathOptions = {}): string {
  return pathModuleFor(options.platform).join(resolveConfigDir(options), 'Config', 'ModsConfig.xml')
}

export const CONFIG_DIR = resolveConfigDir()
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

function safeMtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** Locate RimWorld's Player.log across 1.6 (Player.log), 1.7 Waylith (Logs/Player.log), and macOS Unity Logs. */
export function resolvePlayerLog(gameVersion?: string, configDir?: string, options?: PathOptions): string {
  const opts = options ?? {}
  const platform = opts.platform ?? process.platform
  const p = configDir !== undefined && opts.platform === undefined ? {join} : pathModuleFor(platform)
  const exists = opts.exists ?? existsSync
  const dir = configDir ?? resolveConfigDir(opts)
  const log16 = p.join(dir, 'Player.log')
  const log17 = p.join(dir, 'Logs', 'Player.log')
  const has16 = exists(log16)
  const has17 = exists(log17)
  const parsed = parseMajorMinor(gameVersion)
  if (parsed) {
    const is17 = parsed[0] > 1 || (parsed[0] === 1 && parsed[1] >= 7)
    if (is17 && has17) return log17
    if (!is17 && has16) return log16
  }

  const candidates: string[] = []
  if (has17) candidates.push(log17)
  if (has16) candidates.push(log16)
  if (platform === 'darwin') {
    const home = resolveHome(platform, opts.env ?? process.env, opts.home)
    const macLog = p.join(home, 'Library', 'Logs', 'Ludeon Studios', 'RimWorld by Ludeon Studios', 'Player.log')
    if (exists(macLog)) candidates.push(macLog)
  }

  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) {
    let best = candidates[0]
    let bestMs = safeMtimeMs(best)
    for (const candidate of candidates.slice(1)) {
      const ms = safeMtimeMs(candidate)
      if (ms > bestMs) {
        best = candidate
        bestMs = ms
      }
    }
    return best
  }
  return log16
}

/** Active mods from a ModsConfig.xml, top to bottom, lowercased the way the game compares them. */
export function readModList(path = resolveModsConfig()): {version: string; order: string[]} {
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  const data = parser.parse(raw).ModsConfigData ?? {}
  const list = Array.isArray(data.activeMods?.li) ? data.activeMods.li : []
  return {
    version: data.version ? String(data.version).trim() : '',
    order: list.map((id: unknown) => String(id).trim().toLowerCase()).filter(Boolean),
  }
}

/** Write `order` as a ModsConfig.xml, keeping the version and expansions of `template`. Refuses to overwrite. */
export function writeModList(order: string[], path: string, template = resolveModsConfig()) {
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
