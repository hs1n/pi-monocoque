# skills/

## Monorepo Context
Lives inside `packages/rpiv-pi/`. Skills delegate to tools provided by sibling packages (the structured-question selector, todo tracker, web tools, etc.) — sibling source is at `../../<name>/`. New skill folders are picked up by Pi automatically via the `pi.skills: ["./skills"]` manifest field on Pi restart.

## Responsibility
User-invocable AI skill definitions. Each `SKILL.md` is a structured prompt injected as system context when a user runs `/skill:<name>`. Skills own multi-step orchestration logic: research, design, planning, implementation, annotation, test generation. Mostly prompt engineering, with a small set of executable helper scripts (Node `.mjs`) in `_shared/` (cross-skill) and per-skill `_helpers/` that skills shell out to at runtime via `node "${SKILL_DIR}/../_shared/<name>.mjs"`.

## Dependencies
- **Pi framework**: reads `"skills": ["./skills"]` from `package.json`; injects SKILL.md body as system context on invocation
- **Sibling plugins**: provide the tools skills call (`ask_user_question`, `todo`, `advisor`, `web_search`/`web_fetch`, the `Agent` dispatcher)
- **`extensions/rpiv-core/`**: session-time guidance/git-context injection; injects the session-start pipeline index (`pipeline-pointer.ts`) and warns when a bundled skill is shadowed (`skill-shadow.ts`)
- **`@hs1n/rpiv-args`**: substitutes `$N`/`$ARGUMENTS`/`$@`/`${@:N[:L]}` placeholders in skill bodies before they reach the agent loop; on the token path it also emits the raw argument string in a `Skill input:`-labeled trailer after the skill block so supplied input is never misread as empty (issue #89)

## Consumers
- **Users**: `/skill:<name>` invokes the matching skill. Most pipeline-stage/fanout skills declare `disable-model-invocation: true` — hidden from the model's skill list, they run only on explicit invocation; the model-visible set is the utility/annotation skills (annotate-guidance, changelog, code-review, commit, create-handoff, pr-triage, resume-handoff). A compact stage-command index injected at session start keeps hidden stages discoverable

## Module Structure
```
<skill-name>/SKILL.md             — One folder per skill. Folder name == frontmatter `name` == /skill:<name>.
<skill-name>/templates/           — Optional. Inter-skill contract: frontmatter fields and section names
                                    that downstream agents grep for. Read at runtime, never inlined.
<skill-name>/examples/            — Optional. Few-shot reference outputs. Cited by relative path with a
                                    "What makes this example good" annotation block.
<skill-name>/_helpers/            — Optional. Skill-private Node helpers (code-review's review-range.mjs,
                                    pr-triage's pr-fetch.mjs).
_shared/                          — Cross-skill Node helpers (now, git-changes, git-context, changelog-bootstrap,
                                    list-recent, slice-overlap, stitch-elaborations, reconcile-lint). Never inlined.
```

## SKILL.md Frontmatter Schema

```yaml
---
name: my-skill            # kebab-case; matches folder name; maps to /skill:my-skill
description: "What it does. Use when [trigger]."
argument-hint: "[what the user passes]"
allowed-tools: Bash(git *), Read, Glob, Grep   # restricts the tool set (may list Agent); omit to inherit everything
shell-timeout: 10         # seconds, for the body's shell blocks (rpiv-args; default 120s, 0 disables)
disable-model-invocation: true   # the norm for pipeline-stage/fanout skills; utility skills omit it
---
```

`allowed-tools` is LLM-facing prompt context — Pi does not parse the field, but the agent reads its own declared allowlist and follows it by convention. **Skills that need the `Agent` tool either list `Agent` explicitly** (`annotate-guidance`) **or omit the field entirely** to inherit the full tool surface (`code-review`, `frontend-design`).

## Agent Dispatch Convention

The `Agent` tool (`@hs1n/mono-subagent`) knows two profiles only: `scout` (read-only, parallel) and `worker` (writes files, one at a time). A specialised job is a **brief** in `_shared/briefs/` (see `.mono/guidance/packages/rpiv-pi/skills/_shared/briefs/architecture.md`). The brief sets the profile. The tool puts the brief's body into the child's system prompt. Every dispatching skill has a `## Subagent dispatch` section right after its H1 intro. Its first line lists the briefs: ``Briefs in this skill: `a`, `b`. "The `<brief>` agent" means …``. Then comes the call shape `Agent({ brief: "<brief>", description: "<3-5 word task>", prompt: "<task>" })`. Prose may then say "the `<brief>` agent". Never put a `_shared/briefs/` path or a "read this brief first" line in a skill. `skills/_shared/briefs.test.ts` fails on both.

At every `(parallel agents)` step, use simple prose — "Spawn the following agents in parallel using the Agent tool" — followed by per-agent `**Agent — <label>:**` blocks listing the brief, the prompt, and any inputs. Close the section with an explicit sync barrier ("Wait for ALL agents to complete before proceeding"). The dispatching model emits one assistant message with N parallel `Agent` tool_use blocks; the tool returns only when its child finishes, so the barrier holds.

Isolation comes from the tool: a child sees only its prompt plus project context files, loads no skills, and cannot dispatch another child — no caller-side flag is required.

## Skill Body Structure

```markdown
# Skill Title        ← H1 first — nothing precedes it

## Input             ← required-argument section; interactive skills wait, fanout skills "print an error and stop" (dispatch error)

[Workflow map]       ← bulleted step summary for multi-step skills

## Step 1: Name
1. Guard clause / bail-out first
2. Call `ask_user_question` tool for developer checkpoints (never prose "ask the user"):
   Question: "…", Header: "…", Options: ["Option A (Recommended)", "Option B"]

## Step 2: Spawn Agents (parallel agents)      ← "(parallel agents)" tag in heading
- brief: `codebase-analyzer`
- Prompt: "…"
Wait for ALL agents to complete before proceeding.  ← explicit sync barrier

## Important Notes   ← interactive skills' last section: ALWAYS/NEVER ordering rules and prohibitions
## Hard rules        ← the fanout family's last section instead (single-pass prohibitions)
```

## Fanout Skill Archetype

The sliced flow runs a second archetype — `design-slice`, `synthesize`, `grade`, `amend`, `elaborate`, plus `implement`'s single-phase fan-out lane. Conventions: single-pass with "No subagents. No self-review. No questions." (a downstream grade panel is the validation), flag-style arguments (`--dimension`, `--designs`, `--slices`, `--slice-verdicts`, `--upstream`), `disable-model-invocation: true`, terminal `## Hard rules` section, and machine-consumed artifacts written to `.mono/artifacts/verdicts|elaborations|slices/`. Dispatched per-unit by the calling skill — "Use as a fanout unit, not standalone." Bookending the fanout: `slice` produces the map the fanout is cut from and is interactive in fresh mode (`ask_user_question` forks + confirm-before-write; only RE-SLICE mode is non-interactive), and `design-review` runs once as a single fan-in `ask_user_question` checkpoint — neither is dispatched per-unit.

## Architectural Boundaries
- **NO tool logic in SKILL.md** — skills describe procedures; extensions provide tools
- **NO template content inlined** — when `templates/` exists, the skill reads it at runtime; never copy it inline
- **The upstream artifact is named in prose** — `description` and the body say which artifact a skill requires ("Always requires a [upstream] artifact"); there is no machine-readable chain declaration
- **Argument tokens are opt-in** — only present `$N`/`$ARGUMENTS`/`$@`/`${@:N[:L]}` if the skill needs them; without tokens, rpiv-args is byte-equivalent to Pi's built-in skill-block emitter

<important if="you are adding a new skill to this layer">
## Adding a New Skill
1. Create `<skill-name>/SKILL.md` with frontmatter: `name` (matches folder), `description`, `argument-hint`
2. Include `allowed-tools` only to restrict the tool set (list `Agent` in it if the skill dispatches agents); omit to inherit everything
3. If the skill requires an argument, add a `## Input` section after the H1 — interactive skills wait for the argument; fanout skills print an error and stop (dispatch error)
4. Multi-step skills: add a step map after the H1; use `## Step N:` headings
5. For parallel agent steps: append `(parallel agents)` to the heading; close with an explicit sync-barrier line
6. Developer checkpoints: use `ask_user_question` for 2-4 concrete options; `❓ Question:` free-text prefix for open-ended — one question at a time, wait for the answer before asking the next
7. Prohibitions and ordering rules go in `## Important Notes` (interactive) or `## Hard rules` (fanout) as the final section
8. If the skill produces structured artifacts consumed downstream, create a `templates/` subfolder and cite it as a runtime read
9. If output quality benefits from concrete examples, create an `examples/` subfolder and cite each with a "What makes this example good" annotation block
10. Pipeline skills: set `disable-model-invocation: true` and make the upstream artifact path the `argument-hint`
</important>
