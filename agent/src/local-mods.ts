import {existsSync, readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {XMLParser} from 'fast-xml-parser'
import {GAME_VERSION} from './check.ts'
import {emptyContent, fetchContent, type Content, type Dependency, type Incident, type Mod, type Rule} from './content.ts'
import {shortVersion} from './rimworld.ts'

export interface LocalSourceOptions {
  gameDir?: string
  workshopDir?: string
  modsDirs?: string[]
  communityRulesPath?: string
  offline?: boolean
}

const OFFICIAL_TITLES: Record<string, string> = {
  'ludeon.rimworld': 'Core',
  'ludeon.rimworld.royalty': 'Royalty',
  'ludeon.rimworld.ideology': 'Ideology',
  'ludeon.rimworld.biotech': 'Biotech',
  'ludeon.rimworld.anomaly': 'Anomaly',
  'ludeon.rimworld.odyssey': 'Odyssey',
}

const xmlParser = new XMLParser({
  parseTagValue: false,
  isArray: (name) => name.toLowerCase() === 'li',
})

const BARE_AMP = /&(?!(?:[a-zA-Z][\w.-]*|#\d+|#x[0-9a-fA-F]+);)/g

function sanitizeXml(raw: string): string {
  const stripped = raw.replace(/^\uFEFF/, '')
  return stripped
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g)
    .map((part) => (part.startsWith('<![CDATA[') ? part : part.replace(BARE_AMP, '&amp;')))
    .join('')
}

function findKey(obj: unknown, name: string): {found: true; value: unknown} | {found: false} {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {found: false}
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (key.toLowerCase() === target) return {found: true, value}
  }
  return {found: false}
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim()
  if (value && typeof value === 'object' && '#text' in (value as Record<string, unknown>)) {
    return textOf((value as Record<string, unknown>)['#text'])
  }
  return ''
}

function liNodes(container: unknown): unknown[] {
  const hit = findKey(container, 'li')
  if (!hit.found) return []
  return Array.isArray(hit.value) ? hit.value : [hit.value]
}

function liTexts(container: unknown): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of liNodes(container)) {
    const text = textOf(item)
    if (text && !seen.has(text)) {
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

function forVersion(root: unknown, tag: string, version: string): {found: true; value: unknown} | {found: false} {
  const holder = findKey(root, `${tag}ByVersion`)
  if (!holder.found) return {found: false}
  return findKey(holder.value, `v${version}`)
}

/** Resolve an id list with RimWorld's *ByVersion override semantics (empty <vX.Y /> overrides unversioned). */
function versionedIds(root: unknown, tag: string, version: string): string[] {
  const versioned = forVersion(root, tag, version)
  const container = versioned.found ? versioned.value : findKey(root, tag).found ? (findKey(root, tag) as {found: true; value: unknown}).value : undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of liTexts(container)) {
    const id = raw.toLowerCase()
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function uniqueIds(...lists: string[][]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    for (const id of list) {
      if (!seen.has(id)) {
        seen.add(id)
        out.push(id)
      }
    }
  }
  return out
}

function parseDependencies(root: unknown, version: string): Dependency[] {
  const versioned = forVersion(root, 'modDependencies', version)
  const fallback = findKey(root, 'modDependencies')
  const container = versioned.found ? versioned.value : fallback.found ? fallback.value : undefined
  const byId = new Map<string, Dependency>()
  for (const item of liNodes(container)) {
    const pidHit = findKey(item, 'packageId')
    const packageId = pidHit.found ? textOf(pidHit.value).toLowerCase() : ''
    if (!packageId) continue
    const nameHit = findKey(item, 'displayName')
    const displayName = (nameHit.found ? textOf(nameHit.value) : '') || null
    const altHit = findKey(item, 'alternativePackageIds')
    const alts = altHit.found ? uniqueIds(liTexts(altHit.value).map((s) => s.toLowerCase())) : []

    const existing = byId.get(packageId)
    if (existing) {
      if (!existing.displayName && displayName) existing.displayName = displayName
      if (alts.length) existing.alternativePackageIds = uniqueIds(existing.alternativePackageIds ?? [], alts)
      continue
    }
    byId.set(packageId, {
      packageId,
      displayName,
      ...(alts.length ? {alternativePackageIds: alts} : {}),
    })
  }
  return [...byId.values()]
}

/** Parse a RimWorld About/About.xml into a Mod document for `gameVersion`. */
export function parseAboutXml(xml: string, gameVersion = GAME_VERSION, official = false): Mod | null {
  let parsed: unknown
  try {
    parsed = xmlParser.parse(sanitizeXml(xml))
  } catch {
    return null
  }
  const rootHit = findKey(parsed, 'ModMetaData')
  if (!rootHit.found || !rootHit.value || typeof rootHit.value !== 'object') return null
  const root = rootHit.value
  const version = shortVersion(gameVersion) || GAME_VERSION

  const pidHit = findKey(root, 'packageId')
  const packageId = pidHit.found ? textOf(pidHit.value).toLowerCase() : ''
  if (!packageId) return null

  const nameHit = findKey(root, 'name')
  const title = (nameHit.found ? textOf(nameHit.value) : '') || packageId
  const versionsHit = findKey(root, 'supportedVersions')
  const supportedVersions = versionsHit.found ? liTexts(versionsHit.value) : []

  return {
    packageId,
    title,
    supportedVersions,
    kind: official || packageId.startsWith('ludeon.') ? 'official' : 'content',
    dependencies: parseDependencies(root, version),
    loadAfter: uniqueIds(versionedIds(root, 'loadAfter', version), versionedIds(root, 'forceLoadAfter', version)),
    loadBefore: uniqueIds(versionedIds(root, 'loadBefore', version), versionedIds(root, 'forceLoadBefore', version)),
    incompatibleWith: versionedIds(root, 'incompatibleWith', version),
    supersededBy: null,
  }
}

/** Scan a directory containing mod folders (or a single mod folder) for About/About.xml files. */
export function scanModsDir(dir: string, gameVersion = GAME_VERSION, official = false): Mod[] {
  if (!existsSync(dir)) return []
  const found: Mod[] = []
  const direct = join(dir, 'About', 'About.xml')
  if (existsSync(direct)) {
    const mod = parseAboutXml(readFileSync(direct, 'utf8'), gameVersion, official)
    if (mod) found.push(mod)
  }
  const entries = readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const about = join(dir, entry.name, 'About', 'About.xml')
    if (!existsSync(about)) continue
    const mod = parseAboutXml(readFileSync(about, 'utf8'), gameVersion, official)
    if (mod) found.push(mod)
  }
  return found
}

function asStrings(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value]
  return list.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
}

const slug = (id: string) => id.replace(/[^a-z0-9_-]/g, '-')

/** Parse a RimSort communityRules.json file using the rules[subject] schema. */
export function loadCommunityRules(path: string, activeIds?: Set<string>): Rule[] {
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  const parsed = JSON.parse(raw) as {rules?: Record<string, Record<string, unknown>>}
  const rules = parsed.rules ?? {}
  const out: Rule[] = []

  for (const [rawSubject, body] of Object.entries(rules)) {
    if (!body || typeof body !== 'object') continue
    const subject = rawSubject.toLowerCase()
    if (activeIds && !activeIds.has(subject)) continue

    for (const relation of ['loadAfter', 'loadBefore', 'incompatibleWith'] as const) {
      const entries = body[relation]
      if (!entries || typeof entries !== 'object') continue
      for (const [rawTarget, rawMeta] of Object.entries(entries as Record<string, unknown>)) {
        const target = rawTarget.toLowerCase()
        const meta = rawMeta && typeof rawMeta === 'object' ? (rawMeta as Record<string, unknown>) : {}
        const note = asStrings(meta.comment).join('; ') || null
        out.push({
          _id: `rule-${slug(subject)}-${relation}-${slug(target)}`.slice(0, 120),
          relation,
          subject,
          target,
          note,
        })
      }
    }

    for (const relation of ['loadTop', 'loadBottom'] as const) {
      const entry = body[relation]
      if (entry && typeof entry === 'object' && (entry as Record<string, unknown>).value) {
        const note = asStrings((entry as Record<string, unknown>).comment).join('; ') || null
        out.push({
          _id: `rule-${slug(subject)}-${relation}`,
          relation,
          subject,
          target: null,
          note,
        })
      }
    }
  }
  return out
}

/**
 * Merge local About.xml / communityRules.json content onto a Sanity snapshot.
 * Local mods fill in unknown mods and supply authoritative local About.xml fields
 * (including supportedVersions and version-scoped edges), while preserving curated
 * metadata like kind and supersededBy from the base snapshot.
 */
export function mergeContent(base: Content, local: Partial<Content>): Content {
  const mods = new Map<string, Mod>()
  for (const m of base.mods) mods.set(m.packageId.toLowerCase(), m)
  for (const m of local.mods ?? []) {
    const id = m.packageId.toLowerCase()
    const existing = mods.get(id)
    if (!existing) {
      mods.set(id, {...m, packageId: id})
      continue
    }
    mods.set(id, {
      ...existing,
      ...m,
      packageId: id,
      title: m.title || existing.title,
      supportedVersions: m.supportedVersions ?? existing.supportedVersions,
      kind: m.kind === 'official' ? 'official' : (existing.kind ?? m.kind),
      dependencies: m.dependencies ?? existing.dependencies,
      loadAfter: m.loadAfter ?? existing.loadAfter,
      loadBefore: m.loadBefore ?? existing.loadBefore,
      incompatibleWith: m.incompatibleWith ?? existing.incompatibleWith,
      supersededBy: m.supersededBy ?? existing.supersededBy,
    })
  }

  const rules = new Map<string, Rule>()
  const ruleKey = (r: Rule) => `${r.subject.toLowerCase()}|${r.relation}|${(r.target ?? '').toLowerCase()}`
  for (const r of base.rules) rules.set(ruleKey(r), r)
  for (const r of local.rules ?? []) {
    const key = ruleKey(r)
    const existing = rules.get(key)
    if (!existing || (!existing.note && r.note)) rules.set(key, r)
  }

  const incidents = new Map<string, Incident>()
  for (const i of base.incidents) incidents.set(i._id, i)
  for (const i of local.incidents ?? []) if (!incidents.has(i._id)) incidents.set(i._id, i)

  const disabled = new Map<string, {packageId: string; reason: string}>()
  for (const d of base.disabled) disabled.set(d.packageId.toLowerCase(), d)
  for (const d of local.disabled ?? []) {
    const id = d.packageId.toLowerCase()
    if (!disabled.has(id)) disabled.set(id, d)
  }

  return {
    mods: [...mods.values()],
    rules: [...rules.values()],
    incidents: [...incidents.values()],
    disabled: [...disabled.values()],
  }
}

/** Load local mods and community rules from CLI options or RIMWORLD_DIR / WORKSHOP_DIR / COMMUNITY_RULES env vars. */
export function loadLocalContent(
  gameVersion = GAME_VERSION,
  options: LocalSourceOptions = {},
  activeIds?: Set<string>,
  env: NodeJS.ProcessEnv = process.env,
): Pick<Content, 'mods' | 'rules'> {
  const version = shortVersion(gameVersion) || GAME_VERSION
  const gameDir = options.gameDir ?? env.RIMWORLD_DIR
  const workshopDir = options.workshopDir ?? env.WORKSHOP_DIR
  const modsDirs = options.modsDirs ?? []

  // Installed Mods/ and explicit --mods-dir entries override workshop copies; Data/ holds official modules.
  const scanOrder: {dir: string; official: boolean}[] = []
  if (workshopDir) scanOrder.push({dir: workshopDir, official: false})
  if (gameDir) scanOrder.push({dir: join(gameDir, 'Mods'), official: false})
  for (const dir of modsDirs) scanOrder.push({dir, official: false})
  if (gameDir) scanOrder.push({dir: join(gameDir, 'Data'), official: true})

  const mods = new Map<string, Mod>()
  for (const {dir, official} of scanOrder) {
    for (const mod of scanModsDir(dir, version, official)) mods.set(mod.packageId, mod)
  }

  let rules: Rule[] = []
  if (options.communityRulesPath) {
    rules = loadCommunityRules(options.communityRulesPath, activeIds)
  } else if (env.COMMUNITY_RULES && existsSync(env.COMMUNITY_RULES)) {
    rules = loadCommunityRules(env.COMMUNITY_RULES, activeIds)
  }

  return {mods: [...mods.values()], rules}
}

function officialStub(id: string, version: string): Mod {
  return {
    packageId: id,
    title: OFFICIAL_TITLES[id] ?? id,
    supportedVersions: [version],
    kind: 'official',
    dependencies: id === 'ludeon.rimworld' ? [] : [{packageId: 'ludeon.rimworld', displayName: 'Core'}],
    loadAfter: id === 'ludeon.rimworld' ? [] : ['ludeon.rimworld'],
    loadBefore: [],
    incompatibleWith: [],
    supersededBy: null,
  }
}

/** Resolve Sanity + local mod/rule content for a load order, skipping Sanity when `offline` is set. */
export async function loadContent(
  order: string[],
  gameVersion: string,
  options: LocalSourceOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<Content> {
  const version = shortVersion(gameVersion) || GAME_VERSION
  const activeIds = new Set(order.map((id) => id.toLowerCase()))
  const base = options.offline ? emptyContent() : await fetchContent(order)
  const local = loadLocalContent(version, options, activeIds, env)
  const merged = local.mods.length || local.rules.length ? mergeContent(base, local) : base

  const present = new Set(merged.mods.map((m) => m.packageId.toLowerCase()))
  const officialMissing = [...activeIds].filter((id) => id.startsWith('ludeon.') && !present.has(id))
  if (!officialMissing.length) return merged
  return {
    ...merged,
    mods: [...merged.mods, ...officialMissing.map((id) => officialStub(id, version))],
  }
}
