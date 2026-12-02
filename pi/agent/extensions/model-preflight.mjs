import { execFile as execFileCallback } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
export const DEFAULT_REFRESH_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 35 * 1000;
const MAX_TIMEOUT_MS = 5 * 60 * 1000;
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const DEFAULT_HA_CONFIG_PATH = join(homedir(), ".pi", "agent", "ha.json");
const CONFIG_LOCK_OPTIONS = {
  retries: { retries: 10, factor: 2, minTimeout: 100, maxTimeout: 10_000, randomize: true },
  stale: 30_000,
  realpath: false,
};

export function normalizeRouteId(value) {
  return String(value ?? "").replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
}

export function routeKey(model) {
  const provider = model?.provider;
  const id = model?.modelId ?? model?.id;
  if (!provider || !id) return null;
  return `${provider}/${normalizeRouteId(id)}`;
}

export function isFresh(report, now = Date.now()) {
  return Number.isFinite(Date.parse(report?.expiresAt ?? "")) && Date.parse(report.expiresAt) > now;
}

function isUsableReport(report, now) {
  return isFresh(report, now) && report?.probe?.status === "ok";
}

export function getRefreshIntervalMs(value = process.env.PI_MODEL_PREFLIGHT_REFRESH_MS) {
  const parsed = Number(value ?? DEFAULT_REFRESH_MS);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_REFRESH_MS;
  return Math.max(60_000, parsed);
}

export function getTimeoutMs(value = process.env.PI_MODEL_PREFLIGHT_TIMEOUT_MS) {
  const parsed = Number(value ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, parsed);
}

function routeEntryId(entry) {
  return entry?.id ?? entry?.route;
}

export function findGroupForRoute(report, currentRoute, role, roleGroups) {
  if (!currentRoute) return null;
  // A route can sit in several failover groups. When the executing role is bound to a
  // group, that mapping is authoritative: only that group may supply the chain. A route
  // it does not hold, a group the report omits, and an unreadable mapping all mean no
  // failover for the role instead of borrowing another role's chain.
  if (typeof role === "string") {
    const roleGroup = roleGroups?.[role];
    if (typeof roleGroup !== "string" || !roleGroup) return null;
    const bound = (report?.matrix?.[roleGroup]?.entries ?? []).some(
      (entry) => normalizeRouteId(routeEntryId(entry)) === currentRoute,
    );
    return bound ? roleGroup : null;
  }
  for (const [groupId, candidate] of Object.entries(report?.matrix ?? {})) {
    if ((candidate.entries ?? []).some((entry) => normalizeRouteId(routeEntryId(entry)) === currentRoute)) return groupId;
  }
  return null;
}

// Read the committed role policy; a host without it keeps the route scan and
// applies no free-route restriction.
export function readRolePolicy(path = join(dirname(fileURLToPath(import.meta.url)), "..", "pi-ha-role-groups.json")) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    // A policy without the free-route list or the reviewer group would let apply
    // write an unreviewed route, so an incomplete policy counts as unusable.
    if (!Array.isArray(parsed.freeRoutes) || typeof parsed.reviewerGroup !== "string" || !parsed.reviewerGroup) return null;
    return parsed;
  } catch {
    return null;
  }
}

// Read the committed role-to-group mapping; a host without it keeps the route scan.
export function readRoleGroups(path) {
  return readRolePolicy(path)?.roleGroups ?? null;
}

export function isReady(report, groupId) {
  return report?.probe?.status === "ok" && groupId != null && report.matrix?.[groupId]?.state === "ready";
}

export function chooseFallback(report, currentRoute, groupId = findGroupForRoute(report, currentRoute)) {
  if (!isReady(report, groupId)) return null;
  const group = report.matrix[groupId];
  const entries = group.entries ?? [];
  const current = entries.find((entry) => normalizeRouteId(routeEntryId(entry)) === currentRoute);
  if (!current || current.state === "reachable") return null;
  // The selected entry must be a member of this group; a malformed report cannot
  // move a reviewer onto a route the group never approved.
  const wanted = group.selected;
  const selectedInGroup = isRecord(wanted) && entries.some((entry) =>
    entry?.provider === wanted.provider &&
    entry?.model === wanted.model &&
    (entry?.effort ?? null) === (wanted.effort ?? null) &&
    entry?.state === "reachable");
  return selectedInGroup && wanted.state === "reachable" ? wanted : null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRouteEntry(value) {
  return isRecord(value) &&
    typeof value.route === "string" &&
    (value.id == null || typeof value.id === "string") &&
    typeof value.state === "string" &&
    (value.effort == null || THINKING_LEVELS.has(value.effort));
}

export function parsePreflightOutput(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) throw new Error("invalid model preflight output: empty output");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("invalid model preflight output: malformed JSON");
  }
  if (!isRecord(value) || !isRecord(value.probe) || typeof value.probe.status !== "string" || !isRecord(value.matrix)) {
    throw new Error("invalid model preflight output");
  }
  for (const group of Object.values(value.matrix)) {
    if (!isRecord(group) || typeof group.state !== "string" || !Array.isArray(group.entries) || !group.entries.every(isRouteEntry)) {
      throw new Error("invalid model preflight output: invalid failover route");
    }
    if (group.selected !== undefined && (!isRouteEntry(group.selected) || typeof group.selected.provider !== "string" || typeof group.selected.model !== "string")) {
      throw new Error("invalid model preflight output: invalid selected route");
    }
  }
  return value;
}

function scriptPath(env = process.env) {
  const candidates = [
    env.PI_MODEL_PREFLIGHT_SCRIPT,
    env.PI_MODEL_FIT_ROOT && join(env.PI_MODEL_FIT_ROOT, "scripts", "preflight.mjs"),
    join(env.HOME ?? homedir(), ".agents", "skills", "pi-model-fit", "scripts", "preflight.mjs"),
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export async function runPreflightCommand({
  env = process.env,
  refresh = false,
  execImpl = execFile,
} = {}) {
  const script = scriptPath(env);
  if (!script || !existsSync(script)) throw new Error("pi-model-fit preflight script is unavailable");
  let resolvedScript;
  try {
    resolvedScript = realpathSync(script);
    if (!statSync(resolvedScript).isFile()) throw new Error("not a regular file");
  } catch {
    throw new Error("pi-model-fit preflight script is unavailable");
  }
  const cache = env.PI_MODEL_PREFLIGHT_CACHE ?? join(env.XDG_CACHE_HOME ?? join(env.HOME ?? homedir(), ".cache"), "pi-model-fit", "preflight.json");
  // Resolve the real path so process.argv[1] matches import.meta.url even when the script is a symlink.
  const args = [resolvedScript, "--json"];
  if (refresh) args.push("--refresh");
  args.push("--cache", cache);
  args.push("--ha-config", env.PI_MODEL_PREFLIGHT_HA_CONFIG ?? DEFAULT_HA_CONFIG_PATH);
  const result = await execImpl("node", args, {
    encoding: "utf8",
    timeout: getTimeoutMs(env.PI_MODEL_PREFLIGHT_TIMEOUT_MS),
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env,
  });
  const stdout = typeof result === "string" ? result : result?.stdout;
  return parsePreflightOutput(stdout ?? "");
}

export function applyMatrixToConfig(config, report, policy = {}) {
  if (report?.probe?.status !== "ok") throw new Error("cannot apply an unknown model matrix");
  const matrix = report.matrix ?? {};
  if (Object.keys(matrix).length === 0) throw new Error("cannot apply an empty model matrix");
  const freeRoutes = Array.isArray(policy.freeRoutes) ? policy.freeRoutes : [];
  const reviewerGroup = typeof policy.reviewerGroup === "string" ? policy.reviewerGroup : null;
  const groups = { ...(config.groups ?? {}) };
  for (const [groupId, group] of Object.entries(matrix)) {
    if (group?.state !== "ready") throw new Error(`cannot apply blocked failover group: ${groupId}`);
    // The committed entries are the approved failover path: a probe only adds
    // routes, it never removes one, because a temporary outage must not rewrite
    // the committed chain. The fallback itself stays a runtime decision.
    const recorded = (config.groups?.[groupId]?.entries ?? [])
      .map((entry) => entry?.id)
      .filter((id) => typeof id === "string" && id);
    const committed = recorded
      // A free route already recorded in the reviewer group violates the policy, so
      // apply drops it instead of preserving it.
      .filter((id) => !(groupId === reviewerGroup && freeRoutes.includes(normalizeRouteId(id))));
    const reachable = (group.entries ?? [])
      .filter((entry) => entry.state === "reachable" && entry.route)
      // HA entries are bare model ids; the probe report qualifies each route with an
      // effort suffix that the HA config does not use. Free routes are trailing
      // fallbacks only, so they never enter the reviewer group.
      .map((entry) => normalizeRouteId(entry.route))
      .filter((route) => !(groupId === reviewerGroup && freeRoutes.includes(route)));
    const ids = [...committed];
    // Free routes are trailing fallbacks only: the probe never introduces one, because
    // an injected free route can only land behind the paid chain or, in an empty
    // group, become that group's primary.
    for (const route of reachable) {
      if (freeRoutes.includes(route) || ids.includes(route)) continue;
      const firstFree = ids.findIndex((id) => freeRoutes.includes(id));
      if (firstFree < 0) ids.push(route);
      else ids.splice(firstFree, 0, route);
    }
    // A group the probe adds nothing to keeps its approved entries, but a group whose
    // entries are all free routes has no allowed primary left: refuse instead.
    if (ids.length === 0) {
      if (recorded.length === 0) continue;
      throw new Error(`cannot apply failover group ${groupId}: every recorded route is a free route`);
    }
    // A free route is a trailing fallback only, so one recorded first moves behind
    // every paid entry instead of staying that group's primary.
    const isFree = (id) => freeRoutes.includes(normalizeRouteId(id));
    if (!ids.some((id) => !isFree(id))) {
      throw new Error(`cannot apply failover group ${groupId}: every recorded route is a free route`);
    }
    const ordered = [...ids.filter((id) => !isFree(id)), ...ids.filter(isFree)];
    groups[groupId] = {
      ...(config.groups?.[groupId] ?? {}),
      name: group.name ?? config.groups?.[groupId]?.name ?? groupId,
      entries: ordered.map((id) => ({ id })),
    };
  }
  return { ...config, groups };
}

async function loadLockfile(lockImpl) {
  if (lockImpl) return lockImpl;
  try {
    const module = await import("proper-lockfile");
    return module.default ?? module;
  } catch {
    throw new Error("proper-lockfile is unavailable; refusing to modify the HA config");
  }
}

function writeAtomicFile(path, content, mode, randomBytesImpl = randomBytes) {
  const temporaryPath = `${path}.${randomBytesImpl(6).toString("hex")}.tmp`;
  let fd;
  let temporaryCreated = false;
  try {
    fd = openSync(temporaryPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
    temporaryCreated = true;
    try {
      writeFileSync(fd, content, { encoding: "utf8" });
    } finally {
      closeSync(fd);
      fd = undefined;
    }
    chmodSync(temporaryPath, mode);
    renameSync(temporaryPath, path);
    temporaryCreated = false;
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    if (temporaryCreated) {
      try { unlinkSync(temporaryPath); } catch (cleanupError) {
        if (cleanupError?.code !== "ENOENT") {
          const originalMessage = error instanceof Error ? error.message : "unknown HA config error";
          const cleanupMessage = cleanupError instanceof Error ? cleanupError.message : "unknown cleanup error";
          throw new Error(`${originalMessage}; could not remove temporary HA config: ${cleanupMessage}`);
        }
      }
    }
    throw error;
  }
}

async function restoreHaConfig({ configPath, content, expected, mode, lockImpl }) {
  const lockfile = await loadLockfile(lockImpl);
  if (!lockfile?.lock) throw new Error("HA config locking is unavailable; refusing to restore the HA config");
  const release = await lockfile.lock(configPath, CONFIG_LOCK_OPTIONS);
  try {
    // Only undo our own write: a concurrent HA update, including a credential change,
    // must not be overwritten by a rollback.
    if (expected !== undefined && readFileSync(configPath, "utf8") !== expected) {
      throw new Error("HA config changed after apply; refusing to overwrite concurrent changes");
    }
    writeAtomicFile(configPath, content, mode);
  } finally {
    await release();
  }
}

export async function applyMatrixToHaConfig({
  configPath = DEFAULT_HA_CONFIG_PATH,
  report,
  lockImpl,
  randomBytesImpl,
  policy,
} = {}) {
  const lockfile = await loadLockfile(lockImpl);
  if (!lockfile?.lock) throw new Error("HA config locking is unavailable; refusing to modify the HA config");
  const release = await lockfile.lock(configPath, CONFIG_LOCK_OPTIONS);
  try {
    const currentBytes = readFileSync(configPath, "utf8");
    const current = JSON.parse(currentBytes);
    const originalMode = statSync(configPath).mode & 0o777;
    const privateMode = originalMode & 0o700;
    const updated = applyMatrixToConfig(current, report, policy);
    // Create privately with O_EXCL, then widen only after the complete content is written.
    const updatedBytes = `${JSON.stringify(updated, null, 2)}\n`;
    writeAtomicFile(configPath, updatedBytes, privateMode, randomBytesImpl);
    return { updated, updatedBytes, currentBytes, originalMode };
  } finally {
    await release();
  }
}

function statusMessage(report) {
  const groups = Object.values(report?.matrix ?? {});
  const ready = groups.filter((group) => group?.state === "ready").length;
  return `Model preflight: ${report?.probe?.status ?? "unknown"}; ${report?.probe?.modelCount ?? 0} models; ${ready}/${groups.length} ready failover groups`;
}

export default function modelPreflight(pi, options = {}) {
  const runCommand = options.runCommand ?? runPreflightCommand;
  const now = options.now ?? (() => Date.now());
  const haConfigPath = options.haConfigPath ?? DEFAULT_HA_CONFIG_PATH;
  // `null` explicitly means "no readable policy": an apply then fails closed instead
  // of writing HA routes without the free-route and reviewer-group restrictions.
  const rolePolicy = options.rolePolicy !== undefined ? options.rolePolicy : readRolePolicy();
  const roleGroups = options.roleGroups ?? rolePolicy?.roleGroups ?? null;
  const role = options.role ?? process.env.PI_MODEL_PREFLIGHT_ROLE;
  const lockImpl = options.lockImpl;
  let report = null;
  let refreshPromise = null;
  let timer = null;
  const unboundWarned = new Set();

  const refresh = async (force = false) => {
    if (!refreshPromise) {
      refreshPromise = runCommand({ refresh: force })
        .then((value) => {
          if (!isUsableReport(value, now())) throw new Error("model preflight returned stale or unknown evidence");
          report = value;
          return value;
        })
        .catch((error) => {
          report = null;
          throw error;
        })
        .finally(() => { refreshPromise = null; });
    }
    const value = await refreshPromise;
    if (!isUsableReport(value, now())) {
      report = null;
      throw new Error("model preflight returned stale or unknown evidence");
    }
    return value;
  };

  const applyFallback = async (ctx, currentRoute, groupId) => {
    const fallback = chooseFallback(report, currentRoute, groupId);
    if (!fallback) return false;
    const model = ctx.modelRegistry?.find?.(fallback.provider, fallback.model);
    if (!model) throw new Error(`model preflight selected an unavailable registry route: ${fallback.id}`);
    if (!(await pi.setModel(model))) throw new Error(`model preflight could not select fallback route: ${fallback.id}`);
    if (fallback.effort) pi.setThinkingLevel(fallback.effort);
    return true;
  };

  pi.registerCommand("model-preflight", {
    description: "Refresh and show the redacted model matrix; use 'apply' to update HA routes",
    handler: async (args, ctx) => {
      try {
        const value = await refresh(true);
        if (String(args ?? "").trim().toLowerCase() === "apply") {
          if (typeof ctx.reload !== "function") throw new Error("runtime reload is unavailable; refusing to leave HA state stale");
          if (!rolePolicy) throw new Error("role policy is unavailable; refusing to apply the HA matrix without the free-route policy");
          const { updated, updatedBytes, currentBytes, originalMode } = await applyMatrixToHaConfig({ configPath: haConfigPath, report: value, lockImpl, policy: rolePolicy });
          try {
            await ctx.reload();
          } catch (reloadError) {
            try {
              await restoreHaConfig({ configPath: haConfigPath, content: currentBytes, expected: updatedBytes, mode: originalMode, lockImpl });
            } catch (rollbackError) {
              throw new Error(
                `HA config reload failed and rollback failed: ${reloadError instanceof Error ? reloadError.message : "unknown reload error"}; ${rollbackError instanceof Error ? rollbackError.message : "unknown rollback error"}`,
                { cause: reloadError },
              );
            }
            throw new Error(
              `HA config rolled back: reload failed: ${reloadError instanceof Error ? reloadError.message : "unknown error"}`,
              { cause: reloadError },
            );
          }
          ctx.ui.notify(`${statusMessage(value)}; applied reachable routes to HA`, "info");
          return;
        }
        ctx.ui.notify(statusMessage(value), value.probe.status === "ok" ? "info" : "warning");
      } catch (error) {
        ctx.ui.notify(`Model preflight blocked: ${error instanceof Error ? error.message : "unavailable"}`, "error");
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    try {
      const value = await refresh(true);
      ctx.ui.notify(statusMessage(value), value.probe.status === "ok" ? "info" : "warning");
    } catch (error) {
      report = null;
      ctx.ui.notify(`Model preflight blocked: ${error instanceof Error ? error.message : "unavailable"}`, "error");
    }
    const refreshMs = getRefreshIntervalMs();
    timer = setInterval(() => {
      refresh(false).catch((error) => {
        report = null;
        ctx.ui.notify(`Model preflight refresh failed: ${error instanceof Error ? error.message : "unavailable"}`, "warning");
      });
    }, refreshMs);
    timer.unref?.();
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    if (!isUsableReport(report, now())) {
      report = null;
      try { await refresh(true); } catch (error) { throw new Error(`model preflight unavailable: ${error instanceof Error ? error.message : "unknown error"}`); }
    }
    if (!isUsableReport(report, now())) throw new Error("model preflight unavailable: stale or unknown evidence");
    const currentRoute = routeKey(ctx.model);
    const groupId = findGroupForRoute(report, currentRoute, role, roleGroups);
    // A route outside every failover group has no chain to fall back to. Without a
    // role that is a catalog-reachable model and must not be blocked; with a role
    // it is a routing gap, and the session fails closed instead of skipping the
    // committed failover path.
    if (!groupId) {
      if (role) throw new Error(`model preflight blocked: ${currentRoute ?? "current model"} has no failover group for role ${role}`);
      if (!unboundWarned.has(currentRoute)) {
        unboundWarned.add(currentRoute);
        ctx.ui.notify(`Model preflight: ${currentRoute ?? "current model"} has no failover group; running without failover`, "warning");
      }
      return;
    }
    if (!isReady(report, groupId)) throw new Error(`model preflight blocked: ${groupId} evidence is stale, unknown, or has no reachable fallback`);
    const current = report.matrix[groupId].entries.find((entry) => normalizeRouteId(routeEntryId(entry)) === currentRoute);
    if (current?.state !== "reachable" && !(await applyFallback(ctx, currentRoute, groupId))) {
      throw new Error(`model preflight blocked: no reachable fallback for ${currentRoute}`);
    }
  });

  pi.on("session_shutdown", () => {
    if (timer) clearInterval(timer);
    timer = null;
  });
}
