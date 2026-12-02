import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const aliases = JSON.parse(readFileSync(new URL("pi/agent/pi-ext-roles/settings.json", root), "utf8")).modelAliases;
const ha = JSON.parse(readFileSync(new URL("pi/agent/ha-failover.example.json", root), "utf8"));

function resolveModel(reference, seen = []) {
  const match = reference.match(/^(.*?)(?::(off|minimal|low|medium|high|xhigh|max))?$/);
  const [, name, effort] = match;
  if (name.includes("/")) return { model: name, effort };
  assert.ok(!seen.includes(name), `Alias cycle: ${[...seen, name].join(" -> ")}`);
  assert.equal(typeof aliases[name], "string", `Missing alias: ${name}`);
  const resolved = resolveModel(aliases[name], [...seen, name]);
  return { model: resolved.model, effort: effort ?? resolved.effort };
}

test("orchestration package is pinned to the reviewed v1.2.6 commit", () => {
  const source = "git:github.com/darkrei08/pi-herdr-orchestration@e8e52d3a358f036f5cb2bcb517b0abe572d3d216";
  const settings = JSON.parse(readFileSync(new URL("pi/agent/settings.json", root), "utf8"));
  assert.ok(settings.packages.includes(source));
  assert.ok(readFileSync(new URL("pi/agent/pi-packages.txt", root), "utf8").split("\n").includes(source));
});

test("active routes are present as plain strings and escaped regexes, old routes are absent", () => {
  const routes = [
    "opencode-go/deepseek-v4.1-flash",
    "opencode-go/deepseek-v4-pro",
    "cliproxyapi/gemini-4-hydrogen-xhigh",
    "cliproxyapi/go/deepseek-v4.1-flash",
    "cliproxyapi/gpt-6-sol",
    "cliproxyapi/gpt-6-sol",
    "cliproxyapi/gpt-6-luna",
  ];
  const activeFiles = [
    ".gga",
    "check-config.sh",
    "pi/agent/pi-ext-roles/settings.json",
    "pi/agent/ha-failover.example.json",
    "tests/medium-effort-policy.test.mjs",
  ];
  for (const file of activeFiles) {
    const content = readFileSync(new URL(file, root), "utf8");
    if (file === ".gga") {
      assert.ok(content.includes("cliproxyapi/gpt-6-sol:high"), `${file}: missing plain PRO route`);
    }
    if (file === "tests/medium-effort-policy.test.mjs") continue;
    for (const route of routes) {
      if (!content.includes(route)) continue;
      const escaped = route.replaceAll(".", "\\.");
      assert.match(content, new RegExp(escaped), `${file}: escaped regex must match ${route}`);
      assert.ok(content.includes(route), `${file}: plain route ${route} is missing`);
    }
    for (const oldRoute of ["antigravity", "gemini-3.8-flash-tiered", "gemini-3.5-flash-lite", "claude-sonnet-4-6", "claude-opus-4-6-thinking"]) {
      assert.ok(!content.includes(oldRoute), `${file}: old route ${oldRoute} is still active`);
    }
  }
  assert.ok([...new Set(Object.entries(aliases).filter(([name]) => name !== "scout-model").map(([, route]) => route.split(":")[0]))].every((route) => routes.includes(route)));
  for (const route of ["opencode-go/deepseek-v4.1-flash", "cliproxyapi/gemini-4-hydrogen-xhigh"]) {
    const escaped = route.replaceAll(".", "\\.");
    assert.ok(new RegExp(escaped).test(JSON.stringify(aliases)), `${route}: escaped regex must match aliases`);
    assert.match(readFileSync(new URL("check-config.sh", root), "utf8"), new RegExp(escaped), `${route}: escaped regex must match check-config.sh`);
  }
});

test("managed aliases, roles and GGA resolve to the configured model matrix", () => {
  const expected = {
    "scout-model": { model: "opencode-go/deepseek-v4.1-flash", effort: "high" },
    "developer-model": { model: "opencode-go/deepseek-v4.1-flash", effort: "high" },
    "architect-model": { model: "opencode-go/deepseek-v4-pro", effort: "high" },
    "security-model": { model: "cliproxyapi/gemini-4-hydrogen-xhigh", effort: undefined },
    "qa-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "release-model": { model: "opencode-go/deepseek-v4-pro", effort: "high" },
    "sre-model": { model: "opencode-go/deepseek-v4-pro", effort: "high" },
    "verifier-model": { model: "cliproxyapi/gemini-4-hydrogen-xhigh", effort: undefined },
    "companion-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "low" },
    "data-engineer-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "debugger-model": { model: "opencode-go/deepseek-v4-pro", effort: "high" },
    "market-researcher-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "marketing-strategist-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "product-designer-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "technical-writer-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "low" },
    "visual-designer-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "tests-expert-model": { model: "opencode-go/deepseek-v4.1-flash", effort: "high" },
    "researcher-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "high" },
    "summarizer-model": { model: "cliproxyapi/go/deepseek-v4.1-flash", effort: "low" },
    "oracle-model": { model: "cliproxyapi/gemini-4-hydrogen-xhigh", effort: undefined },
    "reviewer-model": { model: "cliproxyapi/gemini-4-hydrogen-xhigh", effort: undefined }
  };
  assert.deepEqual(JSON.parse(readFileSync(new URL("pi/agent/settings.json", root), "utf8")).defaultTools, ["+tool_search"]);
  for (const [name, expectedModel] of Object.entries(expected)) {
    assert.deepEqual(resolveModel(name), expectedModel, `${name}: unexpected route`);
  }
  const roles = new URL("pi/agent/pi-ext-roles/roles/", root);
  for (const name of readdirSync(roles).filter((name) => name.endsWith(".md"))) {
    const content = readFileSync(new URL(name, roles), "utf8");
    const model = content.match(/^model:\s*(\S+)\s*$/m)?.[1];
    assert.ok(model, `${name}: missing model declaration`);
    assert.equal(model, `${name.slice(0, -3)}-model`, `${name}: role must use its role-named alias`);
    const { model: route, effort } = resolveModel(model);
    assert.ok(["off", "low", "medium", "high", "xhigh"].includes(effort) ||
      (effort === undefined && /-(off|minimal|low|medium|high|xhigh|max)$/.test(route)), `${name}: unsupported effort`);
  }
  const gga = readFileSync(new URL(".gga", root), "utf8").match(/^PROVIDER="kilo:([^"]+)"$/m)?.[1];
  assert.ok(gga, "GGA must keep its Pi bridge provider");
  const ggaRoute = resolveModel(gga);
  assert.deepEqual(ggaRoute, { model: "cliproxyapi/gpt-6-sol", effort: "high" }, "GGA must use the dedicated reviewer HA route");
  assert.ok(ha.groups.reviewer.entries.some((entry) => entry.id === ggaRoute.model), "GGA must use the exact reviewer HA model");
});

test("configuration checker accepts the matrix and rejects mismatched GGA effort without writes", () => {
  const fixture = mkdtempSync(join(tmpdir(), "pi-medium-policy-"));
  try {
    for (const file of ["check-config.sh", "setup_env.sh", ".gga", "pi/agent", "agents/gga-pi", "agents/skills.manifest.json"]) {
      mkdirSync(dirname(join(fixture, file)), { recursive: true });
      cpSync(new URL(file, root), join(fixture, file), { recursive: true });
    }
    const run = () => spawnSync("bash", [join(fixture, "check-config.sh")], {
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: join(fixture, "pi/agent") },
      timeout: 10000,
    });
    const valid = run();
    assert.equal(valid.status, 0, valid.stdout + valid.stderr);
    assert.equal(valid.stderr, "");
    assert.equal(valid.stdout, `config check passed: ${fixture}/pi/agent/settings.json and ${fixture}/setup_env.sh\n`);

    // Verify distinct source vs live behavior: live may have different subagent models or packages,
    // but as long as modelAliases/tools/extensions/skills and package source/extensions match the checker rules,
    // it passes. Then verify that actual alias/thinking drift between source and live fails.
    const liveDir = mkdtempSync(join(tmpdir(), "pi-live-fixture-"));
    cpSync(join(fixture, "pi/agent"), liveDir, { recursive: true });
    const runDistinct = () => spawnSync("bash", [join(fixture, "check-config.sh")], {
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: liveDir },
      timeout: 10000,
    });
    const distinctResult = runDistinct();
    assert.equal(distinctResult.status, 0, distinctResult.stdout + distinctResult.stderr);

    const piSkillsDir = join(fixture, "pi/agent/skills");
    mkdirSync(piSkillsDir, { recursive: true });
    symlinkSync(join(fixture, ".agents/skills/project-memory"), join(piSkillsDir, "project-memory"), "dir");
    const danglingCollision = spawnSync("bash", [join(fixture, "check-config.sh")], {
      encoding: "utf8",
      env: { ...process.env, HOME: fixture, PI_CODING_AGENT_DIR: join(fixture, "pi/agent") },
      timeout: 10000,
    });
    assert.equal(danglingCollision.status, 1);
    assert.match(danglingCollision.stdout, /skill\(s\) exist in the Pi-local root/);
    rmSync(join(piSkillsDir, "project-memory"), { force: true });

    // A symlink to the canonical skill is a collision too: Pi reads the canonical
    // root directly, so the link exposes the same skill twice.
    mkdirSync(join(fixture, ".agents/skills/project-memory"), { recursive: true });
    symlinkSync(join(fixture, ".agents/skills/project-memory"), join(piSkillsDir, "project-memory"), "dir");
    const canonicalLinkCollision = spawnSync("bash", [join(fixture, "check-config.sh")], {
      encoding: "utf8",
      env: { ...process.env, HOME: fixture, PI_CODING_AGENT_DIR: join(fixture, "pi/agent") },
      timeout: 10000,
    });
    assert.equal(canonicalLinkCollision.status, 1);
    assert.match(canonicalLinkCollision.stdout, /skill\(s\) exist in the Pi-local root/);
    assert.match(canonicalLinkCollision.stdout, /collisions: project-memory/);
    rmSync(join(piSkillsDir, "project-memory"), { force: true });

    // Mutate live alias effort: check-config must fail when live diverges from canonical
    const liveAliasesPath = join(liveDir, "pi-ext-roles/settings.json");
    const liveAliases = JSON.parse(readFileSync(liveAliasesPath, "utf8"));
    liveAliases.modelAliases["reviewer-model"] = "cliproxyapi/gpt-6-sol:low";
    writeFileSync(liveAliasesPath, JSON.stringify(liveAliases, null, 2));
    const driftedResult = runDistinct();
    assert.equal(driftedResult.status, 1);
    assert.match(driftedResult.stdout, /canonical modelAliases\/tools\/extensions(?:\/skills)? differ/);
    rmSync(liveDir, { recursive: true, force: true });

    const haPath = join(fixture, "pi/agent/ha-failover.example.json");
    const haBefore = readFileSync(haPath, "utf8");
    const haMismatch = JSON.parse(haBefore);
    haMismatch.groups.reviewer.entries[0].id = "cliproxyapi/unused";
    writeFileSync(haPath, JSON.stringify(haMismatch, null, 2));
    const routeMismatch = run();
    assert.equal(routeMismatch.status, 1);
    assert.equal(routeMismatch.stderr, "oracle: primary cliproxyapi/gemini-4-hydrogen-xhigh is absent from HA group reviewer\nreviewer: primary cliproxyapi/gemini-4-hydrogen-xhigh is absent from HA group reviewer\nsecurity: primary cliproxyapi/gemini-4-hydrogen-xhigh is absent from HA group reviewer\nverifier: primary cliproxyapi/gemini-4-hydrogen-xhigh is absent from HA group reviewer\n");
    assert.equal(routeMismatch.stdout, `${fixture}/pi/agent/ha-failover.example.json: configured role primaries must be covered by their HA groups\n`);
    writeFileSync(haPath, haBefore);

    const roleGroupsPath = join(fixture, "pi/agent/pi-ha-role-groups.json");
    const roleGroupsBefore = readFileSync(roleGroupsPath, "utf8");
    const roleGroupsWithoutVerifier = JSON.parse(roleGroupsBefore);
    delete roleGroupsWithoutVerifier.roleGroups.verifier;
    writeFileSync(roleGroupsPath, JSON.stringify(roleGroupsWithoutVerifier, null, 2));
    const missingBinding = run();
    assert.equal(missingBinding.status, 1);
    assert.match(missingBinding.stderr, /missing HA role binding\(s\): verifier/);
    writeFileSync(roleGroupsPath, roleGroupsBefore);

    const reviewerOrder = JSON.parse(haBefore);
    reviewerOrder.groups.reviewer.entries.push(reviewerOrder.groups.reviewer.entries.shift());
    writeFileSync(haPath, JSON.stringify(reviewerOrder, null, 2));
    const missingFallback = run();
    assert.equal(missingFallback.status, 1);
    assert.match(missingFallback.stderr, /oracle: primary cliproxyapi\/gemini-4-hydrogen-xhigh has no HA fallback in reviewer/);
    writeFileSync(haPath, haBefore);

    const ggaPath = join(fixture, ".gga");
    const rejected = readFileSync(ggaPath, "utf8").replace(/cliproxyapi\/gpt-6-sol:high/, "cliproxyapi/gpt-6-sol:low");
    writeFileSync(ggaPath, rejected);
    const settingsPath = join(fixture, "pi/agent/settings.json");
    const aliasesPath = join(fixture, "pi/agent/pi-ext-roles/settings.json");
    const settingsBefore = readFileSync(settingsPath, "utf8");
    const aliasesBefore = readFileSync(aliasesPath, "utf8");
    const invalid = run();
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stderr, "");
    assert.equal(invalid.stdout, `${fixture}/pi/agent/settings.json: GGA reviewer model/effort must be enabled (found: cliproxyapi/gpt-6-sol:low)\n${fixture}/.gga: GGA route must use the reviewer HA route (expected: kilo:cliproxyapi/gpt-6-sol:high, found: kilo:cliproxyapi/gpt-6-sol:low)\n${fixture}/.gga: GGA model and high effort must be covered by the reviewer HA group (found: kilo:cliproxyapi/gpt-6-sol:low)\n`);
    assert.equal(readFileSync(ggaPath, "utf8"), rejected);
    assert.equal(readFileSync(settingsPath, "utf8"), settingsBefore);
    assert.equal(readFileSync(aliasesPath, "utf8"), aliasesBefore);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("native openai-codex mirrors stay enabled next to the CLIProxyAPI targets", () => {
  const settings = JSON.parse(readFileSync(new URL("pi/agent/settings.json", root), "utf8"));
  const models = JSON.parse(readFileSync(new URL("pi/agent/models.json", root), "utf8"));
  const codex = models.providers?.["openai-codex"] ?? {};
  const defined = new Set(
    (Array.isArray(codex.models) ? codex.models : [])
      .map((model) => model?.id)
      .filter((id) => typeof id === "string"),
  );
  for (const model of ["gpt-6-luna", "gpt-6-sol"]) {
    assert.ok(defined.has(model), `models.json must still define openai-codex/${model}`);
    assert.ok(
      settings.enabledModels.includes(`openai-codex/${model}`),
      `enabledModels must keep the native mirror openai-codex/${model}`,
    );
  }
});
