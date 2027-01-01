import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {checkLoadOrder, proposeOrder} from './check.ts'
import type {Content} from './content.ts'
import {
  discoverLocalSources,
  loadCommunityRules,
  loadContent,
  loadLocalContent,
  localOptionsFromArgs,
  mergeContent,
  parseAboutXml,
} from './local-mods.ts'
import {readPlayerLog} from './rimworld.ts'

function writeAbout(root: string, folder: string, xml: string) {
  const aboutDir = join(root, folder, 'About')
  mkdirSync(aboutDir, {recursive: true})
  writeFileSync(join(aboutDir, 'About.xml'), xml, 'utf8')
}

test('parseAboutXml handles BOM, bare ampersands, case-insensitive tags, and string supportedVersions', () => {
  const xml = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<ModMetaData>
  <Name>Tom & Jerry</Name>
  <PackageId>Example.TomJerry</PackageId>
  <description><![CDATA[Includes & raw ampersands]]></description>
  <supportedVersions>
    <li>1.0</li>
    <li>1.6</li>
    <li>1.7</li>
  </supportedVersions>
  <modDependencies>
    <li>
      <packageId>Orig.Lib</packageId>
      <displayName>Orig & Lib</displayName>
      <alternativePackageIds>
        <li>Fork.Lib</li>
      </alternativePackageIds>
    </li>
  </modDependencies>
</ModMetaData>`

  const mod = parseAboutXml(xml, '1.7')
  assert.ok(mod)
  assert.equal(mod.packageId, 'example.tomjerry')
  assert.equal(mod.title, 'Tom & Jerry')
  assert.deepEqual(mod.supportedVersions, ['1.0', '1.6', '1.7'])
  assert.deepEqual(mod.dependencies, [
    {packageId: 'orig.lib', displayName: 'Orig & Lib', alternativePackageIds: ['fork.lib']},
  ])
})

test('parseAboutXml applies v{gameVersion} *ByVersion overrides including empty <v1.7 /> and case-insensitive V1.7', () => {
  const xml = `<ModMetaData>
  <name>Versioned Mod</name>
  <packageId>Example.Versioned</packageId>
  <supportedVersions><li>1.6</li><li>1.7</li></supportedVersions>
  <loadAfter><li>legacy.dep</li></loadAfter>
  <loadAfterByVersion>
    <V1.7 />
  </loadAfterByVersion>
  <forceLoadAfter><li>force.legacy</li></forceLoadAfter>
  <forceLoadAfterByVersion>
    <v1.7><li>Force.New</li></v1.7>
  </forceLoadAfterByVersion>
  <loadBefore><li>before.legacy</li></loadBefore>
  <loadBeforeByVersion>
    <v1.7><li>Before.New</li></v1.7>
  </loadBeforeByVersion>
  <forceLoadBeforeByVersion>
    <v1.7><li>ForceBefore.New</li></v1.7>
  </forceLoadBeforeByVersion>
  <incompatibleWith><li>old.conflict</li></incompatibleWith>
  <incompatibleWithByVersion>
    <v1.7><li>New.Conflict</li></v1.7>
  </incompatibleWithByVersion>
  <modDependencies>
    <li><packageId>old.required</packageId><displayName>Old Required</displayName></li>
  </modDependencies>
  <modDependenciesByVersion>
    <v1.7 />
  </modDependenciesByVersion>
</ModMetaData>`

  const mod16 = parseAboutXml(xml, '1.6')
  assert.ok(mod16)
  assert.deepEqual(mod16.loadAfter, ['legacy.dep', 'force.legacy'])
  assert.deepEqual(mod16.loadBefore, ['before.legacy'])
  assert.deepEqual(mod16.incompatibleWith, ['old.conflict'])
  assert.deepEqual(mod16.dependencies, [{packageId: 'old.required', displayName: 'Old Required'}])

  const mod17 = parseAboutXml(xml, '1.7')
  assert.ok(mod17)
  // Empty <V1.7 /> cleared loadAfter (leaving only forceLoadAfterByVersion) and cleared modDependencies.
  assert.deepEqual(mod17.loadAfter, ['force.new'])
  assert.deepEqual(mod17.loadBefore, ['before.new', 'forcebefore.new'])
  assert.deepEqual(mod17.incompatibleWith, ['new.conflict'])
  assert.deepEqual(mod17.dependencies, [])
})

test('loadCommunityRules parses RimSort rules[subject] schema with comments and active filtering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rlo-rules-'))
  const file = join(dir, 'communityRules.json')
  writeFileSync(
    file,
    JSON.stringify({
      rules: {
        'Example.ModA': {
          loadAfter: {'Example.ModB': {comment: ['needs B first', 'verified']}},
          loadTop: {value: true, comment: 'early framework'},
        },
        'Inactive.Mod': {
          loadBottom: {value: true},
        },
      },
    }),
  )

  const filtered = loadCommunityRules(file, new Set(['example.moda']))
  assert.equal(filtered.length, 2)
  assert.deepEqual(
    filtered.map((r) => [r.subject, r.relation, r.target, r.note]),
    [
      ['example.moda', 'loadAfter', 'example.modb', 'needs B first; verified'],
      ['example.moda', 'loadTop', null, 'early framework'],
    ],
  )
})

test('mergeContent fills unknown mods and updates supportedVersions while keeping Sanity supersededBy/kind', () => {
  const remote: Content = {
    mods: [
      {
        packageId: 'example.known',
        title: 'Known 1.6',
        supportedVersions: ['1.6'],
        kind: 'framework',
        dependencies: [],
        loadAfter: [],
        loadBefore: [],
        incompatibleWith: [],
        supersededBy: {packageId: 'example.next', title: 'Next'},
      },
    ],
    rules: [{_id: 'r1', subject: 'example.known', relation: 'loadTop', target: null, note: null}],
    incidents: [{_id: 'inc-1', title: 'Inc', verdict: 'harmless', signature: 'sig', fix: '', mods: ['example.known']}],
    disabled: [{packageId: 'example.bad', reason: 'broken'}],
  }

  const local: Partial<Content> = {
    mods: [
      {
        packageId: 'example.known',
        title: 'Known 1.7',
        supportedVersions: ['1.6', '1.7'],
        kind: 'content',
        dependencies: [],
        loadAfter: ['ludeon.rimworld'],
        loadBefore: [],
        incompatibleWith: [],
        supersededBy: null,
      },
      {
        packageId: 'example.localonly',
        title: 'Local Only',
        supportedVersions: ['1.7'],
        kind: 'content',
        dependencies: [],
        loadAfter: [],
        loadBefore: [],
        incompatibleWith: [],
        supersededBy: null,
      },
    ],
    rules: [{_id: 'r1-local', subject: 'example.known', relation: 'loadTop', target: null, note: 'added note'}],
  }

  const merged = mergeContent(remote, local)
  assert.equal(merged.mods.length, 2)
  const known = merged.mods.find((m) => m.packageId === 'example.known')!
  assert.deepEqual(known.supportedVersions, ['1.6', '1.7'])
  assert.equal(known.kind, 'framework')
  assert.deepEqual(known.supersededBy, {packageId: 'example.next', title: 'Next'})
  assert.deepEqual(known.loadAfter, ['ludeon.rimworld'])
  assert.equal(merged.rules.length, 1)
  assert.equal(merged.rules[0].note, 'added note')
  assert.equal(merged.incidents.length, 1)
  assert.equal(merged.disabled.length, 1)
})

test('loadLocalContent scans --game Data/Mods, --workshop, and --mods-dir with local overriding workshop', () => {
  const root = mkdtempSync(join(tmpdir(), 'rlo-dirs-'))
  const game = join(root, 'game')
  const workshop = join(root, 'workshop')
  const extra = join(root, 'extra')

  writeAbout(join(game, 'Data'), 'Core', '<ModMetaData><name>Core</name><packageId>ludeon.rimworld</packageId></ModMetaData>')
  writeAbout(workshop, '123456', '<ModMetaData><name>Workshop Copy</name><packageId>example.mod</packageId><supportedVersions><li>1.6</li></supportedVersions></ModMetaData>')
  writeAbout(join(game, 'Mods'), 'LocalCopy', '<ModMetaData><name>Installed Copy</name><packageId>example.mod</packageId><supportedVersions><li>1.7</li></supportedVersions></ModMetaData>')
  writeAbout(extra, 'ExtraMod', '<ModMetaData><name>Extra</name><packageId>example.extra</packageId><supportedVersions><li>1.7</li></supportedVersions></ModMetaData>')

  const local = loadLocalContent('1.7', {gameDir: game, workshopDir: workshop, modsDirs: [extra]}, undefined, {})
  const byId = new Map(local.mods.map((m) => [m.packageId, m]))
  assert.equal(byId.get('ludeon.rimworld')?.kind, 'official')
  assert.equal(byId.get('example.mod')?.title, 'Installed Copy')
  assert.deepEqual(byId.get('example.mod')?.supportedVersions, ['1.7'])
  assert.equal(byId.get('example.extra')?.title, 'Extra')
})

test('worked example: 1.7 ModsConfig, local v1.7 loadBeforeByVersion, 1.7 Logs/Player.log, and --offline CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rlo-e2e-'))
  const modsDir = join(root, 'mods')
  const modsConfig = join(root, 'ModsConfig-17.xml')
  const logDir = join(root, 'Logs')
  const logFile = join(logDir, 'Player.log')

  writeFileSync(
    modsConfig,
    `<?xml version="1.0" encoding="utf-8"?>
<ModsConfigData>
  <version>1.7.4976 rev1043</version>
  <activeMods>
    <li>ludeon.rimworld</li>
    <li>example.modb</li>
    <li>example.moda</li>
  </activeMods>
</ModsConfigData>`,
  )

  writeAbout(
    modsDir,
    'ModA',
    `<ModMetaData>
  <name>Mod A</name>
  <packageId>example.moda</packageId>
  <supportedVersions><li>1.7</li></supportedVersions>
  <loadBeforeByVersion>
    <v1.7><li>example.modb</li></v1.7>
  </loadBeforeByVersion>
</ModMetaData>`,
  )
  writeAbout(
    modsDir,
    'ModB',
    `<ModMetaData>
  <name>Mod B</name>
  <packageId>example.modb</packageId>
  <supportedVersions><li>1.7</li></supportedVersions>
</ModMetaData>`,
  )

  mkdirSync(logDir, {recursive: true})
  writeFileSync(
    logFile,
    [
      '2026-12-30 10:00:00.123 ERROR [RimWorld] XML error: Could not resolve cross-reference',
      '2026-12-30 10:00:00.124 ERROR [RimWorld]   at Verse.DirectXmlCrossRefLoader.ResolveAll ()',
    ].join('\n'),
  )

  // API check (offline skips Sanity completely).
  const order = ['ludeon.rimworld', 'example.modb', 'example.moda']
  const content = await loadContent(order, '1.7', {modsDirs: [modsDir], offline: true}, {})
  const report = checkLoadOrder(order, content, '1.7')
  assert.equal(report.gameVersion, '1.7')
  assert.deepEqual(report.findings.map((f) => f.kind), ['order'])
  const proposal = proposeOrder(order, content)
  assert.deepEqual(proposal.order, ['ludeon.rimworld', 'example.moda', 'example.modb'])

  // 1.7 log check.
  const log = readPlayerLog(logFile)
  assert.equal(log.entries.length, 1)
  assert.equal(log.entries[0].message, 'XML error: Could not resolve cross-reference')

  // CLI check.
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'src/check-cli.ts', '--offline', '--mods-dir', modsDir, modsConfig],
    {
      cwd: join(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: {...process.env, RIMWORLD_DIR: '', WORKSHOP_DIR: '', COMMUNITY_RULES: ''},
    },
  )
  assert.match(out, /gameVersion 1\.7/)
  assert.match(out, /order\s+author/)
  assert.doesNotMatch(out, /unknown-mod|not-for-version/)
  assert.match(out, /proposed order moves 1:/)
})

test('offline mode flags missing non-official mods as unknown-mod and parseAboutXml rejects invalid input', async () => {
  assert.equal(parseAboutXml('<ModMetaData><name>No Id</name></ModMetaData>', '1.7'), null)
  assert.equal(parseAboutXml('<not-a-mod />', '1.7'), null)

  const order = ['ludeon.rimworld', 'example.uninstalled']
  const content = await loadContent(order, '1.7', {offline: true}, {})
  const report = checkLoadOrder(order, content, '1.7')
  assert.deepEqual(report.findings.map((f) => `${f.kind}:${f.mod}`), ['unknown-mod:example.uninstalled'])
})

test('discoverLocalSources finds Windows, macOS .app, and Linux/XDG Steam + RimSort databases/communityRules.json', () => {
  // Windows: databases/communityRules.json beats root communityRules.json.
  const winDb = 'C:\\Users\\p\\AppData\\Local\\RimSort\\databases\\communityRules.json'
  const winRoot = 'C:\\Users\\p\\AppData\\Local\\RimSort\\communityRules.json'
  const win = discoverLocalSources({
    platform: 'win32',
    home: 'C:\\Users\\p',
    env: {LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local'},
    steamLibraries: ['D:\\SteamLibrary'],
    exists: (p) =>
      p === 'D:\\SteamLibrary\\steamapps\\common\\RimWorld\\Data' ||
      p === 'D:\\SteamLibrary\\steamapps\\common\\RimWorld\\Mods' ||
      p === 'D:\\SteamLibrary\\steamapps\\workshop\\content\\294100' ||
      p === winDb ||
      p === winRoot,
  })
  assert.equal(win.gameDir, 'D:\\SteamLibrary\\steamapps\\common\\RimWorld')
  assert.equal(win.dataDir, 'D:\\SteamLibrary\\steamapps\\common\\RimWorld\\Data')
  assert.equal(win.modsDir, 'D:\\SteamLibrary\\steamapps\\common\\RimWorld\\Mods')
  assert.equal(win.workshopDir, 'D:\\SteamLibrary\\steamapps\\workshop\\content\\294100')
  assert.equal(win.communityRulesPath, winDb)

  // macOS: resolves RimWorldMac.app/Contents/Resources/Data and sibling Mods/.
  const macLib = '/Users/p/Library/Application Support/Steam'
  const macGame = `${macLib}/steamapps/common/RimWorld`
  const macData = `${macGame}/RimWorldMac.app/Contents/Resources/Data`
  const macRules = '/Users/p/Library/Application Support/RimSort/communityRules.json'
  const mac = discoverLocalSources({
    platform: 'darwin',
    home: '/Users/p',
    env: {},
    steamLibraries: [macLib],
    exists: (p) => p === macData || p === `${macGame}/Mods` || p === macRules,
  })
  assert.equal(mac.gameDir, macGame)
  assert.equal(mac.dataDir, macData)
  assert.equal(mac.modsDir, `${macGame}/Mods`)
  assert.equal(mac.communityRulesPath, macRules)

  // Linux: honors XDG_DATA_HOME and config/libraryfolders.vdf fallback paths.
  const linuxRules = '/xdg/RimSort/databases/communityRules.json'
  const linux = discoverLocalSources({
    platform: 'linux',
    home: '/home/deck',
    env: {XDG_DATA_HOME: '/xdg'},
    steamLibraries: ['/run/media/sd/SteamLibrary'],
    exists: (p) => p === '/run/media/sd/SteamLibrary/steamapps/workshop/content/294100' || p === linuxRules,
  })
  assert.equal(linux.workshopDir, '/run/media/sd/SteamLibrary/steamapps/workshop/content/294100')
  assert.equal(linux.communityRulesPath, linuxRules)
})

test('loadLocalContent resolves macOS .app Contents/Data and sibling Mods for explicit --game', () => {
  const root = mkdtempSync(join(tmpdir(), 'rlo-mac-'))
  const app = join(root, 'RimWorldMac.app')
  writeAbout(join(app, 'Contents', 'Data'), 'Core', '<ModMetaData><name>Core</name><packageId>ludeon.rimworld</packageId></ModMetaData>')
  writeAbout(join(root, 'Mods'), 'SiblingMod', '<ModMetaData><name>Sibling</name><packageId>example.sibling</packageId><supportedVersions><li>1.7</li></supportedVersions></ModMetaData>')

  const local = loadLocalContent('1.7', {gameDir: app, noAutodiscover: true}, undefined, {HOME: root})
  const byId = new Map(local.mods.map((m) => [m.packageId, m]))
  assert.equal(byId.get('ludeon.rimworld')?.kind, 'official')
  assert.equal(byId.get('example.sibling')?.title, 'Sibling')
})

test('no-autodiscover option, RIM_AGENT_NO_AUTODISCOVER=1, and explicit empty env suppress host scans', () => {
  assert.equal(localOptionsFromArgs({'no-autodiscover': true}).noAutodiscover, true)

  const root = mkdtempSync(join(tmpdir(), 'rlo-auto-'))
  const steamDir = join(root, 'Steam')
  const lib = join(root, 'Lib')
  mkdirSync(join(steamDir, 'config'), {recursive: true})
  writeFileSync(
    join(steamDir, 'config', 'libraryfolders.vdf'),
    `"libraryfolders" { "0" { "path" "${lib.replaceAll('\\', '\\\\')}" "apps" { "294100" "1" } } }`,
  )
  writeAbout(join(lib, 'steamapps', 'common', 'RimWorld', 'Data'), 'Core', '<ModMetaData><name>Core</name><packageId>ludeon.rimworld</packageId></ModMetaData>')
  writeAbout(join(lib, 'steamapps', 'workshop', 'content', '294100'), '999', '<ModMetaData><name>WS</name><packageId>example.ws</packageId><supportedVersions><li>1.7</li></supportedVersions></ModMetaData>')
  const rimSortDb = join(root, 'LocalAppData', 'RimSort', 'databases')
  mkdirSync(rimSortDb, {recursive: true})
  writeFileSync(join(rimSortDb, 'communityRules.json'), JSON.stringify({rules: {'example.ws': {loadBottom: {value: true}}}}))

  const env: NodeJS.ProcessEnv = {
    'ProgramFiles(x86)': root,
    LOCALAPPDATA: join(root, 'LocalAppData'),
    USERPROFILE: root,
    HOME: root,
    XDG_DATA_HOME: join(root, 'LocalAppData'),
  }
  const hostReady = process.platform === 'win32'
  if (hostReady) {
    const discovered = loadLocalContent('1.7', {}, new Set(['example.ws']), env)
    assert.deepEqual(discovered.mods.map((m) => m.packageId).sort(), ['example.ws', 'ludeon.rimworld'])
    assert.deepEqual(discovered.rules.map((r) => `${r.subject}:${r.relation}`), ['example.ws:loadBottom'])
  }

  assert.deepEqual(loadLocalContent('1.7', {noAutodiscover: true}, undefined, env), {mods: [], rules: []})
  assert.deepEqual(loadLocalContent('1.7', {}, undefined, {...env, RIM_AGENT_NO_AUTODISCOVER: '1'}), {mods: [], rules: []})
  assert.deepEqual(
    loadLocalContent('1.7', {}, undefined, {...env, RIMWORLD_DIR: '', WORKSHOP_DIR: '', COMMUNITY_RULES: ''}),
    {mods: [], rules: []},
  )
})
