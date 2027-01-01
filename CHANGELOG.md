# Changelog

## 1.2.0 - 2027-01-01

### Added
- Cross-platform RimWorld config and log discovery in `agent/src/rimworld.ts` (`resolveConfigDir`, `resolveModsConfig`, `parseLibraryFoldersVdf`, `steamRootCandidates`, `discoverSteamLibraries`) covering Windows, macOS (`~/Library/Application Support/RimWorld`, `Ludeon Studios/RimWorld by Ludeon Studios`, and `~/Library/Logs/Ludeon Studios/RimWorld by Ludeon Studios/Player.log`), and Linux/Steam Deck (`~/.config/unity3d/...`, `~/.config/RimWorld`, and Proton `compatdata/294100`), plus the `RIMWORLD_CONFIG_DIR` override.
- Automatic Steam and RimSort source discovery in `agent/src/local-mods.ts` (`discoverLocalSources`, `resolveGamePaths`) parsing `steamapps/libraryfolders.vdf` and `config/libraryfolders.vdf` (prioritizing app `294100`), resolving macOS `RimWorldMac.app/Contents/Resources/Data`, `Contents/Data`, and sibling `Mods/` (also for explicit `--game` and `RIMWORLD_DIR`), locating Workshop `294100`, and checking RimSort's `<appData>/databases/communityRules.json` before `<appData>/communityRules.json`.
- `--no-autodiscover` CLI flag and `RIM_AGENT_NO_AUTODISCOVER=1` env var to disable host auto-discovery.

### Changed
- `agent/src/check-cli.ts`, `agent/src/cli.ts`, and `agent/src/agent.ts` now resolve default `ModsConfig.xml` and `Player.log` paths dynamically via `resolveModsConfig()` and `resolvePlayerLog()` instead of hardcoded Windows constants.
- `loadLocalContent()` auto-discovers omitted game, Workshop, and RimSort rule sources unless disabled via `--no-autodiscover`, `RIM_AGENT_NO_AUTODISCOVER=1`, an empty injected `env`, or explicit empty env keys (`RIMWORLD_DIR`, `WORKSHOP_DIR`, `COMMUNITY_RULES`).
- `orderEdges(content, active?)` now emits deduplicated `(before, after, source)` author edges for `modDependencies` (preferring active `packageId` and falling back to the first active `alternativePackageIds` entry), passed from both `checkLoadOrder()` and `proposeOrder()` while keeping 1-arg calls backwards-compatible.
- `proposeOrder()` now applies `loadTop` and `loadBottom` placement rules (respecting satisfied order edges, official `ludeon.*` mods, and `aboveGame` mods such as Harmony) and prefers moving non-official `loadBefore: ludeon.*` mods ahead of official mods on tie-breaks.

## 1.1.0 - 2026-12-30

### Added
- RimWorld 1.7 (Waylith) log discovery (`PLAYER_LOG_17`, `resolvePlayerLog`, `shortVersion`) and prefix stripping (`stripWaylithPrefix`) before stack-frame filtering, deduplication, and incident signature matching. Waylith `ERROR` and `FATAL` lines are treated as problems unless the stripped body is a stack frame.
- Local installed-mod fallback in `agent/src/local-mods.ts` supporting `About/About.xml` scanning (`--game`, `--workshop`, repeatable `--mods-dir`, `RIMWORLD_DIR`, `WORKSHOP_DIR`), version-scoped `<*ByVersion>` overrides (including empty `<vX.Y />`), `<alternativePackageIds>` on dependencies, and optional RimSort `communityRules.json` (`--community-rules`, `COMMUNITY_RULES`).
- `--offline` mode for both `npm run check` and `npm run agent` to skip Sanity fetches and run strictly from local mods and rules.
- `mergeContent()` to merge local `About.xml` and community rules onto Sanity content while preserving curated fields such as `kind` and `supersededBy`.
- `--game-version` CLI flag and `GAME_VERSION` environment variable support in `ingest/build.py`.

### Changed
- `checkLoadOrder(order, content, gameVersion = GAME_VERSION)` checks `supportedVersions` against the detected `ModsConfig.xml` major.minor version (defaulting to `'1.6'` when omitted), checks `alternativePackageIds` when validating dependencies, and surfaces `gameVersion` in CLI output and MCP tool JSON.
- `ingest/build.py` applies `v{GAME_VERSION}` override precedence for `*ByVersion` blocks instead of concatenating them with unversioned lists.
- Agent system prompt and tool descriptions now cover both RimWorld 1.6 and 1.7 (Waylith).

## 1.0.0

- Initial release with RimWorld 1.6 deterministic load-order checker, Sanity Context MCP integration, and evaluation harness.
