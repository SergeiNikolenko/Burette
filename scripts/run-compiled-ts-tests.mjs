#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_TSCONFIG = join(REPO_ROOT, "tests", "tsconfig.compiled.base.json");
const ROOT_TSCONFIG = join(REPO_ROOT, "tsconfig.json");
const CACHE_DIR = join(REPO_ROOT, "node_modules", ".cache", "burette-test-typecheck");
const AMBIENT_DTS = join(REPO_ROOT, "apps", "desktop", "src", "**", "*.d.ts");

function usage() {
  console.error([
    "Usage: node scripts/run-compiled-ts-tests.mjs [options] <file-or-glob...>",
    "Options:",
    "  --allow-js         Enable compilerOptions.allowJs",
    "  --no-ambient       Omit apps/desktop/src/**/*.d.ts ambient declarations",
    "  --types=<a,b>      Override compilerOptions.types (comma-separated)",
    "  --no-types         Set compilerOptions.types to []",
    "  --default-types    Extend root tsconfig.json without restricting types",
    "  --pretty=false     Pass --pretty false to tsc",
  ].join("\n"));
}

function parseArgs(argv) {
  let allowJs = false;
  let includeAmbient = true;
  let typesOverride = undefined;
  let useDefaultTypes = false;
  let prettyFalse = false;
  const targets = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--allow-js") {
      allowJs = true;
    } else if (arg === "--no-allow-js") {
      allowJs = false;
    } else if (arg === "--no-ambient") {
      includeAmbient = false;
    } else if (arg === "--no-types") {
      typesOverride = [];
    } else if (arg === "--default-types") {
      useDefaultTypes = true;
    } else if (arg.startsWith("--types=")) {
      const raw = arg.slice("--types=".length).trim();
      typesOverride = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
    } else if (arg === "--pretty=false") {
      prettyFalse = true;
    } else if (arg === "--pretty" && argv[i + 1] === "false") {
      prettyFalse = true;
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else if (arg.startsWith("-")) {
      console.error(`Unknown option: ${arg}`);
      usage();
      process.exit(2);
    } else {
      targets.push(arg);
    }
  }

  return { allowJs, includeAmbient, typesOverride, useDefaultTypes, prettyFalse, targets };
}

function resolveTscBinary() {
  const localBin = join(
    REPO_ROOT,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "tsc.cmd" : "tsc",
  );
  return existsSync(localBin) ? localBin : "tsc";
}

function toAbs(target) {
  return isAbsolute(target) ? target : resolve(REPO_ROOT, target);
}

const options = parseArgs(process.argv.slice(2));
if (options.targets.length === 0) {
  usage();
  process.exit(2);
}

const compilerOptions = {
  noEmit: true,
  allowJs: options.allowJs,
  checkJs: false,
};
if (options.typesOverride !== undefined) {
  compilerOptions.types = options.typesOverride;
}

const resolvedTargets = options.targets.map(toAbs);
const hasGlob = resolvedTargets.some((t) => /[*?[]/.test(t));
const config = {
  extends: options.useDefaultTypes ? ROOT_TSCONFIG : BASE_TSCONFIG,
  compilerOptions,
};
if (options.includeAmbient) {
  config.include = [AMBIENT_DTS, ...resolvedTargets];
} else if (hasGlob) {
  config.include = resolvedTargets;
} else {
  config.files = resolvedTargets;
  config.include = [];
}

mkdirSync(CACHE_DIR, { recursive: true });
const configPath = join(CACHE_DIR, `tsconfig.${process.pid}-${randomUUID().slice(0, 8)}.json`);

try {
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  const tscArgs = ["--noEmit", "-p", configPath];
  if (options.prettyFalse) {
    tscArgs.push("--pretty", "false");
  }
  const result = spawnSync(resolveTscBinary(), tscArgs, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
} finally {
  rmSync(configPath, { force: true });
}
