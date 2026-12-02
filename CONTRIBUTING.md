# Contributing to dotenv

This file is also the template for other repositories: the policy below is written for dotenv, and the marked block in [Porting this file](#porting-this-file) lists what to replace. Derived from the Pi Atelier contribution policy.

## Before you start

- Open an issue before non-trivial work: new behaviour, configuration, install-step, public/runtime integration, or architecture changes. Docs-only typos and narrowly scoped obvious bug fixes may go straight to a PR; ask in an issue when unsure.
- One PR carries one coherent change. Rebase on current `main` before review.
- Do not change `pi/agent/models.json`, `pi/agent/settings.json`, `pi/agent/pi-ext-roles/settings.json` or `.gga` unless the agreed issue requires it. Those files carry user-approved routes and must not be silently altered; see [REVIEW_RULES.md](REVIEW_RULES.md).
- `REVIEW_RULES.md` is the review authority for this repository. It outranks generic style advice.

```bash
git clone https://github.com/darkrei08/dotenv.git ~/git/personale/dotenv
cd ~/git/personale/dotenv
git switch -c <type>/<short-description> origin/main
```

Requirements: Linux or WSL2 on the Arch/Omarchy or Debian/Ubuntu families, and Node.js `>= 22.19` with `npm`/`npx` on `PATH`. `setup_env.sh` uses `sudo` for system packages. A full run also needs `git` and, for the container rows below, Docker.

## Validation gate

Run the whole gate before opening or updating a PR, including docs-only changes:

```bash
bash -n setup_env.sh check-config.sh agents/install-agent-extensions.sh
bash check-config.sh
node --test agents/*.test.mjs pi/agent/extensions/*.test.mjs tests/medium-effort-policy.test.mjs
bun test pi/agent/extensions   # needs `bun install` in pi/agent first, see below
git diff --check
```

The Bun row needs the workflow modules' dependencies. `pi/agent/package.json` is the manifest for them and `pi/agent/node_modules` is git-ignored, so run `bun install` in `pi/agent` once per checkout (and again after a dependency change there) before the test command.

Notes that keep results honest:

- `check-config.sh` compares the tracked canonical files with the live `~/.pi/agent` tree. On a host that keeps its own model matrix or fork channel, run `ALLOW_LIVE_DRIFT=1 bash check-config.sh`; the canonical files are still validated strictly, the live comparison is reported as advisory.
- A test that fails for a reason your change did not cause is named in the PR with its evidence, never reported as a pass and never silently dropped from the command.
- `bash -n` catches syntax, not behaviour. A change that touches `setup_env.sh` or any installer path needs the container matrix below.
- `.gitattributes` normalizes every text file to LF in the repository and keeps `*.ps1`, `*.cmd` and `*.bat` at CRLF, so a Linux, macOS or Windows checkout sees the same bytes and the diff check reports real trailing whitespace only. It covers committed changes, so run it again for uncommitted edits.

### Container matrix for script, installer and packaging changes

`setup_env.sh`, `check-config.sh`, `agents/*.sh`, `agents/link-skills.mjs` and anything that resolves an OS path must be exercised in containers, not only on the development host:

```bash
docker run --rm -v "$PWD:/w:ro" -w /w debian:13 sh -ce 'apt-get update -qq && apt-get install -y -qq git curl diffutils >/dev/null && bash check-config.sh'
docker run --rm -v "$PWD:/w:ro" -w /w archlinux:latest sh -ce 'pacman -Sy --noconfirm --quiet git curl diffutils >/dev/null && bash check-config.sh'
```

Record image tag, exact command, exit code and the proving output in the PR. Rows you could not run stay listed as not run. "Should work" and a green unit suite are not verification.

## Pull requests

Use the repository PR template. It asks for the problem, the solution, the linked issue, the commands you ran with their results, and any configuration, documentation or compatibility impact.

- Update the affected `docs/*.md` page in the same PR. `README.md` gets a row only when the change alters what a user sees at the top level.
- State pending validation explicitly. Do not describe unrun checks as passing.
- Conventional commit subjects are optional; commit messages must say what changed and why.
- Maintainers own merging and releases. Contributors must not publish packages, bump versions, create tags or releases, or edit publishing credentials. `.github/workflows/auto-release.yml` tags `main` on merge; do not tag by hand.

## What a good change looks like here

- The smallest diff that fully solves the problem. No speculative options, wrappers or "for later" code.
- Existing behaviour and user integrations are preserved unless the issue says otherwise; the must-not-break list is in [REVIEW_RULES.md](REVIEW_RULES.md).
- Cross-file parity holds: a package added to `pi/agent/settings.json` appears in `pi/agent/npm/package.json`, role `extensions` globs point at installed packages, and `pi/agent/pi-packages.txt` matches what is actually installed.
- New non-trivial logic (a branch, a loop, a parser, a path resolver) leaves at least one small test or an assert-based self-check. A shortcut with a known limit gets a `shortcut:` comment naming the limit and when to upgrade.
- Behaviour claims come with the command that proves them.

## Porting this file

Copy this file into another repository and replace only these parts:

1. **Title and clone block**: repository name, URL, default branch, required toolchain.
2. **Validation gate**: the repository's own commands. Keep the structure (syntax check, config/consistency check, tests, diff check) even when the commands differ.
3. **Container matrix**: keep the section only when the repository ships scripts, installers or packaging; otherwise delete it and say what the manual check is.
4. **Must-not-break list**: point to the repository's own review rules or conventions file, or inline the list when there is none.
5. **Release ownership**: how releases happen here (tag on merge, manual tag, none) and what a contributor must not do.

Everything else is policy that holds for any repository: issue-first, one coherent change, a full gate before review, explicit pending validation, maintainers own release. Keep the wording stable so the file can be diffed across repositories.

Skills repositories use the same file with one addition: a change to a `SKILL.md` must state which harnesses read it and prove the skill still resolves through the linker (`node agents/link-skills.mjs --verify`) before review.
