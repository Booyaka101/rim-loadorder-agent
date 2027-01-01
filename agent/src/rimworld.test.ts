import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import type {Incident} from './content.ts'
import {
  discoverSteamLibraries,
  parseLibraryFoldersVdf,
  readModList,
  readPlayerLog,
  resolveConfigDir,
  resolveModsConfig,
  resolvePlayerLog,
  shortVersion,
  stripWaylithPrefix,
} from './rimworld.ts'

// Lines from a real RimWorld 1.6 Player.log for the demo list.
const LOG = String.raw`Fallback handler could not load library D:/SteamLibrary/steamapps/common/RimWorld/RimWorldWin64_Data/MonoBleedingEdge/data-0000021BB92128E0.dll
Loaded assemblies (13):
0BetterFloatMenu, Version=16.0.0.0, Culture=neutral, PublicKeyToken=null,
0ColourPicker, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null,
[While You're Up (1.6 patch)] You're welcome to 'Share logs' to my Discord: https://discord.gg/pnZGQAN
Error while instantiating a mod of type WhileYoureUp.Mod: System.Reflection.TargetInvocationException: Exception has been thrown by the target of an invocation. ---> HarmonyLib.HarmonyException: Patching exception in method Verse.AI.Job RimWorld.WorkGiver_ConstructDeliverResources::ResourceDeliverJobFor
[Ref CE32B4BE]
  at CodeOptimist.Transpiler.TryFind (System.Predicate${'`'}1[T] match, System.Func${'`'}1[TResult] resultFunc) [0x00046] in <efd6be147655436ca5b3f29fc88bcefa>:0
(wrapper managed-to-native) System.Reflection.RuntimeMethodInfo.InternalInvoke(System.Reflection.RuntimeMethodInfo,object,object[],System.Exception&)
   --- End of inner exception stack trace ---
  at HarmonyLib.PatchClassProcessor.ReportException (System.Exception exception, System.Reflection.MethodBase original) [0x0013c] in <024a0e6ec8c2437ead047b6279389c23>:0
Verse.Log:Error (string)
[Ref 5445B9E2] Duplicate stacktrace, see ref for original
Verse.PreRenderResults Verse.PawnRenderer::ParallelGetPreRenderResults(UnityEngine.Vector3 drawLoc, System.Nullable${'`'}1<Verse.Rot4> rotOverride, System.Boolean neverAimWeapon, System.Boolean disableCache)
TorannMagic.Golems.Verb_NullCleave from TorannMagic
Config error in VFE_IndustrialGenerators: same research view coords and tab as BoneRefine: 5, 4.5(Main)
Fallback handler could not load library D:/SteamLibrary/steamapps/common/RimWorld/RimWorldWin64_Data/MonoBleedingEdge/data-0000021F47FA6020.dll
Fallback handler could not load library D:/SteamLibrary/steamapps/common/RimWorld/RimWorldWin64_Data/MonoBleedingEdge/data-0000021E0DBB3020.dll
`

const incidents: Incident[] = [
  {_id: 'incident-fallback', title: 'Fallback handler noise', verdict: 'harmless', signature: 'Fallback handler could not load library', fix: '', mods: []},
  {_id: 'incident-vfe', title: 'Research tab overlap', verdict: 'harmless', signature: 'VFE_IndustrialGenerators', fix: '', mods: []},
]

function read(text: string) {
  const path = join(mkdtempSync(join(tmpdir(), 'rlo-')), 'Player.log')
  writeFileSync(path, text)
  return readPlayerLog(path, incidents)
}

test('stack frames and the assembly list are not problems', () => {
  const r = read(LOG)
  assert.deepEqual(r.entries.map((e) => e.message.slice(0, 30)), [
    'Fallback handler could not loa',
    'Error while instantiating a mo',
    'Config error in VFE_Industrial',
  ])
  assert.equal(r.problemLines, 5)
})

test('lines differing only in addresses collapse, most frequent first, tagged with their incident', () => {
  const [first, second, third] = read(LOG).entries
  assert.deepEqual([first.count, first.incident], [3, 'incident-fallback'])
  assert.deepEqual([second.count, second.incident], [1, undefined])
  assert.equal(third.incident, 'incident-vfe')
})

test('CRLF logs parse the same', () => {
  assert.deepEqual(read(LOG.replaceAll('\n', '\r\n')), read(LOG))
})

test('shortVersion extracts major.minor from RimWorld version strings', () => {
  assert.equal(shortVersion('1.7.4976 rev1043'), '1.7')
  assert.equal(shortVersion('1.6.4850 rev646'), '1.6')
  assert.equal(shortVersion('v1.7'), '1.7')
  assert.equal(shortVersion('1.10.2'), '1.10')
  assert.equal(shortVersion(''), '')
  assert.equal(shortVersion(undefined), '')
})

test('resolvePlayerLog picks Logs/Player.log for 1.7, Player.log for 1.6, and newest mtime when version is unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rlo-cfg-'))
  const log16 = join(dir, 'Player.log')
  const logsDir = join(dir, 'Logs')
  const log17 = join(logsDir, 'Player.log')

  // Neither exists -> falls back to Player.log in configDir.
  assert.equal(resolvePlayerLog('1.7.4976 rev1043', dir), log16)
  assert.equal(resolvePlayerLog(undefined, dir), log16)

  // Only 1.7 log exists.
  mkdirSync(logsDir)
  writeFileSync(log17, 'waylith')
  assert.equal(resolvePlayerLog('1.7.4976 rev1043', dir), log17)
  assert.equal(resolvePlayerLog('1.6.4850 rev646', dir), log17)
  assert.equal(resolvePlayerLog(undefined, dir), log17)

  // Both exist -> version wins when known, newest mtime wins when unknown.
  writeFileSync(log16, 'unity')
  const older = new Date('2026-01-01T00:00:00Z')
  const newer = new Date('2026-06-01T00:00:00Z')
  utimesSync(log17, older, older)
  utimesSync(log16, newer, newer)
  assert.equal(resolvePlayerLog('1.7.4976 rev1043', dir), log17)
  assert.equal(resolvePlayerLog('1.6.4850 rev646', dir), log16)
  assert.equal(resolvePlayerLog(undefined, dir), log16)

  utimesSync(log17, newer, newer)
  utimesSync(log16, older, older)
  assert.equal(resolvePlayerLog(undefined, dir), log17)
})

test('stripWaylithPrefix removes 1.7 timestamp, level, and optional category', () => {
  assert.equal(
    stripWaylithPrefix('2026-12-30 12:34:56.789 ERROR [RimWorld] XML error: Could not resolve cross-reference'),
    'XML error: Could not resolve cross-reference',
  )
  assert.equal(
    stripWaylithPrefix('2026-12-30 12:34:56.789  WARN  Missing def Foo'),
    'Missing def Foo',
  )
  assert.equal(stripWaylithPrefix('Plain 1.6 line'), 'Plain 1.6 line')
})

test('readPlayerLog handles 1.7 Waylith prefixes, ERROR/FATAL lines, stack frames, deduplication, and BOM', () => {
  const waylithLog = [
    '\uFEFF2026-12-30 12:00:00.100 INFO [RimWorld] Loaded assemblies (13):',
    '2026-12-30 12:00:00.101 INFO [RimWorld] 0BetterFloatMenu, Version=16.0.0.0, Culture=neutral, PublicKeyToken=null,',
    '2026-12-30 12:00:01.001 ERROR [RimWorld] XML error: Could not resolve cross-reference',
    '2026-12-30 12:00:01.002 ERROR [RimWorld]   at Verse.DirectXmlCrossRefLoader.ResolveAll () [0x00010]',
    '2026-12-30 12:00:01.003 ERROR [RimWorld] [Ref CE32B4BE]',
    '2026-12-30 12:00:01.004 ERROR [RimWorld] Verse.Log:Error (string)',
    '2026-12-30 12:00:01.005 ERROR [Ref 5445B9E2] Duplicate stacktrace, see ref for original',
    '2026-12-30 12:00:01.006 ERROR [RimWorld]',
    '2026-12-30 12:00:02.001 ERROR [RimWorld] XML error: Could not resolve cross-reference',
    '2026-12-30 12:00:03.001 FATAL [RimWorld] Subsystem halted unexpectedly',
    '2026-12-30 12:00:04.001 WARN [RimWorld] Config error in VFE_IndustrialGenerators: overlap',
  ].join('\n')

  const r = read(waylithLog)
  assert.equal(r.problemLines, 4)
  assert.equal(r.distinct, 3)
  assert.deepEqual(
    r.entries.map((e) => [e.message, e.count, e.incident]),
    [
      ['XML error: Could not resolve cross-reference', 2, undefined],
      ['Subsystem halted unexpectedly', 1, undefined],
      ['Config error in VFE_IndustrialGenerators: overlap', 1, 'incident-vfe'],
    ],
  )
})

test('readModList strips BOM and lowercases active mod ids', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rlo-mc-')), 'ModsConfig.xml')
  writeFileSync(
    path,
    '\uFEFF<?xml version="1.0" encoding="utf-8"?><ModsConfigData><version>1.7.4976 rev1043</version><activeMods><li>Ludeon.RimWorld</li><li>Example.ModA</li></activeMods></ModsConfigData>',
  )
  assert.deepEqual(readModList(path), {
    version: '1.7.4976 rev1043',
    order: ['ludeon.rimworld', 'example.moda'],
  })
})

test('resolveConfigDir and resolveModsConfig cover override, Windows, macOS, Linux, and Proton compatdata', () => {
  const protonLib = '/deck/sd'
  const protonCfg = `${protonLib}/steamapps/compatdata/294100/pfx/drive_c/users/steamuser/AppData/LocalLow/Ludeon Studios/RimWorld by Ludeon Studios`

  // Explicit RIMWORLD_CONFIG_DIR always wins.
  assert.equal(
    resolveConfigDir({platform: 'linux', home: '/home/p', env: {RIMWORLD_CONFIG_DIR: '/custom/cfg'}, exists: () => false}),
    '/custom/cfg',
  )
  assert.equal(
    resolveModsConfig({platform: 'linux', home: '/home/p', env: {RIMWORLD_CONFIG_DIR: '/custom/cfg'}, exists: () => false}),
    '/custom/cfg/Config/ModsConfig.xml',
  )

  // Windows default uses USERPROFILE.
  assert.equal(
    resolveConfigDir({platform: 'win32', env: {USERPROFILE: 'C:\\Users\\player'}, exists: () => false}),
    'C:\\Users\\player\\AppData\\LocalLow\\Ludeon Studios\\RimWorld by Ludeon Studios',
  )

  // macOS prefers RimWorld, falls back to Ludeon Studios subdir when present.
  assert.equal(
    resolveConfigDir({platform: 'darwin', home: '/Users/player', env: {}, exists: () => false}),
    '/Users/player/Library/Application Support/RimWorld',
  )
  assert.equal(
    resolveConfigDir({
      platform: 'darwin',
      home: '/Users/player',
      env: {},
      exists: (p) => p === '/Users/player/Library/Application Support/Ludeon Studios/RimWorld by Ludeon Studios/Config/ModsConfig.xml',
    }),
    '/Users/player/Library/Application Support/Ludeon Studios/RimWorld by Ludeon Studios',
  )

  // Linux / Steam Deck picks native config, ~/.config/RimWorld, or Proton compatdata.
  assert.equal(
    resolveConfigDir({platform: 'linux', home: '/home/deck', env: {}, steamLibraries: [protonLib], exists: () => false}),
    '/home/deck/.config/unity3d/Ludeon Studios/RimWorld by Ludeon Studios',
  )
  assert.equal(
    resolveConfigDir({
      platform: 'linux',
      home: '/home/deck',
      env: {},
      steamLibraries: [protonLib],
      exists: (p) => p === '/home/deck/.config/RimWorld/Config/ModsConfig.xml',
    }),
    '/home/deck/.config/RimWorld',
  )
  assert.equal(
    resolveConfigDir({
      platform: 'linux',
      home: '/home/deck',
      env: {},
      steamLibraries: [protonLib],
      exists: (p) => p === `${protonCfg}/Config/ModsConfig.xml`,
    }),
    protonCfg,
  )
})

test('resolvePlayerLog checks macOS ~/Library/Logs fallback without hiding explicit 1.6/1.7 logs', () => {
  const macLog = '/Users/player/Library/Logs/Ludeon Studios/RimWorld by Ludeon Studios/Player.log'
  const cfg = '/Users/player/Library/Application Support/RimWorld'

  assert.equal(
    resolvePlayerLog('1.6.4850', undefined, {platform: 'darwin', home: '/Users/player', env: {}, exists: (p) => p === macLog}),
    macLog,
  )
  assert.equal(
    resolvePlayerLog('1.7.4976', undefined, {
      platform: 'darwin',
      home: '/Users/player',
      env: {},
      exists: (p) => p === macLog || p === `${cfg}/Logs/Player.log`,
    }),
    `${cfg}/Logs/Player.log`,
  )
})

test('parseLibraryFoldersVdf parses modern and legacy formats and discoverSteamLibraries prioritizes 294100', () => {
  const modern = `// comment
  "libraryfolders"
  {
    "0"
    {
      "path" "C:\\\\Program Files (x86)\\\\Steam"
      "apps"
      {
        "228980" "1"
      }
    }
    "1"
    {
      "path" "D:\\\\SteamLibrary"
      "apps"
      {
        "294100" "12345"
      }
    }
  }`
  assert.deepEqual(parseLibraryFoldersVdf(modern), [
    {path: 'C:\\Program Files (x86)\\Steam', apps: ['228980']},
    {path: 'D:\\SteamLibrary', apps: ['294100']},
  ])

  const legacy = `"LibraryFolders"
  {
    "TimeNextStatsReport" "999"
    "1" "/mnt/sd/SteamLibrary"
  }`
  assert.deepEqual(parseLibraryFoldersVdf(legacy), [{path: '/mnt/sd/SteamLibrary', apps: []}])

  const root = mkdtempSync(join(tmpdir(), 'rlo-vdf-'))
  const libOther = join(root, 'lib-other')
  const libRim = join(root, 'lib-rim')
  const hostOpts = process.platform === 'win32'
    ? {platform: 'win32' as const, env: {'ProgramFiles(x86)': root}}
    : process.platform === 'darwin'
      ? {platform: 'darwin' as const, home: root, env: {}}
      : {platform: 'linux' as const, home: root, env: {}}
  const steamDir = process.platform === 'win32'
    ? join(root, 'Steam')
    : process.platform === 'darwin'
      ? join(root, 'Library', 'Application Support', 'Steam')
      : join(root, '.local', 'share', 'Steam')
  const steamApps = join(root, 'steamapps')
  mkdirSync(steamApps, {recursive: true})
  writeFileSync(
    join(steamApps, 'libraryfolders.vdf'),
    `"libraryfolders" {
      "0" { "path" "${libOther.replaceAll('\\', '\\\\')}" "apps" { "228980" "1" } }
      "1" { "path" "${libRim.replaceAll('\\', '\\\\')}" "apps" { "294100" "1" } }
    }`,
  )
  // A libraryfolders.vdf directly under root is ignored because steamRootCandidates looks inside the platform Steam dir.
  assert.deepEqual(discoverSteamLibraries(hostOpts), [])

  mkdirSync(join(steamDir, 'steamapps'), {recursive: true})
  writeFileSync(
    join(steamDir, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" {
      "0" { "path" "${libOther.replaceAll('\\', '\\\\')}" "apps" { "228980" "1" } }
      "1" { "path" "${libRim.replaceAll('\\', '\\\\')}" "apps" { "294100" "1" } }
      "2" { "path" "${libRim.replaceAll('\\', '/')}/" "apps" { "228980" "1" } }
    }`,
  )
  assert.deepEqual(discoverSteamLibraries(hostOpts), [libRim, steamDir, libOther])
})
