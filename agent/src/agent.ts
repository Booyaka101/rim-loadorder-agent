import {createSdkMcpServer, query, tool, type Options} from '@anthropic-ai/claude-agent-sdk'
import {existsSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {z} from 'zod'
import {checkLoadOrder, GAME_VERSION, proposeOrder} from './check.ts'
import {fetchContent} from './content.ts'
import {loadContent, type LocalSourceOptions} from './local-mods.ts'
import {readModList, readPlayerLog, resolveModsConfig, resolvePlayerLog, shortVersion, writeModList} from './rimworld.ts'

const CONTEXT = 'https://api.sanity.io/v1/context/organizations'

const json = (value: unknown) => ({content: [{type: 'text' as const, text: JSON.stringify(value, null, 1)}]})

export interface Inputs extends LocalSourceOptions {
  list: string
  log?: string
}

function defaultLogPath(inputs: Inputs): string {
  if (inputs.log) return inputs.log
  const version = existsSync(inputs.list) ? readModList(inputs.list).version : undefined
  return resolvePlayerLog(version)
}

function localTools(inputs: Inputs) {
  const pathArg = (what: string) => z.string().optional().describe(`Path to ${what}; defaults to the player's own`)
  return createSdkMcpServer({
    name: 'rimworld',
    version: '1.1.0',
    tools: [
      tool('read_mod_list', "The player's active mods from ModsConfig.xml, in load order (index 0 loads first).",
        {path: pathArg('ModsConfig.xml')},
        async ({path}) => {
          const {version, order} = readModList(path ?? inputs.list)
          return json({gameVersion: shortVersion(version) || GAME_VERSION, rawVersion: version, count: order.length, order})
        }),
      tool('read_player_log',
        "Problem lines from the player's Player.log, deduplicated with counts, stack frames removed. Lines matching an owner incident's signature carry that incident's id.",
        {path: pathArg('Player.log')},
        async ({path}) => {
          const incidents = inputs.offline ? [] : (await fetchContent([])).incidents
          return json(readPlayerLog(path ?? defaultLogPath(inputs), incidents))
        }),
      tool('check_load_order',
        'Deterministic check of the mod list against Sanity and/or local About.xml and RimSort community rules: missing dependencies, order violations, author/community contradictions, incompatible pairs, load-top/bottom rules, mods not declared for the active RimWorld version (with replacements), mods the owner disabled. Each finding names its source. Also returns the smallest reorder that satisfies every order claim.',
        {path: pathArg('ModsConfig.xml')},
        async ({path}) => {
          const {version, order} = readModList(path ?? inputs.list)
          const gameVersion = shortVersion(version) || GAME_VERSION
          const content = await loadContent(order, gameVersion, inputs)
          const report = checkLoadOrder(order, content, gameVersion)
          const proposal = proposeOrder(order, content)
          const position = (id: string) => ({mod: id, from: order.indexOf(id), to: proposal.order.indexOf(id)})
          return json({...report, reorder: {moves: proposal.moved.map(position), ignoredClaims: proposal.ignored}})
        }),
      tool('write_proposed_order',
        'Write the reordered list from check_load_order to a new ModsConfig.xml the player can swap in. A relative path is written next to the mod list. Never overwrites an existing file.',
        {out: z.string().describe('Path for the new file'), path: pathArg('ModsConfig.xml')},
        async ({out, path}) => {
          const source = path ?? inputs.list
          const target = resolve(dirname(source), out)
          const {version, order} = readModList(source)
          const gameVersion = shortVersion(version) || GAME_VERSION
          const proposal = proposeOrder(order, await loadContent(order, gameVersion, inputs))
          writeModList(proposal.order, target, source)
          return json({written: target, moved: proposal.moved})
        }),
    ],
  })
}

const INTRO = `You help a RimWorld 1.6 / 1.7 (Waylith) player understand why their modded game throws errors and what to change.

You have three kinds of source, and they carry different authority:
- the mod author (About.xml: dependencies, load order, incompatibilities, supported versions),
- the RimSort community rules, which fill gaps the authors left,
- the owner's own incidents, observed while getting this exact list to load. For this list they outrank the other two.`

export type Server = 'rimworld' | 'rimworld-kb' | 'rimworld-data'
export const SERVERS: Server[] = ['rimworld', 'rimworld-kb', 'rimworld-data']

const TOOLS: Record<Server, string> = {
  'rimworld': 'read_mod_list, read_player_log, check_load_order, write_proposed_order. check_load_order is deterministic; trust its findings over your own reading of the list.',
  'rimworld-kb': 'the knowledge base. It explains why mods conflict and what fixed it before, and keeps both sides when sources disagree. Read the entries a finding or log line points you to.',
  'rimworld-data': 'the full dataset over GROQ, for exact facts about any mod (mod, rule, incident and modList documents).',
}

const EVIDENCE = `Work from evidence. Read the log and run the check before you explain anything. Tie each log line you discuss to a mod and a source. An incident explains a line only if the line carries its signature (read_player_log tags these) or names its mods; don't stretch one to cover a line that just mentions the same def. When sources disagree, say who claims what. If the data doesn't cover something, say so rather than guessing. Harmless noise (the owner's incidents mark some) should be named as harmless in one line, not investigated.`

const NO_TOOLS = `You have no tools in this session. Answer from what you know, and say so when you don't know.`

const ANSWER = `Answer plainly: what is wrong, why, and the smallest change that fixes it, most important first. Name mods by title and packageId.`

/** The system prompt for a session with `servers` connected; with none, the model answers from memory. */
export function systemPrompt(servers: Server[]) {
  const tools = servers.map((s) => `- ${s}: ${TOOLS[s]}`).join('\n')
  return [INTRO, ...(servers.length ? [`Tools:\n${tools}`, EVIDENCE] : [NO_TOOLS]), ANSWER].join('\n\n')
}

export function agentOptions(inputs: Inputs, model: string, servers = SERVERS): Options {
  const token = process.env.SANITY_CONTEXT_TOKEN
  const org = process.env.SANITY_ORG_ID
  const remote = (name: string) => {
    if (!token || !org) throw new Error('set SANITY_CONTEXT_TOKEN and SANITY_ORG_ID (see .env.example)')
    return {type: 'http' as const, url: `${CONTEXT}/${org}/mcp/${name}`, headers: {Authorization: `Bearer ${token}`}}
  }
  return {
    model,
    systemPrompt: systemPrompt(servers),
    mcpServers: Object.fromEntries(servers.map((s) => [s, s === 'rimworld' ? localTools(inputs) : remote(s)])),
    tools: [],
    allowedTools: servers.map((s) => `mcp__${s}`),
    permissionMode: 'dontAsk',
    settingSources: [],
    maxTurns: 40,
  }
}

export function ask(prompt: string, inputs: Inputs = {list: resolveModsConfig()}, model = 'claude-sonnet-5', servers = SERVERS) {
  return query({prompt, options: agentOptions(inputs, model, servers)})
}
