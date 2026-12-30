# 01: ADR — the goal loop is a verification contract, not an orchestration layer

**What to build:** A decision record in `docs/adr/`. It states why the extended `mono-goal` loop
does not bring back the runtime that ADR-0005 removed. The record also decides the shape of the
goal data in `mono-desk-store`. The spec is `.scratch/goal-verification-loop/spec.md`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `docs/adr/0018-the-goal-loop-is-a-verification-contract.md` exists and uses the format of the other ADRs.
- [x] It states the boundary: `mono-goal` judges criteria, counts the budget and stops. It does not plan, split work or dispatch subagents.
- [x] It names ADR-0005 and states which parts of the removed runtime stay removed (stages, gates, run journal).
- [x] It records the new dependency `mono-goal` → `mono-desk-store` and refers to ADR-0001.
- [x] It decides the schema shape and gives the reason. The two choices are: a new goal table, linked to a workstream by name, or new columns on the workstream.
- [x] It records that the judge model must differ from the session model, and that a missing judge model gives `unknown`.
- [x] `CONTEXT.md` gets the new terms that the spec uses, for example **goal**, **criterion** and **owner session**, if the ADR keeps them.

## Comments

**Outcome.** Written as `docs/adr/0018-the-goal-loop-is-a-verification-contract.md`. Schema: two new
tables, `goals` and `goal_verdicts`. A goal names its workstream by name. The workstream gets no new
columns, because any agent can rewrite it with `desk track`. `CONTEXT.md` has a new `### Goals`
section: **goal**, **criterion**, **verdict**, **owner session**.
