import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import modelPreflight, {
  DEFAULT_HA_CONFIG_PATH,
  DEFAULT_REFRESH_MS,
  getTimeoutMs,
  applyMatrixToConfig,
  applyMatrixToHaConfig,
  chooseFallback,
  getRefreshIntervalMs,
  findGroupForRoute,
  isFresh,
  isReady,
  parsePreflightOutput,
  readRoleGroups,
  routeKey,
  runPreflightCommand,
} from "./model-preflight.mjs";

const report = {
  generatedAt: "2026-10-22T00:00:00.000Z",
  expiresAt: "2026-10-22T00:15:00.000Z",
  probe: { status: "ok", modelCount: 2 },
  matrix: {
    development: {
      state: "ready",
      selected: { route: "anthropic/model:high", id: "anthropic/model", provider: "anthropic", model: "model", effort: "high", state: "reachable" },
      entries: [
        { route: "anthropic/primary:high", id: "anthropic/primary:high", provider: "anthropic", model: "primary", effort: "high", state: "unavailable" },
        { route: "anthropic/model:high", id: "anthropic/model:high", provider: "anthropic", model: "model", effort: "high", state: "reachable" },
      ],
    },
  },
};

function fakePi() {
  const handlers = new Map();
  const commands = new Map();
  const state = { model: null, effort: null };
  return {
    handlers,
    commands,
    state,
    registerCommand(name, command) { commands.set(name, command); },
    on(name, handler) { handlers.set(name, handler); },
    async setModel(model) { state.model = model; return true; },
    setThinkingLevel(effort) { state.effort = effort; },
  };
}

const ctx = (route = "anthropic/primary") => ({
  model: { provider: route.split("/")[0], id: route.split("/")[1] },
  modelRegistry: { find: (provider, model) => ({ provider, id: model }) },
  ui: { notify() {} },
});

test("the default-loadable adapter re-exports the tested implementation", async () => {
  const loader = await import("./model-preflight.js");
  assert.equal(loader.default, modelPreflight);
  assert.equal(loader.runPreflightCommand, runPreflightCommand);
});

test("recognizes fresh ready evidence and rejects stale or unknown evidence", () => {
  assert.equal(isFresh(report, Date.parse("2026-10-22T00:14:59.000Z")), true);
  assert.equal(isFresh(report, Date.parse("2026-10-22T00:15:00.000Z")), false);
  assert.equal(isReady(report, "development"), true);
  assert.equal(isReady({ ...report, probe: { status: "unknown" } }, "development"), false);
  assert.equal(isReady(report, "missing"), false);
});

test("selects a reachable fallback only for a bound, unavailable primary", () => {
  assert.equal(routeKey({ provider: "anthropic", id: "model" }), "anthropic/model");
  assert.equal(chooseFallback(report, "anthropic/primary", "development").route, "anthropic/model:high");
  assert.equal(chooseFallback(report, "unknown/model", "development"), null);
  assert.equal(chooseFallback(report, "anthropic/model", "development"), null);
});

test("parses valid output and rejects malformed output", () => {
  assert.deepEqual(parsePreflightOutput(JSON.stringify(report)), report);
  assert.throws(() => parsePreflightOutput("not-json"), /malformed JSON/);
  assert.throws(
    () => parsePreflightOutput(JSON.stringify({ probe: { status: "ok" }, matrix: { development: { state: "ready", entries: [{ route: 42, id: "bad", state: "reachable" }] } } })),
    /invalid failover route/,
  );
  assert.throws(
    () => parsePreflightOutput(JSON.stringify({ ...report, matrix: { development: { ...report.matrix.development, selected: { ...report.matrix.development.selected, effort: "bogus" } } } })),
    /invalid selected route/,
  );
});

test("accepts producer-shaped matrix entries without redacted ids", () => {
  const producerReport = structuredClone(report);
  for (const group of Object.values(producerReport.matrix)) {
    for (const entry of group.entries) delete entry.id;
    delete group.selected.id;
  }
  assert.deepEqual(parsePreflightOutput(JSON.stringify(producerReport)), producerReport);
  assert.equal(chooseFallback(producerReport, "anthropic/primary").route, "anthropic/model:high");
});

test("applies reachable matrix routes without changing credentials or other HA settings", () => {
  const config = {
    defaultGroup: "development",
    credentials: { cliproxyapi: { primary: { refresh: "secret" } } },
    errorHandling: { maxRetriesPerTurn: 2 },
    groups: {
      development: { name: "old", entries: [{ id: "old/model" }] },
      legacy: { name: "legacy", entries: [{ id: "legacy/model" }] },
    },
  };
  const updated = applyMatrixToConfig(config, report);
  // The committed primary stays first even though the probe found it unreachable;
  // the fallback is a runtime decision, never a rewrite of the committed path.
  // HA entries are bare model ids: the report's effort-suffixed route is normalized.
  assert.deepEqual(updated.groups.development.entries, [
    { id: "old/model" },
    { id: "anthropic/model" },
  ]);
  assert.deepEqual(updated.groups.legacy, config.groups.legacy);
  assert.equal(updated.groups.development.name, "old");
  assert.deepEqual(updated.credentials, config.credentials);
  assert.deepEqual(updated.errorHandling, config.errorHandling);
  assert.equal(updated.defaultGroup, "development");
});

test("refuses to apply blocked groups", () => {
  assert.throws(
    () => applyMatrixToConfig({ groups: {} }, { ...report, matrix: { development: { state: "blocked", entries: [] } } }),
    /blocked failover group/,
  );
});

test("the explicit apply command refreshes and atomically preserves the live HA config", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-model-preflight-apply-"));
  const configPath = join(root, "ha.json");
  const original = {
    defaultGroup: "development",
    credentials: { cliproxyapi: { primary: { refresh: "secret" } } },
    groups: { development: { name: "old", entries: [{ id: "old/model" }] } },
  };
  writeFileSync(configPath, `${JSON.stringify(original)}\n`);
  let released = false;
  const lockImpl = { lock: async () => async () => { released = true; } };
  let reloaded = false;
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    haConfigPath: configPath,
    lockImpl,
    runCommand: async () => report,
  });
  await pi.commands.get("model-preflight").handler("apply", {
    ...ctx(),
    ui: { notify() {} },
    reload: async () => { reloaded = true; },
  });
  const updated = JSON.parse(readFileSync(configPath, "utf8"));
  // HA entries are bare model ids: the report's effort-suffixed route is normalized.
  assert.deepEqual(updated.groups.development.entries, [
    { id: "old/model" },
    { id: "anthropic/model" },
  ]);
  assert.deepEqual(updated.credentials, original.credentials);
  assert.equal(reloaded, true);
  assert.equal(released, true);
});

test("unknown evidence leaves the HA config untouched", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-model-preflight-no-apply-"));
  const configPath = join(root, "ha.json");
  const original = JSON.stringify({ credentials: { cliproxyapi: { primary: { refresh: "secret" } } }, groups: {} });
  writeFileSync(configPath, `${original}\n`);
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    haConfigPath: configPath,
    lockImpl: { lock: async () => { throw new Error("lock must not be acquired"); } },
    runCommand: async () => ({ ...report, probe: { status: "unknown" } }),
  });
  await pi.commands.get("model-preflight").handler("apply", { ...ctx(), ui: { notify() {} } });
  assert.equal(readFileSync(configPath, "utf8"), `${original}\n`);
});

test("normalizes missing child stdout to the invalid JSON diagnostic", async () => {
  await assert.rejects(
    runPreflightCommand({
      env: { PI_MODEL_PREFLIGHT_SCRIPT: process.execPath },
      execImpl: async () => ({ stdout: null, stderr: "empty preflight" }),
    }),
    /invalid model preflight output: empty output/,
  );
});

test("uses an explicit preflight script and bounded command", async () => {
  let invocation;
  const value = await runPreflightCommand({
    env: { PI_MODEL_PREFLIGHT_SCRIPT: process.execPath, PI_MODEL_PREFLIGHT_CACHE: "/tmp/preflight.json" },
    refresh: true,
    execImpl: async (...args) => {
      invocation = args;
      return { stdout: JSON.stringify(report) };
    },
  });
  assert.deepEqual(value, report);
  assert.equal(invocation[0], "node");
  assert.deepEqual(invocation[1].slice(1, 4), ["--json", "--refresh", "--cache"]);
  assert.equal(invocation[1][invocation[1].indexOf("--ha-config") + 1], DEFAULT_HA_CONFIG_PATH);
  assert.equal(invocation[2].timeout, 35_000);
});

test("bounds malformed and non-finite refresh intervals to a safe default", () => {
  assert.equal(getTimeoutMs("not-a-number"), 35_000);
  assert.equal(getTimeoutMs("999999999"), 300_000);
  assert.equal(getRefreshIntervalMs("not-a-number"), DEFAULT_REFRESH_MS);
  assert.equal(getRefreshIntervalMs("Infinity"), DEFAULT_REFRESH_MS);
  assert.equal(getRefreshIntervalMs("0"), DEFAULT_REFRESH_MS);
  assert.equal(getRefreshIntervalMs("1"), 60_000);
  assert.equal(getRefreshIntervalMs(undefined), DEFAULT_REFRESH_MS);
});

test("runs a route outside every failover group without failover and warns once", async () => {
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    runCommand: async () => report,
  });
  await pi.handlers.get("session_start")({}, { ...ctx(), ui: { notify() {} } });
  const warnings = [];
  const unbound = { ...ctx("opencode-go/deepseek-v4.1-flash"), ui: { notify: (message, level) => warnings.push([level, message]) } };
  await assert.doesNotReject(pi.handlers.get("before_agent_start")({}, unbound));
  await assert.doesNotReject(pi.handlers.get("before_agent_start")({}, unbound));
  assert.equal(pi.state.model, null);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][0], "warning");
  assert.match(warnings[0][1], /no failover group/);
});

test("rejects stale or unknown refresh output, including concurrent refreshes", async () => {
  const pi = fakePi();
  let calls = 0;
  let release;
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    runCommand: async () => {
      calls += 1;
      return new Promise((resolve) => { release = resolve; });
    },
  });
  const handler = pi.handlers.get("before_agent_start");
  const first = handler({}, ctx());
  const second = handler({}, ctx());
  release({ ...report, probe: { status: "unknown" } });
  await assert.rejects(first, /unavailable|stale|unknown/);
  await assert.rejects(second, /unavailable|stale|unknown/);
  assert.equal(calls, 1);

  const stalePi = fakePi();
  modelPreflight(stalePi, {
    now: () => Date.parse("2026-10-22T00:16:00.000Z"),
    runCommand: async () => report,
  });
  await assert.rejects(stalePi.handlers.get("before_agent_start")({}, ctx()), /unavailable|stale|unknown/);
});

test("fails closed when the preflight launcher is unavailable", async () => {
  await assert.rejects(
    runPreflightCommand({
      env: { PI_MODEL_PREFLIGHT_SCRIPT: "/missing/preflight.mjs", HOME: "/missing-home" },
      execImpl: async () => ({ stdout: "{}" }),
    }),
    /unavailable/,
  );
  const root = mkdtempSync(join(tmpdir(), "pi-preflight-directory-"));
  await assert.rejects(
    runPreflightCommand({
      env: { PI_MODEL_PREFLIGHT_SCRIPT: root, HOME: "/missing-home" },
      execImpl: async () => ({ stdout: "{}" }),
    }),
    /unavailable/,
  );
});

test("runPreflightCommand resolves symlinked script path before invoking node (S3)", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-preflight-symlink-"));
  const realScript = join(root, "preflight-real.mjs");
  const linkScript = join(root, "preflight-link.mjs");
  writeFileSync(realScript, "// real script");
  symlinkSync(realScript, linkScript);
  let capturedArgs;
  const value = await runPreflightCommand({
    env: { PI_MODEL_PREFLIGHT_SCRIPT: linkScript, PI_MODEL_PREFLIGHT_CACHE: join(root, "cache.json") },
    refresh: false,
    execImpl: async (...args) => {
      capturedArgs = args;
      return { stdout: JSON.stringify(report) };
    },
  });
  // The first arg to node must be the real path, not the symlink.
  assert.equal(capturedArgs[1][0], realScript, "script arg must be realpath, not symlink");
  assert.deepEqual(value, report);
});

test("applyMatrixToHaConfig rejects a pre-created symlink at the temp path (S9)", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ha-symlink-"));
  const configPath = join(root, "ha.json");
  const victim = join(root, "victim.txt");
  const originalBytes = `${JSON.stringify({ groups: { development: { name: "x", entries: [{ id: "old" }] } } })}\n`;
  writeFileSync(configPath, originalBytes);
  writeFileSync(victim, "original");
  const suffix = "a1b2c3d4e5f6";
  const temporaryPath = `${configPath}.${suffix}.tmp`;
  symlinkSync(victim, temporaryPath);
  const lockImpl = { lock: async () => async () => {} };

  try {
    await assert.rejects(
      applyMatrixToHaConfig({
        configPath,
        report,
        lockImpl,
        randomBytesImpl: () => Buffer.from(suffix, "hex"),
      }),
      { code: "EEXIST" },
      "atomic HA write must reject a pre-created symlink",
    );
  } finally {
    unlinkSync(temporaryPath);
  }
  assert.equal(readFileSync(victim, "utf8"), "original", "symlink target must remain unchanged");
  assert.equal(readFileSync(configPath, "utf8"), originalBytes, "HA config must remain unchanged");
});

test("applyMatrixToHaConfig keeps HA config owner-only while preserving private mode (S10)", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ha-mode-"));
  const original = { groups: { development: { name: "old", entries: [{ id: "old" }], state: "ready" } } };
  const lockImpl = { lock: async () => async () => {} };

  const writableConfigPath = join(root, "writable-ha.json");
  writeFileSync(writableConfigPath, `${JSON.stringify(original)}\n`, { mode: 0o644 });
  chmodSync(writableConfigPath, 0o644);
  await applyMatrixToHaConfig({ configPath: writableConfigPath, report, lockImpl });
  assert.equal(statSync(writableConfigPath).mode & 0o777, 0o600, "normal writable config must become owner-only");

  const privateConfigPath = join(root, "private-ha.json");
  writeFileSync(privateConfigPath, `${JSON.stringify(original)}\n`, { mode: 0o400 });
  chmodSync(privateConfigPath, 0o400);
  await applyMatrixToHaConfig({ configPath: privateConfigPath, report, lockImpl });
  assert.equal(statSync(privateConfigPath).mode & 0o777, 0o400, "already-private config must preserve its owner-only mode");
});

test("apply command rolls back HA config atomically when ctx.reload() fails (S11)", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ha-rollback-"));
  const configPath = join(root, "ha.json");
  const original = {
    defaultGroup: "development",
    credentials: { cliproxyapi: { primary: { refresh: "secret" } } },
    groups: { development: { name: "old", entries: [{ id: "old/model" }] } },
  };
  const originalBytes = `${JSON.stringify(original)}\n`;
  writeFileSync(configPath, originalBytes);
  let lockCallCount = 0;
  const lockImpl = {
    lock: async () => {
      lockCallCount += 1;
      return async () => {};
    },
  };
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    haConfigPath: configPath,
    lockImpl,
    runCommand: async () => report,
  });
  let notified;
  await pi.commands.get("model-preflight").handler("apply", {
    ...ctx(),
    ui: { notify(msg, level) { notified = { msg, level }; } },
    reload: async () => { throw new Error("runtime restart failed"); },
  });
  // The handler catches errors and notifies, so check the notification message.
  assert.match(notified.msg, /rolled back|reload failed|runtime restart failed/, "must report rollback");
  assert.equal(notified.level, "error");
  // The config on disk must be the original bytes (rolled back).
  assert.equal(readFileSync(configPath, "utf8"), originalBytes, "config must be restored to pre-apply state");
  // Lock must have been acquired twice: once for apply, once for rollback.
  assert.ok(lockCallCount >= 2, `expected at least 2 lock acquisitions, got ${lockCallCount}`);
});


test("a selected entry outside the committed entries is not a fallback", () => {
  const report = {
    matrix: {
      development: {
        entries: [{ id: "primary/model", route: "primary", provider: "p", model: "m", state: "unavailable" }],
        selected: { id: "stray/model", route: "stray", provider: "p", model: "unapproved", state: "reachable" },
      },
    },
  };
  assert.equal(chooseFallback(report, "primary", "development"), null);
});

test("apply drops a free route the reviewer group already recorded", () => {
  const config = {
    defaultGroup: "reviewer",
    groups: {
      reviewer: {
        entries: [{ id: "paid/model:high" }, { id: "opencode-go/beam-free" }],
      },
    },
  };
  const policy = { freeRoutes: ["opencode-go/beam-free"], reviewerGroup: "reviewer" };
  const matrix = {
    probe: { status: "ok" },
    matrix: {
      reviewer: {
        state: "ready",
        name: "reviewer",
        entries: [
          { route: "paid/model:high", provider: "paid", model: "model", effort: "high", state: "reachable" },
          { route: "opencode-go/beam-free", provider: "opencode-go", model: "beam-free", state: "reachable" },
        ],
      },
    },
  };
  const updated = applyMatrixToConfig(config, matrix, policy);
  const ids = updated.groups.reviewer.entries.map((entry) => entry.id);
  assert.equal(ids.includes("opencode-go/beam-free"), false);
  assert.equal(ids.includes("paid/model:high"), true);
});

test("apply moves a free route recorded first behind the paid entries", () => {
  const config = { groups: { development: { entries: [{ id: "opencode-go/beam-free" }, { id: "paid/model" }] } } };
  const policy = { freeRoutes: ["opencode-go/beam-free"], reviewerGroup: "reviewer" };
  const matrix = {
    probe: { status: "ok" },
    matrix: { development: { state: "ready", name: "development", entries: [] } },
  };
  const updated = applyMatrixToConfig(config, matrix, policy);
  assert.deepEqual(updated.groups.development.entries, [{ id: "paid/model" }, { id: "opencode-go/beam-free" }]);
});

test("apply refuses a group whose entries are all free routes", () => {
  const config = { groups: { reviewer: { entries: [{ id: "opencode-go/beam-free" }] } } };
  const policy = { freeRoutes: ["opencode-go/beam-free"], reviewerGroup: "reviewer" };
  const matrix = {
    probe: { status: "ok" },
    matrix: { reviewer: { state: "ready", name: "reviewer", entries: [] } },
  };
  assert.throws(() => applyMatrixToConfig(config, matrix, policy), /every recorded route is a free route/);
});

test("apply fails closed when the role policy is unreadable", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ha-no-policy-"));
  const configPath = join(root, "ha.json");
  const originalBytes = `${JSON.stringify({ defaultGroup: "development", groups: { development: { entries: [{ id: "old/model" }] } } })}\n`;
  writeFileSync(configPath, originalBytes);
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    haConfigPath: configPath,
    rolePolicy: null,
    lockImpl: { lock: async () => async () => {} },
    runCommand: async () => report,
  });
  let notified;
  await pi.commands.get("model-preflight").handler("apply", {
    ...ctx(),
    ui: { notify(msg, level) { notified = { msg, level }; } },
    reload: async () => {},
  });
  assert.equal(notified.level, "error");
  assert.match(notified.msg, /role policy is unavailable/);
  // Nothing was written without the free-route policy.
  assert.equal(readFileSync(configPath, "utf8"), originalBytes);
});

test("rollback refuses to overwrite a concurrent HA update", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ha-rollback-race-"));
  const configPath = join(root, "ha.json");
  const originalBytes = `${JSON.stringify({ defaultGroup: "development", groups: { development: { entries: [{ id: "old/model" }] } } })}\n`;
  writeFileSync(configPath, originalBytes);
  const concurrentBytes = `${JSON.stringify({ credentials: { cliproxyapi: { primary: { refresh: "rotated" } } }, groups: {} })}\n`;
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    haConfigPath: configPath,
    lockImpl: { lock: async () => async () => {} },
    runCommand: async () => report,
  });
  let notified;
  await pi.commands.get("model-preflight").handler("apply", {
    ...ctx(),
    ui: { notify(msg, level) { notified = { msg, level }; } },
    reload: async () => {
      // A concurrent writer, for example a credential rotation, lands after our apply.
      writeFileSync(configPath, concurrentBytes);
      throw new Error("runtime restart failed");
    },
  });
  assert.equal(notified.level, "error");
  assert.match(notified.msg, /refusing to overwrite concurrent changes/);
  // The concurrent write survives: rollback only undoes its own bytes.
  assert.equal(readFileSync(configPath, "utf8"), concurrentBytes);
});

console.log("model preflight extension checks passed");

test("keeps every committed route and only appends the routes the probe adds", () => {
  const config = { groups: { development: { name: "dev", entries: [{ id: "primary/route" }, { id: "spare/route" }] } } };
  const updated = applyMatrixToConfig(config, {
    probe: { status: "ok" },
    matrix: {
      development: {
        state: "ready",
        entries: [{ route: "anthropic/model:high", state: "reachable", provider: "anthropic", model: "model", effort: "high" }],
      },
    },
  });
  // A temporary outage never prunes the committed chain; the probe only adds.
  assert.deepEqual(updated.groups.development.entries, [
    { id: "primary/route" },
    { id: "spare/route" },
    { id: "anthropic/model" },
  ]);
  assert.equal(updated.groups.development.name, "dev");
});

test("keeps committed free routes trailing when the probe adds a paid route", () => {
  const config = { groups: { development: { entries: [{ id: "paid/primary" }, { id: "opencode-go/beam-free" }] } } };
  const updated = applyMatrixToConfig(
    config,
    {
      probe: { status: "ok" },
      matrix: {
        development: {
          state: "ready",
          entries: [
            { route: "paid/second:high", state: "reachable", provider: "paid", model: "second" },
          ],
        },
      },
    },
    { freeRoutes: ["opencode-go/beam-free"] },
  );
  // The added paid route goes before the committed free fallback.
  assert.deepEqual(updated.groups.development.entries, [
    { id: "paid/primary" },
    { id: "paid/second" },
    { id: "opencode-go/beam-free" },
  ]);
});

test("a bound role with no resolvable group fails closed instead of skipping failover", async () => {
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    role: "reviewer",
    roleGroups: { reviewer: "reviewer" },
    runCommand: async () => report,
  });
  await pi.handlers.get("session_start")({}, { ...ctx("anthropic/model"), ui: { notify() {} } });
  // The report has no reviewer group, so the role has no chain: block, never bypass.
  await assert.rejects(
    pi.handlers.get("before_agent_start")({}, ctx("anthropic/model")),
    /no failover group for role reviewer/,
  );
  assert.equal(pi.state.model, null);
});

test("never lets the probe introduce a free route", () => {
  const policy = { reviewerGroup: "reviewer", freeRoutes: ["opencode-go/beam-free"] };
  const config = { groups: { reviewer: { entries: [{ id: "cliproxyapi/gpt-6-sol" }] }, development: { entries: [] } } };
  const updated = applyMatrixToConfig(
    config,
    {
      probe: { status: "ok" },
      matrix: {
        reviewer: {
          state: "ready",
          entries: [{ route: "opencode-go/beam-free:high", state: "reachable", provider: "opencode-go", model: "beam-free" }],
        },
        development: {
          state: "ready",
          entries: [{ route: "opencode-go/beam-free:high", state: "reachable", provider: "opencode-go", model: "beam-free" }],
        },
      },
    },
    policy,
  );
  // Free routes are trailing fallbacks only: the probe never introduces one, so
  // neither the reviewer group nor an empty group gains it as a primary.
  assert.deepEqual(updated.groups.reviewer.entries, [{ id: "cliproxyapi/gpt-6-sol" }]);
  assert.deepEqual(updated.groups.development.entries, []);
});

test("does not duplicate a committed route the probe also reports as reachable", () => {
  const config = { groups: { development: { entries: [{ id: "anthropic/model" }] } } };
  const updated = applyMatrixToConfig(config, report);
  assert.deepEqual(updated.groups.development.entries, [{ id: "anthropic/model" }]);
});

const sharedReport = {
  generatedAt: "2026-10-22T00:00:00.000Z",
  expiresAt: "2026-10-22T00:15:00.000Z",
  probe: { status: "ok", modelCount: 2 },
  matrix: {
    development: {
      state: "ready",
      selected: { route: "shared/pool:high", id: "shared/pool", provider: "shared", model: "pool", effort: "high", state: "reachable" },
      entries: [
        { route: "shared/primary:high", id: "shared/primary:high", provider: "shared", model: "primary", effort: "high", state: "unavailable" },
        { route: "shared/pool:high", id: "shared/pool:high", provider: "shared", model: "pool", effort: "high", state: "reachable" },
      ],
    },
    reviewer: {
      state: "ready",
      selected: { route: "shared/review:high", id: "shared/review", provider: "shared", model: "review", effort: "high", state: "reachable" },
      entries: [
        { route: "shared/primary:high", id: "shared/primary:high", provider: "shared", model: "primary", effort: "high", state: "reachable" },
        { route: "shared/review:high", id: "shared/review:high", provider: "shared", model: "review", effort: "high", state: "reachable" },
      ],
    },
  },
};

test("a shared route resolves to the executing role's own failover group", () => {
  const roleGroups = { developer: "development", reviewer: "reviewer" };
  // Callers pass the normalized route, exactly as routeKey produces it.
  assert.equal(findGroupForRoute(sharedReport, "shared/primary", "reviewer", roleGroups), "reviewer");
  assert.equal(findGroupForRoute(sharedReport, "shared/primary", "developer", roleGroups), "development");
  // No role evidence: the committed scan order stays the fallback.
  assert.equal(findGroupForRoute(sharedReport, "shared/primary"), "development");
  // A route the role's own group does not hold has no failover for that role; it
  // never borrows another role's chain.
  assert.equal(findGroupForRoute(sharedReport, "shared/review", "developer", roleGroups), null);
  // A role whose mapped group is absent from the report gets no chain either: only
  // an unmapped role keeps the scan.
  assert.equal(findGroupForRoute(sharedReport, "shared/review", "scout", { scout: "scout" }), null);
  assert.equal(findGroupForRoute(sharedReport, "shared/primary", "unmapped-role", roleGroups), null);
  assert.equal(findGroupForRoute(sharedReport, "shared/primary", "reviewer", null), null);
  assert.equal(findGroupForRoute(sharedReport, null, "reviewer", roleGroups), null);
});

test("readRoleGroups returns the committed mapping and null when it is unusable", () => {
  const mapping = readRoleGroups();
  assert.equal(typeof mapping, "object");
  assert.equal(mapping.developer, "development");
  assert.equal(mapping.reviewer, "reviewer");
  assert.equal(readRoleGroups("/nonexistent/pi-ha-role-groups.json"), null);
});

test("the plugin uses the role's group when a shared route needs a fallback", async () => {
  const pi = fakePi();
  modelPreflight(pi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    role: "reviewer",
    roleGroups: { developer: "development", reviewer: "reviewer" },
    runCommand: async () => structuredClone(sharedReport),
  });
  const notify = [];
  await pi.handlers.get("session_start")({}, { ...ctx("shared/primary"), ui: { notify: (...args) => notify.push(args) } });
  // shared/primary is reachable in the reviewer group, so no fallback is taken.
  await assert.doesNotReject(
    pi.handlers.get("before_agent_start")({}, { ...ctx("shared/primary"), ui: { notify() {} } }),
  );
  assert.equal(pi.state.model, null);

  const unavailable = structuredClone(sharedReport);
  unavailable.matrix.reviewer.entries[0].state = "unavailable";
  const fallbackPi = fakePi();
  modelPreflight(fallbackPi, {
    now: () => Date.parse("2026-10-22T00:14:00.000Z"),
    role: "reviewer",
    roleGroups: { developer: "development", reviewer: "reviewer" },
    runCommand: async () => unavailable,
  });
  await fallbackPi.handlers.get("session_start")({}, { ...ctx("shared/primary"), ui: { notify() {} } });
  await fallbackPi.handlers.get("before_agent_start")({}, { ...ctx("shared/primary"), ui: { notify() {} } });
  // The reviewer chain is used, never the development one that also holds the route.
  assert.deepEqual(fallbackPi.state.model, { provider: "shared", id: "review" });
  assert.equal(fallbackPi.state.effort, "high");
});
