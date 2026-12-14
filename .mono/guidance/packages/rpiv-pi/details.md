# rpiv-pi — package layout and host counterparts (NOT auto-injected)

Reference material split out of `architecture.md`. Read this when you are changing
the runtime infrastructure under `extensions/orchestrator/`.

## Package layout

```
rpiv-pi/
├── extensions/orchestrator/   — Pi runtime extension (TypeScript): session hooks, /mono-* commands, sibling registry, guidance + git-context injection, model-management subsystem. The sole TS surface in this package.
└── skills/                 — User-invocable skill definitions (Markdown). Each non-underscore subfolder is one skill (SKILL.md + optional support dirs like templates/ or _helpers/); `_shared/` holds cross-skill `.mjs` helper scripts and `briefs/`, the subagent playbooks (YAML frontmatter: name, profile, description) that skills name in `Agent({ brief })`; orchestrator's `brief-dirs.ts` offers the directory to mono-subagent.
```

## Business Context (full)

rpiv-pi augments Pi with a research → plan → implement skill pipeline plus the
runtime infrastructure those skills depend on (guidance injection, git-context
injection, session capture, model management). orchestrator also
contributes the model-management subsystem (`/mono-models`, per-skill model +
effort overrides, `models.json`). Tool surfaces live in sibling plugins.
