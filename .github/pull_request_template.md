## Summary

<!-- Problem, solution, and the linked issue when required. See CONTRIBUTING.md for policy. -->

## Validation

- [ ] `bash -n setup_env.sh check-config.sh agents/install-agent-extensions.sh` passed.
- [ ] `bash check-config.sh` passed.
- [ ] `node --test agents/*.test.mjs pi/agent/extensions/*.test.mjs tests/medium-effort-policy.test.mjs` passed.
- [ ] `git diff --check` passed.

**Commands/results:** <!-- Paste the commands and their outcome. Name any test that fails for a reason you did not cause, with its evidence. -->

**Container rows (script, installer or packaging changes only):** <!-- Image tag, exact command, exit code, proving output. Mark rows you did not run as not run. -->

**Documentation/configuration impact and compatibility limitations:** <!-- Which docs/*.md page changed; README.md only for top-level user-visible changes. State pending validation explicitly. -->
