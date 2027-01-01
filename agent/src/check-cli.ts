// Run the deterministic checker without the agent:
// npm run check -- [--offline] [--no-autodiscover] [--game dir] [--workshop dir] [--mods-dir dir ...] [--community-rules file] [ModsConfig.xml]
import {parseArgs} from 'node:util'
import {checkLoadOrder, GAME_VERSION, proposeOrder} from './check.ts'
import {loadContent, LOCAL_CLI_OPTIONS, localOptionsFromArgs} from './local-mods.ts'
import {readModList, resolveModsConfig, shortVersion} from './rimworld.ts'

const {values, positionals} = parseArgs({allowPositionals: true, options: LOCAL_CLI_OPTIONS})

const {version, order} = readModList(positionals[0] ?? resolveModsConfig())
const gameVersion = shortVersion(version) || GAME_VERSION
const content = await loadContent(order, gameVersion, localOptionsFromArgs(values))
const report = checkLoadOrder(order, content, gameVersion)
for (const f of report.findings) console.log(`${f.kind.padEnd(18)} ${f.source.padEnd(17)} ${f.detail}${f.note ? `  [${f.note}]` : ''}`)
console.log(`\ngameVersion ${report.gameVersion} | ${report.checked} mods, ${report.findings.length} findings, ${report.incidents.length} owner incidents touch this list`)
const proposal = proposeOrder(order, content)
console.log(`proposed order moves ${proposal.moved.length}: ${proposal.moved.join(', ')}`)
if (proposal.ignored.length) console.log(`ignored to break cycles: ${JSON.stringify(proposal.ignored)}`)
