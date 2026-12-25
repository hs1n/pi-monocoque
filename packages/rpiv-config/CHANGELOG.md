# Changelog

All notable changes to `@hs1n/rpiv-config` are documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **A legacy `provider:model` key whose model id has a `/` is read right.** `parseModelKey` preferred the slash, so `openrouter:anthropic/claude-sonnet-4` became provider `openrouter:anthropic`: the advisor said the model was gone and a blocklist entry never matched. The first separator now ends the provider.
- **Config files are written atomically and private from the start.** `saveJsonConfig` writes a 0600 temp file and renames it into place, so a saved API key is never readable by others and a crash mid-write leaves the old file. A symlinked config (a dotfile manager's link) is written through and stays a link, also when the file it names does not exist yet.

### Added

- `configReadCandidates` is exported from the public barrel.

### Changed

- **Removed the unused `validateConfig` export.** No sibling package imported it; `rpiv-web-tools` keeps its own tolerant per-field schema salvage. `GuidanceFieldsSchema` remains the TypeBox schema shared with web-tools.

## [4.0.0] - 2026-12-14

### Removed

- **BREAKING: the old `rpiv` names are no longer read (4.0.0).** `loadJsonConfigWithLegacyFallback` reads only `<XDG>/<name>/` and then `~/.config/<name>/`. It does not try the old `rpiv-*` directory name. `legacyConfigName` is removed. Migration: rename each `~/.config/rpiv-<name>` (or `$XDG_CONFIG_HOME/rpiv-<name>`) directory to `mono-<name>`. At session start, rpiv-pi shows one notice for each old `~/.config/rpiv-*` or `.rpiv/` path that has no `mono` counterpart.

## [3.1.0] - 2026-12-10

Some of these changes were first in 3.0.0. The 3.0.0 release did not add a section to this file.

### Added
- **`keyspec.ts`: pi-tui's KeyId grammar, and the ladder a key field goes through.** `isValidCollapseKeySpec(spec)` validates strictly enough that a typo cannot reach the host as a bare keypress, `formatKeySpecForDisplay(spec)` renders the same grammar for UI copy, `resolveCollapseKeySpec(raw, fallback)` runs the trim/lowercase → off-sentinel → grammar → fallback ladder (checking the sentinel first, since `"off"` is deliberately not a valid KeyId, and applying the typeof guard itself so a hand-edited config cannot throw), and `COLLAPSE_KEY_OFF` is the sentinel. `rpiv-todo` and `rpiv-ask-user-question` each implemented this separately — 40 shared lines apiece, gasping the same warning that a loose check makes `ctr+]` swallow every bare `]` for the session — and now keep only their own default (`ctrl+shift+t` / `ctrl+]`). The display table sits beside the grammar table because it is a function of it: `pageup`/`pagedown` are cased by hand, and the two lists can no longer drift into separate files.

### Changed
- **Fork: `loadJsonConfigWithLegacyFallback` also reads the old `rpiv-*` directory name.** For a `mono-*` name, the order is: the XDG path, then `~/.config`, then the same two paths with `rpiv-*` (`mono-todo` → `rpiv-todo`). The first file that exists wins, also when it is malformed. The new exports `legacyConfigName` and `configReadCandidates` give the mapping and the order. Saves still go to `configPath(name)`.
- **Fork: the invalid-JSON warning starts with `mono-config:`, not `rpiv-config:`.** The package name and the config paths do not change.

## [2.13.8] - 2026-10-12

## [2.13.7] - 2026-10-12

## [2.13.6] - 2026-10-12

## [2.13.5] - 2026-10-12

## [2.13.4] - 2026-10-11

## [2.13.3] - 2026-10-11

## [2.13.2] - 2026-10-11

## [2.13.1] - 2026-10-11

## [2.13.0] - 2026-10-11

## [2.12.0] - 2026-09-30

### Fixed

- **`typebox` is declared as a `peerDependencies: "*"` entry, no longer a `dependencies` entry.** Pi provides `typebox` to extensions and aliases the bare specifier to its own bundled copy at load time, so the copy this manifest installed was dead weight at best and a second live instance at worst. Pi 0.99.1 warns at every startup about the old shape ("Host-provided extension packages must be declared in peerDependencies with a \"*\" range, not dependencies: typebox"); this clears it once the release is installed. Contributed in #282; reported in #266, #268, #272 and #277.

## [2.11.0] - 2026-09-21

## [2.10.1] - 2026-09-13

## [2.10.0] - 2026-09-12

## [2.9.0] - 2026-09-01

## [2.8.0] - 2026-08-29

## [2.7.1] - 2026-08-24

## [2.7.0] - 2026-08-21

## [2.6.4] - 2026-08-20

## [2.6.3] - 2026-08-20

## [2.6.2] - 2026-08-18

## [2.6.1] - 2026-08-17

### Added

- `GuidanceFields` (interface, `GuidanceFieldsSchema`, `validateGuidanceFields`) now supports an optional `description` field — kept when it is a non-empty string, dropped otherwise. Consumers that read `validateGuidanceFields` output and ignore the field are unaffected; consumers that compose `GuidanceFieldsSchema` into a `Value.Check`-validated config now reject a *wrong-typed* `description` (previously tolerated as an unknown key), so such consumers should degrade per field rather than per file.

## [2.6.0] - 2026-08-15

## [2.5.2] - 2026-08-14

## [2.5.1] - 2026-08-14

## [2.5.0] - 2026-08-13

## [2.4.0] - 2026-08-03

## [2.3.1] - 2026-07-31

## [2.3.0] - 2026-07-31

## [2.2.0] - 2026-07-29

## [2.1.0] - 2026-07-23

### Changed
- README rewritten to follow the documentation standard shared across all packages.

## [2.0.0] - 2026-07-21

### Added
- Add `resolveConfigDir()`, which honors `XDG_CONFIG_HOME` per the XDG spec: unset, empty, whitespace, or relative values fall back to `~/.config`; a leading `~/` is expanded (a `~user` form is not) and the result must be absolute.
- Add `loadJsonConfigWithLegacyFallback()`, which prefers the XDG config path and reads the legacy `~/.config` file only when the XDG file is absent; a malformed XDG file warns and returns an empty config rather than silently falling back.

### Fixed
- Load correctly under installers that do not materialize peer dependencies by declaring the schema library as a direct dependency.

## [1.20.0] - 2026-06-15

## [1.19.1] - 2026-06-10

## [1.19.0] - 2026-06-09

## [1.18.2] - 2026-06-04

## [1.18.1] - 2026-06-04

## [1.18.0] - 2026-06-04

### Added
- `modelKey` and `parseModelKey` are now exported from `@juicesharp/rpiv-config` (consolidated out of `rpiv-advisor`) so all consumers share one model-key codec.

### Changed
- `parseModelKey` now accepts both `provider/modelId` (canonical slash form) and `provider:modelId` (legacy colon form), preferring slash when both separators are present.
- `modelKey()` now emits only the canonical slash form (`provider/modelId`); it previously emitted `provider:modelId`. Paired with the tolerant read, persisted colon-form keys auto-migrate to slash on the next save by any consumer that re-serialises through the codec.

## [1.17.1] - 2026-06-01

## [1.17.0] - 2026-06-01

## [1.16.1] - 2026-05-30

## [1.16.0] - 2026-05-30

## [1.15.0] - 2026-05-28

### Added
- `GuidanceFieldsSchema` — TypeBox form of the existing `GuidanceFields` interface. For consumers composing larger TypeBox-validated config objects that need to declare a guidance subtree without redeclaring the leaf shape. Used internally by `rpiv-web-tools` Phase 4 config consolidation.

## [1.14.7] - 2026-05-28

## [1.14.6] - 2026-05-28

## [1.14.5] - 2026-05-28

## [1.14.4] - 2026-05-28

## [1.14.3] - 2026-05-28

## [1.14.2] - 2026-05-28

## [1.14.1] - 2026-05-28

## [1.14.0] - 2026-05-28

## [1.13.0] - 2026-05-25

## [1.12.0] - 2026-05-21

## [1.11.0] - 2026-05-20

## [1.10.2] - 2026-05-20

## [1.10.1] - 2026-05-19

## [1.10.0] - 2026-05-19

## [1.9.2] - 2026-05-19

## [1.9.1] - 2026-05-19

## [1.9.0] - 2026-05-18

## [1.8.3] - 2026-05-18

## [1.8.2] - 2026-05-17

## [1.8.1] - 2026-05-17

### Added
- Shared config I/O library with `configPath`, `loadJsonConfig`, `saveJsonConfig`, `readEnvVar`, and `validateConfig` helpers, extracted from the rpiv sibling packages.
- `saveJsonConfig` returns a boolean indicating persist success; callers guard user-facing notifications on the result.
- `loadJsonConfig` emits a `console.warn` diagnostic on malformed JSON and rejects array-root values.
