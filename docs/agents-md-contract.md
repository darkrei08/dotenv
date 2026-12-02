# AGENTS.md size and shape contract

An `AGENTS.md` is an always-loaded working contract, not a handbook. Keep the shared rules in one delivered core, add only verified repository-specific facts, and put branch-specific procedures behind one clear pointer.

## Budget

| Part | Hard ceiling | Approximate token ceiling |
|---|---:|---:|
| Delivered shared core | 60 nonblank lines | 450 tokens |
| Per-repository delta | 80 nonblank lines | 600 tokens |
| Combined effective file | 140 nonblank lines | 1,050 tokens |

Count nonblank lines and estimate tokens from the rendered Markdown; budgets are ceilings, not targets. The combined cap prevents a small core from disguising a large repo file. If one file must carry the shared core and delta, count the whole file against the combined cap. Pi role prompts calibrate the intended scale: starter roles range from 280 bytes / 4 lines (`developer.md`) to 2,850 bytes / 51 lines (`companion.md`). The latter is a special tutor contract, not a target for general repo instructions.

## Required order

1. **Scope**: one sentence stating what this repository is and when this file applies.
2. **Verification**: exact, copyable commands for the smallest relevant check and the full required gate. State prerequisites or known environment-specific caveats inline.
3. **Invariants**: only verified requirements that protect compatibility, data, security, or release behavior; name exact files or boundaries.
4. **Conventions**: concise rules that are not reliably discoverable from source/config and change agent behavior.
5. **Pointers**: short triggers to the authoritative skill or document, stating when to read it.

Omit empty sections. Do not include an introduction, table of contents, repo history, generic coding advice, team directory, duplicate troubleshooting, long command explanations, task-specific plans, or more than one canonical statement of a rule. Never include copied vendor/setup boilerplate, generic model/tool explanations, or full skills and procedures. Never embed credentials, local machine paths, generated inventories, or stale measured state.

## What stays in this file

Keep only material needed on nearly every task: exact verification entry points; stable, non-obvious repo invariants; distinctions between tracked canonical config and runtime state; release/branch rules that would otherwise be missed; and concise conventions with a concrete behavioral effect. Every line must be actionable, testable, or a necessary trigger for a pointer.

## What gets a pointer

Put multi-step procedures, conditional workflows, extensive rationale, architecture tours, security threat models, contribution policy detail, review checklists, migration playbooks, platform matrices, and domain glossaries in their own skill or document. Point to the single authoritative location with a branch condition, for example: “For changes to `pi/agent/**`, read `pi/agent/AGENTS.md` before editing.” Do not paste the target's contents into the pointer. Use a skill for reusable task-specific procedures; use a document for stable reference material. Use scoped/nested instructions only when the harness actually loads them for the relevant path.

## Harness-provided context

The harness already supplies its own system instructions, tool descriptions, discovered skill descriptions, and conversation history; Pi assembles its base prompt with discovered context files and tools. Pi discovers `AGENTS.md` from the agent directory, working directory, and parents; each file applies in its directory and descendants. Skills advertise a name/description at startup and load their full instructions on demand. Therefore, a repo file must not restate the harness identity, available tools, generic safety or coding advice, skill contents, or conversation facts. Add only the repo-specific delta. A pointer to a skill is not a guarantee that every harness discovers it: verify the relevant skill distribution or give a usable document fallback where portability requires it.

`AGENTS.md` is plain Markdown, not a schema-enforced policy. The format does not guarantee execution or compliance; commands and behavioral requirements must be explicit, and actual enforcement belongs in tooling/hooks. Claude Code's current guidance recommends under 200 lines for `CLAUDE.md`; this contract is intentionally tighter because the entire instruction file is loaded as context on every applicable run. Claude's auto-memory limit (first 200 lines or 25 KB of `MEMORY.md`) is a separate mechanism, not the `AGENTS.md` limit.

## Worked shapes

These are example deltas, not full shared-core copies. All fit the 80-line / 600-token delta cap; common rules such as the branch model belong in the delivered core, not repeated below.

### Pi configuration repository (about 18 lines / 105 tokens)

```markdown
# Scope
Pi's versioned user configuration and installer; applies to this repository.

## Verify
- `bash check-config.sh`
- `node --test agents/*.test.mjs pi/agent/extensions/*.test.mjs`

## Invariants
- `pi/agent/models.json` and `pi/agent/settings.json` are canonical; never copy live credentials or sessions.
- Installer changes must preserve live Pi runtime state.

## Conventions
- Verify edits against the tracked config, not assumptions about `~/.pi/agent`.

## Pointers
- For model routes or role changes, read `REVIEW_RULES.md` before editing.
- For installer changes, follow `CONTRIBUTING.md`'s container matrix.
```

### Application repository (about 16 lines / 95 tokens)

```markdown
# Scope
The Acme web application; applies across the repository.

## Verify
- `npm test`
- `npm run build`

## Invariants
- Public API responses retain the documented JSON envelope.
- Database changes require a reversible migration.

## Conventions
- Route handlers validate input before calling domain services.

## Pointers
- For schema changes, follow `docs/database-migrations.md`.
- For UI changes, read `docs/accessibility.md` and run its browser checks.
```

### Library repository (about 15 lines / 90 tokens)

```markdown
# Scope
The `@acme/parse` public library; applies to source, tests, and package metadata.

## Verify
- `npm test`
- `npm run typecheck`
- `npm pack --dry-run`

## Invariants
- Preserve the documented public exports and supported Node.js range.
- Runtime dependencies require explicit review; do not add one for a small helper.

## Conventions
- Add a regression test for every parser behavior change.

## Pointers
- For compatibility policy, read `docs/supported-runtimes.md`.
- For releases, follow `docs/releasing.md`.
```

## Sources

- Pi 1.7.0 [Configuration: Context files](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/configuration.md): discovery across agent dir, working directory, and parents; files apply below their directory.
- Pi 1.7.0 [How Pi Works: Context](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/how-pi-works.md): context files, tools, skill descriptions, and on-demand full skill instructions.
- Pi [Skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md): skill descriptions are loaded at startup, full instructions on demand.
- [AGENTS.md format](https://agents.md/) and [official repository README](https://github.com/agentsmd/agents.md): open Markdown format; no required schema.
- [Claude Code memory documentation](https://code.claude.com/docs/en/memory): concise instructions, recommend under 200 lines; procedures/path-specific rules can be disclosed; auto-memory has a separate 200-line-or-25-KB index limit.
- Local writing guidance: `/root/.agents/skills/writing-for-agents/SKILL.md` (context pointers, progressive disclosure, pruning) and `/root/.agents/skills/cognitive-doc-design/SKILL.md` (answer-first structure, chunking, recognition).
- Local calibration: `/root/git/fork/vekexasia/pi-ext-roles/starter/roles/*.md`, measured at 280-2,850 bytes and 4-51 lines.
