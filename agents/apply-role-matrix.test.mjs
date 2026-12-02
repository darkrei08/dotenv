import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HELPER = join(dirname(fileURLToPath(import.meta.url)), "apply-role-matrix.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "apply-role-matrix-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const canonical = join(root, "canonical.json");
  const live = join(root, "live.json");
  writeFileSync(
    canonical,
    `${JSON.stringify(
      {
        modelAliases: { developer: "opencode-go/deepseek-v4.1-flash:high", reviewer: "cliproxyapi/gpt-6-sol:high" },
        tools: ["canonical-only"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    live,
    `${JSON.stringify(
      {
        modelAliases: { developer: "stale/route:low" },
        enabledModels: ["cliproxyapi/gpt-6-luna"],
        defaultProvider: "cliproxyapi",
        tools: ["live-only"],
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  return { root, canonical, live };
}

function run(canonical, live) {
  return spawnSync(process.execPath, [HELPER, "--canonical", canonical, "--live", live], { encoding: "utf8" });
}

test("applies the canonical role settings and keeps host-owned keys", (t) => {
  const { canonical, live } = fixture(t);
  const first = run(canonical, live);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /applied canonical role settings/);

  const applied = JSON.parse(readFileSync(live, "utf8"));
  assert.deepEqual(applied.modelAliases, {
    developer: "opencode-go/deepseek-v4.1-flash:high",
    reviewer: "cliproxyapi/gpt-6-sol:high",
  });
  assert.deepEqual(applied.enabledModels, ["cliproxyapi/gpt-6-luna"]);
  assert.equal(applied.defaultProvider, "cliproxyapi");
  assert.deepEqual(applied.tools, ["canonical-only"]);
  assert.equal(statSync(live).mode & 0o777, 0o600);
});

test("syncs the repository-owned skills and extensions lists", (t) => {
  const { root, canonical, live } = fixture(t);
  const canonicalDoc = JSON.parse(readFileSync(canonical, "utf8"));
  canonicalDoc.skills = ["/root/.agents/skills/a", "/root/.agents/skills/b"];
  canonicalDoc.extensions = ["extensions/a.ts"];
  writeFileSync(canonical, `${JSON.stringify(canonicalDoc, null, 2)}\n`);
  const liveDoc = JSON.parse(readFileSync(live, "utf8"));
  liveDoc.skills = ["/root/.agents/skills/a"];
  delete liveDoc.extensions;
  writeFileSync(live, `${JSON.stringify(liveDoc, null, 2)}\n`);

  assert.equal(run(canonical, live).status, 0);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  assert.deepEqual(applied.skills, canonicalDoc.skills);
  assert.deepEqual(applied.extensions, canonicalDoc.extensions);
  assert.equal(applied.defaultProvider, "cliproxyapi");
  assert.equal(readFileSync(join(root, "live.json"), "utf8").includes("live-only"), false);
});

test("a second rerun changes nothing", (t) => {
  const { canonical, live } = fixture(t);
  assert.equal(run(canonical, live).status, 0);
  const afterFirst = readFileSync(live, "utf8");
  const firstStat = statSync(live);

  const second = run(canonical, live);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already applied/);
  assert.equal(readFileSync(live, "utf8"), afterFirst);
  assert.equal(statSync(live).mtimeMs, firstStat.mtimeMs);
});

test("a host that already matches is left untouched", (t) => {
  const { canonical, live } = fixture(t);
  const canonicalDoc = JSON.parse(readFileSync(canonical, "utf8"));
  writeFileSync(
    live,
    `${JSON.stringify(
      { modelAliases: canonicalDoc.modelAliases, tools: canonicalDoc.tools, defaultProvider: "cliproxyapi" },
      null,
      2,
    )}\n`,
  );
  const before = statSync(live);
  const result = run(canonical, live);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /already applied/);
  assert.equal(statSync(live).mtimeMs, before.mtimeMs);
});

test("fails closed on invalid JSON, a non-object alias map or missing arguments", (t) => {
  const { canonical, live } = fixture(t);
  writeFileSync(live, "{ not json");
  const invalidLive = run(canonical, live);
  assert.equal(invalidLive.status, 1);
  assert.match(invalidLive.stderr, /invalid JSON/);
  assert.equal(readFileSync(live, "utf8"), "{ not json");

  writeFileSync(canonical, `${JSON.stringify({ modelAliases: ["nope"] })}\n`);
  writeFileSync(live, `${JSON.stringify({ modelAliases: { developer: "stale/route:low" } })}\n`);
  const invalidCanonical = run(canonical, live);
  assert.equal(invalidCanonical.status, 1);
  assert.match(invalidCanonical.stderr, /modelAliases must be an object/);

  const missing = spawnSync(process.execPath, [HELPER, "--canonical", canonical], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /both --canonical and --live are required/);
});

test("setup_env.sh applies the canonical role settings before verifying them", () => {
  const setupPath = join(dirname(dirname(fileURLToPath(import.meta.url))), "setup_env.sh");
  const setup = readFileSync(setupPath, "utf8");
  const call = setup.indexOf("agents/apply-role-matrix.mjs");
  const verify = setup.indexOf("role settings differ from canonical settings after sync");
  assert.ok(call > 0, "sync_pi must call the role-matrix helper");
  assert.ok(verify > call, "the canonical role settings must be applied before the verification");
  assert.match(setup, /keeping live pi-ext-roles\/settings\.json; applying the canonical role settings/);
});
