#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MDSMOOTH_TEST_DIR = "tests/mdsmooth_core";
const CORE_ONLY_FILES = [
  "tests/mdsmooth_core/test_filter.py",
  "tests/mdsmooth_core/test_kinetic.py",
  "tests/mdsmooth_core/test_learned.py",
];
const extraArgs = process.argv.slice(2);

function hasPythonModules(pythonBin, modules) {
  const check = spawnSync(
    pythonBin,
    ["-c", `import ${modules.join(", ")}`],
    { cwd: REPO_ROOT, stdio: "ignore" },
  );
  return !check.error && check.status === 0;
}

function findUvBinary() {
  const candidates = [
    "uv",
    join(homedir(), ".local", "bin", "uv"),
    "/opt/homebrew/bin/uv",
    "/usr/local/bin/uv",
  ];
  for (const candidate of candidates) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: REPO_ROOT, stdio: "inherit" });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (hasPythonModules("python3", ["pytest", "numpy", "scipy", "MDAnalysis"])) {
  run("python3", ["-m", "pytest", "-q", MDSMOOTH_TEST_DIR, ...extraArgs]);
}

const uvBin = findUvBinary();
if (uvBin) {
  run(uvBin, [
    "run",
    "--python",
    "3.12",
    "--with",
    "pytest",
    "--with",
    "numpy",
    "--with",
    "scipy",
    "--with",
    "MDAnalysis",
    "pytest",
    "-q",
    MDSMOOTH_TEST_DIR,
    ...extraArgs,
  ]);
}

if (hasPythonModules("python3", ["pytest", "numpy", "scipy"])) {
  console.warn("mdsmooth_core: MDAnalysis not available; running pure numpy/scipy tests only.");
  run("python3", ["-m", "pytest", "-q", ...CORE_ONLY_FILES, ...extraArgs]);
}

const message =
  "mdsmooth_core: skipped (install uv, or python3 with pytest, numpy, scipy, and MDAnalysis; set BURETTE_REQUIRE_MDSMOOTH=1 to fail instead).";
if (process.env.BURETTE_REQUIRE_MDSMOOTH === "1") {
  console.error(message);
  process.exit(1);
}
console.warn(message);
