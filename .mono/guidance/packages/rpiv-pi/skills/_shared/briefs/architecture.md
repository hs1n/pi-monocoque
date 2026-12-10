# skills/_shared/briefs/

## Responsibility
Subagent briefs: one operating playbook per specialised job (locate, analyze, connect, audit,
verify, fetch externally). A brief is NOT an agent. Skills dispatch the `Agent` tool of
`@hs1n/mono-subagent` with one of its four PDCA roles and tell the child to read the brief
first:

```typescript
Agent({
  subagent_type: "plan",
  description: "analyze services",
  prompt: "Read ${SKILL_DIR}/../_shared/briefs/codebase-analyzer.md first and follow it as your brief.\n\nAnalyze src/services/ in detail. …",
})
```

`${SKILL_DIR}` is substituted by rpiv-args when the skill is invoked, so the child receives an
absolute path. Each dispatching `SKILL.md` carries a **Subagent dispatch** section that maps the
briefs it uses to their roles.

## Role per brief
- `plan` (investigate, read-only): codebase-locator, codebase-analyzer, codebase-pattern-finder,
  integration-scanner, scope-tracer, precedent-locator, artifacts-locator, artifacts-analyzer,
  web-search-researcher
- `check` (verify, read-only): claim-verifier, diff-auditor, peer-comparator, slice-verifier,
  artifact-code-reviewer, artifact-coverage-reviewer
- `do` / `act`: no brief today

The role decides the tools (see `.mono/guidance/packages/mono-subagent/architecture.md`). A
brief may narrow them in prose (locators: "do not read file bodies") but never widen them.

## Brief Pattern

```markdown
# Brief: codebase-locator

Dispatch role: `plan`. One-line caller-facing description.

(standard paragraph: a brief is a playbook, its scope and output format win, the role's
read-only rule never yields)

---

You are a specialist at [ONE action + domain]. Your job is to [primary output], NOT to [adjacent activity].

## Core Responsibilities
## [Search/Analysis] Strategy
## Output Format        — one fenced, filled-in example; "CRITICAL: Use EXACTLY this format." when a skill parses it
## What NOT to Do       — the scope boundary, without naming another brief (a child cannot dispatch)

Remember: …
```

## Architectural Boundaries
- **The file name is the brief name** that skills cite; renaming one means updating every
  `SKILL.md` that points at it
- **Output formats are contracts** — skills parse them (scope-tracer's Discovery Summary,
  diff-auditor rows, the reviewers' severity tables). Change a format and its parser together
- **No brief dispatches another subagent** — the child has no `Agent` tool
- **`file:line` citations are repo-root-relative** — strip only the absolute prefix up to the
  repository root, never a package prefix (`packages/billing/src/invoice.ts:42`)

<important if="you are adding a new brief">
## Adding a New Brief
1. Pick the role from what the job does: investigate → `plan`, verify → `check`, change files → `do`, fix check findings → `act`
2. Name the file `kebab-case.md`, open with `# Brief: <name>` and the `Dispatch role:` line
3. Opening sentence: "You are a specialist at X. Your job is to Y, NOT to Z."
4. Include `## What NOT to Do` and a closing `Remember:` sentence
5. If the brief depends on external state (e.g. git), add a `## Pre-flight` check with a fallback output block
6. Add the brief to the **Subagent dispatch** table of every skill that uses it, and to `packages/rpiv-pi/docs/subagents.md`
</important>
