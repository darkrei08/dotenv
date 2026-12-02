#!/usr/bin/env node
// Apply the repository-owned role settings to a host's live pi-ext-roles settings.
//
// `sync_pi` keeps the live file because it carries the host's own providers,
// enabledModels and compaction overrides. The role matrix is not host state,
// though: leaving `modelAliases`, `skills`, `tools` or `extensions` behind makes
// the post-sync verification fail on the first rerun after an update, or quietly
// keeps a stale skills/extension list live. This helper copies only those keys,
// and writes nothing when they already match, so a second rerun is a no-op.
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

const USAGE = "usage: apply-role-matrix.mjs --canonical <settings.json> --live <settings.json>";
const OWNED_KEYS = ["modelAliases", "skills", "tools", "extensions"];

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== "--canonical" && flag !== "--live") throw new Error(`unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (!value) throw new Error(`missing value for ${flag}`);
    args[flag.slice(2)] = value;
    index += 1;
  }
  if (!args.canonical || !args.live) throw new Error("both --canonical and --live are required");
  return args;
}

function readJson(path) {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: invalid JSON (${error instanceof Error ? error.message : "unknown error"})`);
  }
}

function canonicalAliases(settings, path) {
  const aliases = settings?.modelAliases;
  if (aliases === null || typeof aliases !== "object" || Array.isArray(aliases)) {
    throw new Error(`${path}: modelAliases must be an object`);
  }
  return aliases;
}

// Key-order-independent comparison: object order is irrelevant, array order is not.
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function applyRoleMatrix({ canonicalPath, livePath }) {
  const canonical = readJson(canonicalPath);
  const live = readJson(livePath);
  if (live === null || typeof live !== "object" || Array.isArray(live)) {
    throw new Error(`${livePath}: settings must be a JSON object`);
  }
  canonicalAliases(canonical, canonicalPath);
  const owned = {};
  for (const key of OWNED_KEYS) {
    if (canonical?.[key] === undefined) {
      // Repository-owned means an absent canonical key removes the live one; leaving
      // it behind would make the post-sync verification fail with no way to repair.
      if (live[key] !== undefined) owned[key] = undefined;
      continue;
    }
    if (stable(live[key]) === stable(canonical[key])) continue;
    owned[key] = canonical[key];
  }
  if (Object.keys(owned).length === 0) return { changed: false };
  const mode = statSync(livePath).mode & 0o7777;
  const temporary = join(dirname(livePath), `.apply-role-matrix.${randomBytes(6).toString("hex")}`);
  try {
    const next = { ...live, ...owned };
    for (const [key, value] of Object.entries(owned)) if (value === undefined) delete next[key];
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode });
    renameSync(temporary, livePath);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file never existed or was already renamed.
    }
    throw error;
  }
  return { changed: true };
}

function main(argv) {
  const args = parseArgs(argv);
  const { changed } = applyRoleMatrix({ canonicalPath: args.canonical, livePath: args.live });
  process.stdout.write(
    changed
      ? `applied canonical role settings to ${args.live}\n`
      : `canonical role settings already applied: ${args.live}\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`apply-role-matrix: ${error instanceof Error ? error.message : "unknown error"}\n${USAGE}\n`);
    process.exit(1);
  }
}
