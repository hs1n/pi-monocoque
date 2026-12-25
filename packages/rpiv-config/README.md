# @hs1n/rpiv-config

Shared JSON config I/O for the `@hs1n/rpiv-*` packages. It resolves XDG-aware paths. Its loads
return `{}` and do not throw. Its saves report failure and set mode `0600`. It is internal to the [pi-monocoque](https://github.com/hs1n/pi-monocoque)
monorepo. It is not published, it has no CLI, and it registers nothing with
[Pi Agent](https://github.com/badlogic/pi-mono).

## What it provides

Sixteen exports. All are stateless: no singletons, no caches and no side effects at import time.

```ts
import { configPath, loadJsonConfig } from "@hs1n/rpiv-config";

const path = configPath("mono-todo"); // ~/.config/mono-todo/config.json
const config = loadJsonConfig<{ theme?: string }>(path); // {} if the file is missing
```

| Export | What it does |
| --- | --- |
| `configPath(name, file?)` | Resolves `<config dir>/<name>/<file>`. The default is `~/.config/<name>/config.json`. An absolute `XDG_CONFIG_HOME` (or `~`/`~/…`) overrides the directory. Other values are ignored. |
| `configReadCandidates(name, file?)` | Gives the ordered, de-duplicated paths the legacy-fallback loader tries: the XDG path, then the legacy `~/.config` path. |
| `loadJsonConfig(path)` | Parses a JSON file. It returns `{}` for a missing file, a value that is not a plain object, or malformed JSON (with a warning). Thus a config edited by hand cannot crash the caller. |
| `loadJsonConfigWithLegacyFallback(name, file?)` | Reads the first file that exists: the XDG path, then the pre-XDG `~/.config/<name>/<file>`. It does not read the old `rpiv-*` names (removed in 4.0.0). It shows a corrupt file, and does not hide it behind a later path. |
| `saveJsonConfig(path, data)` | Runs `mkdir -p`, writes pretty JSON with a trailing newline, then sets mode `0600` (best effort). It returns `true`/`false` and does not throw. Show a "Saved" message only on `true`. |
| `validateGuidanceFields(fields)` | Keeps `promptSnippet` and `description` only if each is a non-empty string. Keeps `promptGuidelines` only if it is a non-empty array of non-empty strings. It removes all other values. |
| `GuidanceFieldsSchema` | The TypeBox object for the three guidance fields. It has `additionalProperties: true`, so you can put it in a larger config schema. |
| `GuidanceFields` | The type for the same shape: `{ promptSnippet?: string; promptGuidelines?: string[]; description?: string }`. |
| `parseModelKey(key)` | Splits `provider/modelId`. It also accepts the legacy `provider:modelId`. When both separators are present, the slash wins. It returns `undefined` if no separator is at index 1 or higher. |
| `modelKey({ provider, id })` | Gives the canonical `provider/id`. With `parseModelKey`, keys saved in colon form change to slash form on the next save. |
| `readEnvVar(key, fallback?)` | Returns the trimmed variable. It returns `fallback` when the variable is unset or empty after the trim. |
| `isValidCollapseKeySpec(spec)` | Checks the strict pi-tui KeyId grammar: distinct modifiers, then one printable character or a named special key. A loose check turns `ctr+]` into a global `]` capture. |
| `formatKeySpecForDisplay(spec)` | Gives the display casing for UI copy (`ctrl+]` → `Ctrl+]`). Display only; never feed it back to `matchesKey`. |
| `resolveCollapseKeySpec(raw, fallback)` | The ladder: trim and lowercase, then `COLLAPSE_KEY_OFF` → the grammar → `fallback`. A non-string value becomes `fallback`. |
| `COLLAPSE_KEY_OFF` | The `"off"` sentinel that switches a key field off. |
| `CollapseKeySpec` | The type of a key spec in the grammar; the canonical form is lowercase. |

This package reads only `XDG_CONFIG_HOME`. It controls only the `mono-*` config files, not `~/.pi/…`.

## Used by

| Package | Uses |
| --- | --- |
| [`mono-subagent`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-subagent) | Config load, model-key parsing |
| [`rpiv-advisor`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-advisor) | Model-key codec, guidance fields, config load/save |
| [`rpiv-web-tools`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-web-tools) | Config load/save, guidance schema and validation |
| [`rpiv-todo`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-todo) | Config load, guidance fields |
| [`rpiv-ask-user-question`](https://github.com/hs1n/pi-monocoque/tree/main/packages/rpiv-ask-user-question) | Config load, guidance fields |
| [`mono-bash-guard`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-bash-guard) | Config load, config path |
| [`mono-edit-guard`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-edit-guard) | Config load |
| [`mono-autoname`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-autoname) | Config load |
| [`mono-goal`](https://github.com/hs1n/pi-monocoque/tree/main/packages/mono-goal) | Config load |

These packages have the same version as this package (lockstep).

## Conventions

- **Workspace links, not a registry.** Consumers declare `"@hs1n/rpiv-config": "^<lockstep version>"`.
  npm workspaces resolve it inside the monorepo.
- **TypeScript source, ESM only.** `exports` points to `./index.ts`. There is no `main`, no
  `types` and no compiled build. You need a bundler or a TypeScript-aware runtime (`tsx`, Bun).
  Plain `node` cannot load it. `--experimental-strip-types` refuses `.ts` files in `node_modules`.

## License

MIT. See [LICENSE](https://github.com/hs1n/pi-monocoque/blob/main/LICENSE).
