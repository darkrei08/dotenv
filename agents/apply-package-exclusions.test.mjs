import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HELPER = join(dirname(fileURLToPath(import.meta.url)), "apply-package-exclusions.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "apply-package-exclusions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const canonical = join(root, "canonical.json");
  const live = join(root, "live.json");
  writeFileSync(
    canonical,
    `${JSON.stringify(
      {
        packages: [
          { source: "npm:gentle-pi", extensions: ["-extensions/quiet-tools.ts", "-extensions/gentle-ai.ts"] },
          { source: "npm:pi-vim" },
        ],
        enabledModels: ["canonical/only"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    live,
    `${JSON.stringify(
      {
        packages: [
          { source: "npm:gentle-pi", extensions: ["-extensions/quiet-tools.ts"] },
          "npm:pi-vim",
          { source: "npm:operator-only", extensions: ["+extensions/keep.ts"] },
        ],
        enabledModels: ["cliproxyapi/gpt-6-luna"],
        defaultProvider: "cliproxyapi",
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  return { canonical, live };
}

function run(canonical, live) {
  return spawnSync(process.execPath, [HELPER, "--canonical", canonical, "--live", live], { encoding: "utf8" });
}

test("applies the canonical selectors and keeps host-owned settings", (t) => {
  const { canonical, live } = fixture(t);
  const result = run(canonical, live);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /applied canonical package selectors/);

  const applied = JSON.parse(readFileSync(live, "utf8"));
  assert.deepEqual(applied.packages[0], {
    source: "npm:gentle-pi",
    extensions: ["-extensions/quiet-tools.ts", "-extensions/gentle-ai.ts"],
  });
  // A canonical package with no selectors leaves the host pin untouched, and an
  // operator-only package and host state stay untouched too.
  assert.equal(applied.packages[1], "npm:pi-vim");
  assert.deepEqual(applied.packages[2].extensions, ["+extensions/keep.ts"]);
  assert.deepEqual(applied.enabledModels, ["cliproxyapi/gpt-6-luna"]);
  assert.equal(applied.defaultProvider, "cliproxyapi");
  assert.equal(statSync(live).mode & 0o777, 0o600);
});

test("keeps a version pin when the canonical package has no selectors", (t) => {
  const { canonical, live } = fixture(t);
  const canonicalDoc = JSON.parse(readFileSync(canonical, "utf8"));
  canonicalDoc.packages.push({ source: "npm:pi-vcc", extensions: ["-extensions/tps.ts"] });
  writeFileSync(canonical, `${JSON.stringify(canonicalDoc, null, 2)}\n`);
  const liveDoc = JSON.parse(readFileSync(live, "utf8"));
  liveDoc.packages[1] = "npm:pi-vim@^0.14.2";
  writeFileSync(live, `${JSON.stringify(liveDoc, null, 2)}\n`);

  const result = run(canonical, live);
  assert.equal(result.status, 0, result.stderr);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  // The host's version pin survives untouched; the missing package is recorded.
  assert.equal(applied.packages[1], "npm:pi-vim@^0.14.2");
  // A canonical object package is recorded even when the host never had it.
  assert.deepEqual(applied.packages.at(-1), { source: "npm:pi-vcc", extensions: ["-extensions/tps.ts"] });
});

test("removes a repository-owned selector the canonical file dropped", (t) => {
  const { canonical, live } = fixture(t);
  const canonicalDoc = JSON.parse(readFileSync(canonical, "utf8"));
  canonicalDoc.packages[0].skills = ["skill-a"];
  writeFileSync(canonical, `${JSON.stringify(canonicalDoc, null, 2)}\n`);
  const liveDoc = JSON.parse(readFileSync(live, "utf8"));
  liveDoc.packages[0].skills = ["skill-a"];
  writeFileSync(live, `${JSON.stringify(liveDoc, null, 2)}\n`);
  assert.equal(run(canonical, live).status, 0);

  const trimmed = JSON.parse(readFileSync(canonical, "utf8"));
  delete trimmed.packages[0].skills;
  writeFileSync(canonical, `${JSON.stringify(trimmed, null, 2)}\n`);
  assert.equal(run(canonical, live).status, 0);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  assert.deepEqual(applied.packages[0].skills, []);
});

test("updates every duplicate entry of the same package", (t) => {
  const { canonical, live } = fixture(t);
  const liveDoc = JSON.parse(readFileSync(live, "utf8"));
  liveDoc.packages.push({ source: "npm:gentle-pi@^2.0.0", extensions: ["-extensions/stale.ts"] });
  writeFileSync(live, `${JSON.stringify(liveDoc, null, 2)}\n`);

  assert.equal(run(canonical, live).status, 0);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  const selectors = ["-extensions/quiet-tools.ts", "-extensions/gentle-ai.ts"];
  assert.deepEqual(applied.packages[0].extensions, selectors);
  assert.deepEqual(applied.packages.at(-1).extensions, selectors);
  assert.equal(applied.packages.at(-1).source, "npm:gentle-pi@^2.0.0");
});

test("matches a git branch pin containing a slash and keeps it", (t) => {
  const { canonical, live } = fixture(t);
  writeFileSync(canonical, `${JSON.stringify({ packages: [{ source: "git:github.com/vekexasia/x", extensions: ["-extensions/extra.ts"] }] })}\n`);
  writeFileSync(live, `${JSON.stringify({ packages: [{ source: "git:github.com/vekexasia/x@feat/branch", extensions: [] }] })}\n`);

  assert.equal(run(canonical, live).status, 0);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  // One entry: the selectors land on the pinned copy instead of a second, unpinned one.
  assert.equal(applied.packages.length, 1);
  assert.equal(applied.packages[0].source, "git:github.com/vekexasia/x@feat/branch");
  assert.deepEqual(applied.packages[0].extensions, ["-extensions/extra.ts"]);
});

test("keeps a scoped npm source while matching its canonical entry", (t) => {
  const { canonical, live } = fixture(t);
  const source = "npm:@router-for-me/pi-cliproxyapi-provider";
  writeFileSync(canonical, `${JSON.stringify({ packages: [{ source, extensions: ["-extensions/tps.ts"] }] })}\n`);
  writeFileSync(live, `${JSON.stringify({ packages: [source] })}\n`);

  assert.equal(run(canonical, live).status, 0);
  const applied = JSON.parse(readFileSync(live, "utf8"));
  assert.equal(applied.packages.length, 1);
  assert.deepEqual(applied.packages[0], { source, extensions: ["-extensions/tps.ts"], skills: [] });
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

test("fails closed on invalid JSON or missing arguments", (t) => {
  const { canonical, live } = fixture(t);
  writeFileSync(live, "{ not json");
  const invalidLive = run(canonical, live);
  assert.equal(invalidLive.status, 1);
  assert.match(invalidLive.stderr, /invalid JSON/);
  assert.equal(readFileSync(live, "utf8"), "{ not json");

  const missing = spawnSync(process.execPath, [HELPER, "--canonical", canonical], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /both --canonical and --live are required/);
});
