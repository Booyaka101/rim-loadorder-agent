# Changelog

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
