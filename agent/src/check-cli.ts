// Run the deterministic checker without the agent:
// npm run check -- [--offline] [--game dir] [--workshop dir] [--mods-dir dir ...] [--community-rules file] [ModsConfig.xml]
import {parseArgs} from 'node:util'
import {checkLoadOrder, GAME_VERSION, proposeOrder} from './check.ts'
import {loadContent, type LocalSourceOptions} from './local-mods.ts'
import {MODS_CONFIG, readModList, shortVersion} from './rimworld.ts'

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    game: {type: 'string'},
    workshop: {type: 'string'},
    'mods-dir': {type: 'string', multiple: true},
    'community-rules': {type: 'string'},
    offline: {type: 'boolean', default: false},
  },
})

const localOptions: LocalSourceOptions = {
  gameDir: values.game,
  workshopDir: values.workshop,
  modsDirs: values['mods-dir'],
  communityRulesPath: values['community-rules'],
  offline: values.offline,
}

const {version, order} = readModList(positionals[0] ?? MODS_CONFIG)
const gameVersion = shortVersion(version) || GAME_VERSION
const content = await loadContent(order, gameVersion, localOptions)
const report = checkLoadOrder(order, content, gameVersion)
for (const f of report.findings) console.log(`${f.kind.padEnd(18)} ${f.source.padEnd(17)} ${f.detail}${f.note ? `  [${f.note}]` : ''}`)
console.log(`\ngameVersion ${report.gameVersion} | ${report.checked} mods, ${report.findings.length} findings, ${report.incidents.length} owner incidents touch this list`)
const proposal = proposeOrder(order, content)
console.log(`proposed order moves ${proposal.moved.length}: ${proposal.moved.join(', ')}`)
if (proposal.ignored.length) console.log(`ignored to break cycles: ${JSON.stringify(proposal.ignored)}`)
