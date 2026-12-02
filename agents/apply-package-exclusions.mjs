#!/usr/bin/env node
// Apply the repository-owned package exclusions to a host's live Pi settings.
//
// `sync_pi` keeps the live `settings.json` because it carries the host's own
// enabledModels, providers and compaction overrides. The object-form package
// entries are not host state, though: `extensions`/`skills` selectors decide
// which extension files load, and check-config.sh compares them with the
// canonical file. A host that installed before a selector was added therefore
// fails the check and cannot be repaired by a rerun. This helper copies only
// those selectors, and writes nothing when they already match.
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

const USAGE = "usage: apply-package-exclusions.mjs --canonical <settings.json> --live <settings.json>";
const OWNED_KEYS = ["extensions", "skills"];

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

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function baseSource(source) {
  const value = String(source ?? "");
  const at = value.lastIndexOf("@");
  // The scope marker of a scoped npm package is not a pin: `npm:@scope/name` keeps
  // its source, while `npm:@scope/name@1.2.3` and `git:host/repo@feat/branch` strip.
  if (at <= value.indexOf(":") + 1) return value;
  return value.slice(0, at);
}

export function applyPackageExclusions({ canonicalPath, livePath }) {
  const canonical = readJson(canonicalPath);
  const live = readJson(livePath);
  if (!isRecord(live)) throw new Error(`${livePath}: settings must be a JSON object`);
  const canonicalPackages = (canonical?.packages ?? []).filter((entry) => isRecord(entry) && typeof entry.source === "string");
  const selectors = (reference) => Object.fromEntries(OWNED_KEYS.map((key) => [key, reference[key] ?? []]));
  let changed = false;
  const matched = new Set();
  const packages = [];
  for (const entry of live.packages ?? []) {
    const source = isRecord(entry) ? entry.source : entry;
    const reference = typeof source === "string"
      ? canonicalPackages.find((candidate) => baseSource(candidate.source) === baseSource(source))
      : undefined;
    if (!reference) {
      packages.push(entry);
      continue;
    }
    matched.add(baseSource(reference.source));
    const owned = selectors(reference);
    if (!isRecord(entry)) {
      // A string pin keeps its version and gains the canonical selectors, so the
      // selectors apply and the host's pin is not rewritten.
      const converted = { source: entry, ...owned };
      if (!OWNED_KEYS.some((key) => owned[key].length > 0)) {
        packages.push(entry);
        continue;
      }
      packages.push(converted);
      changed = true;
      continue;
    }
    const merged = { ...entry };
    for (const key of OWNED_KEYS) {
      if (stable(entry[key] ?? []) === stable(owned[key])) continue;
      merged[key] = owned[key];
      changed = true;
    }
    packages.push(merged);
  }
  // A canonical object package that the host never recorded would keep the sync
  // verification failing forever, so it is added with its canonical selectors.
  for (const reference of canonicalPackages) {
    if (matched.has(baseSource(reference.source))) continue;
    packages.push({ ...reference });
    changed = true;
  }
  if (!changed) return { changed: false };
  const mode = statSync(livePath).mode & 0o7777;
  const temporary = join(dirname(livePath), `.apply-package-exclusions.${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(temporary, `${JSON.stringify({ ...live, packages }, null, 2)}\n`, { mode });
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
  const { changed } = applyPackageExclusions({ canonicalPath: args.canonical, livePath: args.live });
  process.stdout.write(
    changed
      ? `applied canonical package selectors to ${args.live}\n`
      : `canonical package selectors already applied: ${args.live}\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `apply-package-exclusions: ${error instanceof Error ? error.message : "unknown error"}\n${USAGE}\n`,
    );
    process.exit(1);
  }
}
