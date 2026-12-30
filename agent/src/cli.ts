// npm run agent -- [--list ModsConfig.xml] [--log Player.log] [--game dir] [--workshop dir] [--mods-dir dir ...] [--community-rules file] [--offline] [--model id] [question]
import {existsSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {ask, SERVERS} from './agent.ts'
import {MODS_CONFIG} from './rimworld.ts'

const envFile = new URL('../../.env', import.meta.url)
if (existsSync(envFile)) process.loadEnvFile(envFile)

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    list: {type: 'string'},
    log: {type: 'string'},
    game: {type: 'string'},
    workshop: {type: 'string'},
    'mods-dir': {type: 'string', multiple: true},
    'community-rules': {type: 'string'},
    offline: {type: 'boolean', default: false},
    model: {type: 'string', default: 'claude-sonnet-5'},
  },
})
const question = positionals.join(' ') || 'Check my mod list against my log. What is wrong, and what is the smallest change that fixes it?'
const inputs = {
  list: values.list ?? MODS_CONFIG,
  log: values.log,
  gameDir: values.game,
  workshopDir: values.workshop,
  modsDirs: values['mods-dir'],
  communityRulesPath: values['community-rules'],
  offline: values.offline,
}
const servers = values.offline ? (['rimworld'] as const) : SERVERS

for await (const msg of ask(question, inputs, values.model, [...servers])) {
  if (msg.type === 'assistant') {
    for (const block of msg.message.content) {
      if (block.type === 'text') process.stdout.write(block.text + '\n')
      if (block.type === 'tool_use') console.error(`  > ${block.name} ${JSON.stringify(block.input).slice(0, 160)}`)
    }
  }
  if (msg.type === 'result') {
    console.error(`\n${msg.subtype}, ${msg.num_turns} turns, $${msg.total_cost_usd.toFixed(3)}`)
  }
}
