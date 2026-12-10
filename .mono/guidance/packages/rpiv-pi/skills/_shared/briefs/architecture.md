# skills/_shared/briefs/

## Responsibility
Subagent briefs: one operating playbook per specialised job (locate, analyze, connect, audit,
verify, fetch externally). A brief is NOT an agent. Skills dispatch the `Agent` tool of
`@hs1n/mono-subagent` with one of its two profiles and tell the child to read the brief
first:

```typescript
Agent({
  subagent_type: "scout",
  description: "analyze services",
  prompt: "Read ${SKILL_DIR}/../_shared/briefs/codebase-analyzer.md first and follow it as your brief.\n\nAnalyze src/services/ in detail. …",
})
```

`${SKILL_DIR}` is substituted by rpiv-args when the skill is invoked, so the child receives an
absolute path. Each dispatching `SKILL.md` carries a **Subagent dispatch** section. One line in it
lists the briefs that the skill uses and their profile.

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
# Brief: codebase-locator

Dispatch profile: `scout`. One-line caller-facing description.

(standard paragraph: a brief is a playbook, its scope and output format win, the profile's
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
1. Pick the profile from what the job does: investigate or verify → `scout`; change files or fix findings → `worker`. A `scout` cannot run tests or linters
2. Name the file `kebab-case.md`, open with `# Brief: <name>` and the `Dispatch profile:` line
3. Opening sentence: "You are a specialist at X. Your job is to Y, NOT to Z."
4. Include `## What NOT to Do` and a closing `Remember:` sentence
5. If the brief depends on external state (e.g. git), add a `## Pre-flight` check with a fallback output block
6. Add the brief to the **Subagent dispatch** brief list of every skill that uses it, and to `packages/rpiv-pi/docs/subagents.md`
</important>
