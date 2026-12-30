import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import type {Incident} from './content.ts'
import {readModList, readPlayerLog, resolvePlayerLog, shortVersion, stripWaylithPrefix} from './rimworld.ts'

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
