# skills/_shared/briefs/

## Responsibility
Subagent briefs: one operating playbook per specialised job (locate, analyze, connect, audit,
verify, fetch externally). A brief is NOT an agent. Skills name the brief in a call to the `Agent` tool of
`@hs1n/mono-subagent`:

```typescript
Agent({ brief: "codebase-analyzer", description: "analyze services", prompt: "Analyze src/services/ in detail. …" })
```

The tool takes the profile from the brief's frontmatter. It appends the brief's body to the
child's system prompt, after the profile prompt, under `# Brief: <name>`. The child never reads
the file. rpiv-core's `brief-dirs.ts` offers this directory to the tool on the Pi event bus
(`mono-subagent:brief-dirs`). Neither package imports the other. A project file
`.mono/briefs/<name>.md` replaces a bundled brief of the same name. The legacy
`.rpiv/briefs/` directory is not read.
Each dispatching `SKILL.md` carries a **Subagent dispatch** section. One line in it lists the
briefs that the skill uses.

## Profile per brief
- `scout` (read-only; investigate or verify): codebase-locator, codebase-analyzer,
  codebase-pattern-finder, integration-scanner, scope-tracer, precedent-locator,
  artifacts-locator, artifacts-analyzer, web-search-researcher, claim-verifier, diff-auditor,
  peer-comparator, slice-verifier, artifact-code-reviewer, artifact-coverage-reviewer
- `worker` (writes files; one at a time): no brief today

The profile decides the tools (see `.mono/guidance/packages/mono-subagent/architecture.md`). A
brief may narrow them in prose (locators: "do not read file bodies") but never widen them.

## Brief Pattern

```markdown
---
# A brief. The Agent tool injects the body below into the child's system prompt.
name: codebase-locator          # equals the file name
profile: scout                  # scout | worker
description: One-line caller-facing description.
---

You are a specialist at [ONE action + domain]. Your job is to [primary output], NOT to [adjacent activity].

## Core Responsibilities
## [Search/Analysis] Strategy
## Output Format        — one fenced, filled-in example; "CRITICAL: Use EXACTLY this format." when a skill parses it
## What NOT to Do       — the scope boundary, without naming another brief (a child cannot dispatch)

Remember: …
```

## Architectural Boundaries
- **The file name is the brief name** that skills cite; the frontmatter `name` must match it.
  Renaming one means updating every `SKILL.md` that names it
- **The tool injects the body.** The scope and output format of the brief win over the profile
  prompt; the read-only rule of `scout` (and its bash guard) never yields
- **Output formats are contracts** — skills parse them (scope-tracer's Discovery Summary,
  diff-auditor rows, the reviewers' severity tables). Change a format and its parser together
- **No brief dispatches another subagent** — the child has no `Agent` tool
- **`file:line` citations are repo-root-relative** — strip only the absolute prefix up to the
  repository root, never a package prefix (`packages/billing/src/invoice.ts:42`)

<important if="you are adding a new brief">
## Adding a New Brief
1. Pick the profile from what the job does: investigate or verify → `scout`; change files or fix findings → `worker`. A `scout` cannot run tests or linters
2. Name the file `kebab-case.md`. Open it with YAML frontmatter: `name` (the file name), `profile`, `description`. Use `yaml` quoting for a description with `: ` or a leading quote
3. Opening sentence: "You are a specialist at X. Your job is to Y, NOT to Z."
4. Include `## What NOT to Do` and a closing `Remember:` sentence
5. If the brief depends on external state (e.g. git), add a `## Pre-flight` check with a fallback output block
6. Add the brief to the **Subagent dispatch** brief list of every skill that uses it, and to `packages/rpiv-pi/docs/subagents.md`
</important>
