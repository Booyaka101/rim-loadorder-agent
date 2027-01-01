import type {Content, Source} from './content.ts'
import {shortVersion} from './rimworld.ts'

export const GAME_VERSION = '1.6'

export type FindingKind =
  | 'missing-dependency'
  | 'order'
  | 'contradiction'
  | 'incompatible'
  | 'load-top'
  | 'load-bottom'
  | 'not-for-version'
  | 'owner-disabled'
  | 'unknown-mod'

export interface Finding {
  kind: FindingKind
  mod: string
  other?: string
  source: Source
  detail: string
  note?: string
}

/** `before` must load ahead of `after`, as claimed by `source`. */
export interface Edge {
  before: string
  after: string
  source: Exclude<Source, 'owner'>
  note?: string
}

export interface Report {
  gameVersion: string
  checked: number
  findings: Finding[]
  incidents: {id: string; title: string; verdict: string}[]
}

const isOfficial = (id: string) => id.toLowerCase().startsWith('ludeon.')

export function orderEdges(content: Content, active?: Set<string>): Edge[] {
  const edges: Edge[] = []
  const seen = new Map<string, Edge>()
  const add = (edge: Edge) => {
    const key = `${edge.before}>${edge.after}|${edge.source}`
    const existing = seen.get(key)
    if (existing) {
      if (!existing.note && edge.note) existing.note = edge.note
      return
    }
    seen.set(key, edge)
    edges.push(edge)
  }

  for (const m of content.mods) {
    const id = m.packageId.toLowerCase()
    for (const d of m.dependencies ?? []) {
      const primary = d.packageId.toLowerCase()
      if (!active || active.has(primary)) {
        add({before: primary, after: id, source: 'author'})
      } else {
        const alt = (d.alternativePackageIds ?? []).map((a) => a.toLowerCase()).find((a) => active.has(a))
        if (alt) add({before: alt, after: id, source: 'author'})
      }
    }
    for (const t of m.loadAfter ?? []) add({before: t.toLowerCase(), after: id, source: 'author'})
    for (const t of m.loadBefore ?? []) add({before: id, after: t.toLowerCase(), source: 'author'})
  }
  for (const r of content.rules) {
    if (!r.target) continue
    const note = r.note ?? undefined
    const subject = r.subject.toLowerCase()
    const target = r.target.toLowerCase()
    if (r.relation === 'loadAfter') add({before: target, after: subject, source: 'rimsort-community', note})
    if (r.relation === 'loadBefore') add({before: subject, after: target, source: 'rimsort-community', note})
  }
  return edges
}

function edgeFinding(e: Edge, name: (id: string) => string): Finding {
  return {
    kind: 'order',
    mod: e.after,
    other: e.before,
    source: e.source,
    detail: `${name(e.after)} should load after ${name(e.before)}, but loads before it`,
    ...(e.note && {note: e.note}),
  }
}

/** Check a load order against everything the dataset knows. Pure: no I/O. */
export function checkLoadOrder(order: string[], content: Content, gameVersion = GAME_VERSION): Report {
  const version = shortVersion(gameVersion) || GAME_VERSION
  const normalized = order.map((id) => id.toLowerCase())
  const pos = new Map(normalized.map((id, i) => [id, i]))
  const active = (id: string) => pos.has(id.toLowerCase())
  const mods = new Map(content.mods.map((m) => [m.packageId.toLowerCase(), m]))
  const name = (id: string) => (mods.has(id) ? `${mods.get(id)!.title} (${id})` : id)
  const findings: Finding[] = []

  for (const id of normalized) {
    const m = mods.get(id)
    if (!m) {
      findings.push({kind: 'unknown-mod', mod: id, source: 'owner', detail: `${id} is not in the dataset, so nothing about it can be checked`})
      continue
    }
    for (const d of m.dependencies ?? []) {
      const depId = d.packageId.toLowerCase()
      const satisfied = active(depId) || (d.alternativePackageIds ?? []).some(active)
      if (!satisfied) {
        findings.push({kind: 'missing-dependency', mod: id, other: depId, source: 'author',
          detail: `${m.title} requires ${d.displayName ?? depId} (${depId}), which is not active`})
      }
    }
    if (!isOfficial(id) && m.supportedVersions && !m.supportedVersions.includes(version)) {
      const f: Finding = {kind: 'not-for-version', mod: id, source: 'author',
        detail: `${m.title} declares ${m.supportedVersions.join(', ') || 'no versions'}, not ${version}`}
      if (m.supersededBy) f.note = `replace with ${m.supersededBy.title} (${m.supersededBy.packageId})`
      findings.push(f)
    }
  }

  const activeSet = new Set(normalized)
  const edges = orderEdges(content, activeSet).filter((e) => activeSet.has(e.before) && activeSet.has(e.after))
  const claimed = new Map<string, Edge>()
  for (const e of edges) claimed.set(`${e.before}>${e.after}`, e)
  const reported = new Set<string>()
  for (const e of edges) {
    const key = `${e.before}>${e.after}`
    const reverse = claimed.get(`${e.after}>${e.before}`)
    if (reverse && reverse.source !== e.source) {
      const pair = [e.before, e.after].sort().join('|')
      if (!reported.has(pair)) {
        reported.add(pair)
        findings.push({kind: 'contradiction', mod: e.after, other: e.before, source: e.source,
          detail: `${e.source} says ${name(e.after)} loads after ${name(e.before)}; ${reverse.source} says the opposite`,
          ...(e.note && {note: e.note})})
      }
      continue
    }
    if (pos.get(e.before)! > pos.get(e.after)! && !reported.has(key)) {
      reported.add(key)
      findings.push(edgeFinding(e, name))
    }
  }

  const incompatible = new Map<string, Source>()
  for (const m of content.mods) {
    const id = m.packageId.toLowerCase()
    for (const t of m.incompatibleWith ?? []) incompatible.set(`${id}|${t.toLowerCase()}`, 'author')
  }
  for (const r of content.rules) {
    if (r.relation === 'incompatibleWith' && r.target) {
      incompatible.set(`${r.subject.toLowerCase()}|${r.target.toLowerCase()}`, 'rimsort-community')
    }
  }
  for (const [pair, source] of incompatible) {
    const [a, b] = pair.split('|')
    if (active(a) && active(b) && !(b < a && incompatible.has(`${b}|${a}`))) {
      findings.push({kind: 'incompatible', mod: a, other: b, source, detail: `${name(a)} is marked incompatible with ${name(b)} and both are active`})
    }
  }

  const {top, bottom, aboveGame, ordinary} = placementContext(normalized, edges, content)
  const firstOrdinary = ordinary.length ? pos.get(ordinary[0])! : Infinity
  const lastOrdinary = ordinary.length ? pos.get(ordinary.at(-1)!)! : -Infinity
  for (const id of top) {
    if (active(id) && pos.get(id)! > firstOrdinary) {
      findings.push({kind: 'load-top', mod: id, source: 'rimsort-community', detail: `${name(id)} should load at the top, but ${name(ordinary[0])} comes before it`})
    }
  }
  for (const id of bottom) {
    if (active(id) && pos.get(id)! < lastOrdinary) {
      findings.push({kind: 'load-bottom', mod: id, source: 'rimsort-community', detail: `${name(id)} should load at the bottom, but ${name(ordinary.at(-1)!)} comes after it`})
    }
  }

  for (const d of content.disabled) {
    const id = d.packageId.toLowerCase()
    if (active(id)) {
      findings.push({kind: 'owner-disabled', mod: id, source: 'owner', detail: `the owner disabled ${name(id)} on this list: ${d.reason}`})
    }
  }

  const incidents = content.incidents
    .filter((i) => i.mods?.some(active))
    .map((i) => ({id: i._id, title: i.title, verdict: i.verdict}))

  return {gameVersion: version, checked: normalized.length, findings, incidents}
}

function placementRules(content: Content) {
  const top = new Set<string>()
  const bottom = new Set<string>()
  for (const r of content.rules) {
    const id = r.subject.toLowerCase()
    if (r.relation === 'loadTop') top.add(id)
    if (r.relation === 'loadBottom') bottom.add(id)
  }
  return {top, bottom}
}

function placementContext(order: string[], edges: Edge[], content: Content) {
  const {top, bottom} = placementRules(content)
  // A mod that must load before the game itself (Harmony, Prepatcher) is above any load-top rule.
  const aboveGame = new Set(edges.filter((e) => isOfficial(e.after)).map((e) => e.before))
  const ordinary = order.filter((id) => !isOfficial(id) && !aboveGame.has(id) && !top.has(id) && !bottom.has(id))
  return {top, bottom, aboveGame, ordinary}
}

function applyPlacement(order: string[], edges: Edge[], content: Content): string[] {
  const initialPos = new Map(order.map((id, i) => [id, i]))
  const satisfied = edges.filter((e) => initialPos.get(e.before)! < initialPos.get(e.after)!)
  const {top, bottom, aboveGame, ordinary} = placementContext(order, edges, content)
  if (!ordinary.length) return order

  const firstOrdinary = ordinary[0]
  const lastOrdinary = ordinary.at(-1)!
  const respectsEdges = (candidate: string[]) => {
    const pos = new Map(candidate.map((id, i) => [id, i]))
    return satisfied.every((e) => pos.get(e.before)! < pos.get(e.after)!)
  }

  let current = order
  const topCandidates = current.filter((id) => top.has(id) && !bottom.has(id) && !isOfficial(id) && !aboveGame.has(id))
  for (const id of topCandidates) {
    const pos = new Map(current.map((x, i) => [x, i]))
    const anchorIdx = pos.get(firstOrdinary)!
    const lastFixed = current.reduce((acc, x, i) => (isOfficial(x) || aboveGame.has(x) ? i : acc), -1)
    if (pos.get(id)! <= anchorIdx || anchorIdx < lastFixed) continue
    const candidate = moveTo(current, id, firstOrdinary, 0)
    if (respectsEdges(candidate)) current = candidate
  }

  const bottomCandidates = [...current]
    .reverse()
    .filter((id) => bottom.has(id) && !top.has(id) && !isOfficial(id) && !aboveGame.has(id))
  for (const id of bottomCandidates) {
    const pos = new Map(current.map((x, i) => [x, i]))
    if (pos.get(id)! >= pos.get(lastOrdinary)!) continue
    const candidate = moveTo(current, id, lastOrdinary, 1)
    if (respectsEdges(candidate)) current = candidate
  }

  return current
}

export interface Proposal {
  order: string[]
  moved: string[]
  ignored: Edge[]
}

/**
 * Repair the order one violated claim at a time: either move the later mod up to just
 * before the earlier one, or move the earlier one down to just after it, whichever
 * leaves fewer violations. Claims no single move can fix are then settled by a stable
 * topological sort, run from the top and from the bottom, keeping whichever disturbs
 * the list less. Only claims inside a real cycle end up ignored. After order edges are
 * settled, load-top and load-bottom rules are applied without violating any satisfied
 * edge or pushing ordinary load-top mods above official/above-game mods.
 */
export function proposeOrder(order: string[], content: Content): Proposal {
  const normalized = order.map((id) => id.toLowerCase())
  const active = new Set(normalized)
  const edges = orderEdges(content, active).filter((e) => active.has(e.before) && active.has(e.after))
  const stuck: Edge[] = []
  const violated = (o: string[]) => {
    const pos = new Map(o.map((id, i) => [id, i]))
    return edges.filter((e) => !stuck.includes(e) && pos.get(e.before)! > pos.get(e.after)!)
  }
  let current = normalized
  for (let bad = violated(current); bad.length; ) {
    const e = bad[0]
    const candidates = isOfficial(e.after) && !isOfficial(e.before)
      ? [moveTo(current, e.before, e.after, 0), moveTo(current, e.after, e.before, 1)]
      : [moveTo(current, e.after, e.before, 1), moveTo(current, e.before, e.after, 0)]
    const best = candidates
      .map((o) => ({o, bad: violated(o)}))
      .sort((x, y) => x.bad.length - y.bad.length)[0]
    if (best.bad.length < bad.length) {
      current = best.o
      bad = best.bad
    } else {
      stuck.push(e)
      bad = violated(current)
    }
  }
  if (!stuck.length) {
    const placed = applyPlacement(current, edges, content)
    return {order: placed, moved: moved(normalized, placed), ignored: []}
  }
  const [best] = [stableSort(current, edges, false), stableSort(current, edges, true)]
    .map((r) => {
      const placed = applyPlacement(r.order, edges, content)
      return {order: placed, ignored: r.ignored, moved: moved(normalized, placed)}
    })
    .sort((x, y) => x.ignored.length - y.ignored.length || x.moved.length - y.moved.length)
  return best
}

/**
 * Topological sort that keeps the given order wherever the claims allow: from the top
 * it always places the earliest mod whose predecessors are placed; from the bottom, the
 * latest mod whose successors are. A cycle is broken at the next mod in that order.
 */
function stableSort(order: string[], edges: Edge[], fromBottom: boolean) {
  const seq = fromBottom ? [...order].reverse() : order
  const waitsOn = new Map<string, Edge[]>(seq.map((id) => [id, []]))
  for (const e of edges) waitsOn.get(fromBottom ? e.before : e.after)!.push(e)
  const other = (e: Edge) => (fromBottom ? e.after : e.before)
  const placed = new Set<string>()
  const result: string[] = []
  const ignored: Edge[] = []
  while (result.length < seq.length) {
    const next = seq.find((id) => !placed.has(id) && waitsOn.get(id)!.every((e) => placed.has(other(e))))
      ?? seq.find((id) => !placed.has(id))!
    ignored.push(...waitsOn.get(next)!.filter((e) => !placed.has(other(e))))
    placed.add(next)
    result.push(next)
  }
  return {order: fromBottom ? result.reverse() : result, ignored}
}

/** `order` with `id` moved next to `anchor`: just before it (offset 0) or just after (offset 1). */
function moveTo(order: string[], id: string, anchor: string, offset: 0 | 1) {
  const rest = order.filter((x) => x !== id)
  rest.splice(rest.indexOf(anchor) + offset, 0, id)
  return rest
}

/** The mods outside the longest common subsequence of the two orders: the ones that had to move. */
export function moved(before: string[], after: string[]): string[] {
  const n = before.length
  const m = after.length
  const lcs = Array.from({length: n + 1}, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const kept = new Set<string>()
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (before[i] === after[j]) {
      kept.add(before[i])
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++
    else j++
  }
  return after.filter((id) => !kept.has(id))
}
