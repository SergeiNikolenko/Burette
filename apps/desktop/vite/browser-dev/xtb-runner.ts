import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename as pathBasename, dirname, join, resolve } from "node:path";

import { fileExtension } from "./file-helpers";
import {
  assertBrowserDevDirectChemistryInput,
  browserDevJobKey,
  browserDevJobWasCancelled,
  execBrowserDevJobFile,
  execFileAsync,
  finishBrowserDevJob,
  resolveExecutable,
} from "./job-processes";
import {
  browserDevManagedInstallerName,
  installBrowserDevManagedXtb,
  resolveBrowserDevXtb,
  selectBrowserDevXtb,
  selectedBrowserDevXtbPath,
} from "./xtb-runtime";

const XTB_RUN_METADATA_FILE = ".burette-xtb-run.json";
const XTB_LOG_CAPTURE_BYTES = 128 * 1024;

export type BrowserDevXtbRunRequest = {
  operation?: string;
  jobId?: string | null;
  inputPath?: string | null;
  inputText?: string | null;
  inputExtension?: string | null;
  sourcePath?: string | null;
  label?: string | null;
  method?: string | null;
  charge?: number | null;
  uhf?: number | null;
  optLevel?: string | null;
  solvationModel?: string | null;
  solvent?: string | null;
  threads?: number | null;
  accuracy?: number | null;
  electronicTemperature?: number | null;
  properties?: {
    dipole?: boolean;
    wbo?: boolean;
    population?: boolean;
    molden?: boolean;
    alpha?: boolean;
    fod?: boolean;
    esp?: boolean;
    fukui?: boolean;
  } | null;
  mdTemperature?: number | null;
  mdTimePs?: number | null;
  mdStepFs?: number | null;
  mdSnapshots?: number | null;
  timeoutSeconds?: number | null;
  saveRunFiles?: boolean | null;
};

export type BrowserDevXtbRunnerContext = {
  isDevFileReadAllowed: (path: string) => boolean;
  xtbJobsRoot: string;
};

export async function browserDevXtbStatus() {
  let resolution;
  try {
    resolution = resolveBrowserDevXtb();
  } catch (error) {
    let selectedExecutablePath: string | null = null;
    try {
      selectedExecutablePath = selectedBrowserDevXtbPath();
    } catch (_) {
      selectedExecutablePath = null;
    }
    return {
      installed: false,
      executablePath: null,
      version: null,
      installer: browserDevManagedInstallerName(),
      installHint: error instanceof Error ? error.message : String(error),
      source: null,
      selectedExecutablePath,
    };
  }
  const executable = resolution.executablePath;
  let version: string | null = null;
  try {
    const { stdout, stderr } = await execFileAsync(executable, ["--version"], { timeout: 10_000, maxBuffer: 128 * 1024 });
    const lines = `${stdout || ""}${stderr || ""}`.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    version = lines.find((line) => /\bxtb version\b/iu.test(line)) ?? lines.find((line) => /version/iu.test(line)) ?? null;
  } catch (_) {
    version = null;
  }
  return {
    installed: true,
    executablePath: executable,
    version,
    installer: resolution.source,
    installHint: "xTB is available. Browser dev will use this executable for local xTB jobs.",
    source: resolution.source,
    selectedExecutablePath: resolution.selectedExecutablePath,
  };
}

export async function selectBrowserDevXtbExecutable(executablePath: unknown) {
  await selectBrowserDevXtb(executablePath);
  return browserDevXtbStatus();
}

export async function installBrowserDevXtb() {
  await installBrowserDevManagedXtb();
  return browserDevXtbStatus();
}

export async function runBrowserDevXtbJob(request: BrowserDevXtbRunRequest, context: BrowserDevXtbRunnerContext) {
  const jobKey = browserDevJobKey("xtb", request.jobId);
  try {
    return await runBrowserDevXtbJobImpl(request, jobKey, context);
  } finally {
    finishBrowserDevJob(jobKey);
  }
}

async function runBrowserDevXtbJobImpl(
  request: BrowserDevXtbRunRequest,
  jobKey: string | null,
  context: BrowserDevXtbRunnerContext,
) {
  const executable = resolveBrowserDevXtb().executablePath;
  const operation = request.operation || "properties";
  assertBrowserDevXtbOperation(operation);
  await assertBrowserDevXtbDirectInput(request, context.isDevFileReadAllowed);
  const startedAt = Date.now();
  const workDir = await browserDevXtbWorkDir(request, operation, startedAt, context);
  await writeBrowserDevXtbRunMetadata(workDir, request, operation, startedAt);
  const logPath = join(workDir, "xtb.log");
  const reportPath = join(workDir, "xtb-report.md");
  const inputPath = await prepareBrowserDevXtbInputWithHydrogens(
    await prepareBrowserDevXtbInput(request, workDir, context.isDevFileReadAllowed),
    workDir,
    "input-with-h",
  );
  const args = await buildBrowserDevXtbArgs(request, operation, inputPath, workDir);
  const timeout = Math.min(86_400, Math.max(1, Number(request.timeoutSeconds) || 180)) * 1000;
  const commandEnv = { ...process.env };
  if (Number(request.threads) > 0) commandEnv.OMP_NUM_THREADS = String(request.threads);
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = 0;
  let commandError: unknown = null;
  try {
    const output = await execBrowserDevJobFile(executable, args, {
      cwd: workDir,
      env: commandEnv,
      timeout,
      maxBuffer: XTB_LOG_CAPTURE_BYTES,
    }, jobKey);
    stdout = output.stdout || "";
    stderr = output.stderr || "";
  } catch (error) {
    commandError = error;
    const typed = error as { stdout?: string; stderr?: string; code?: number | string | null };
    stdout = typed.stdout || "";
    stderr = typed.stderr || "";
    exitCode = typeof typed.code === "number" ? typed.code : null;
  }
  const log = `${stdout}${stderr}`;
  await writeFile(logPath, log);
  const cancelled = browserDevJobWasCancelled(jobKey);
  const timedOut = !cancelled && browserDevCommandTimedOut(commandError);
  const artifacts = cancelled || timedOut ? [] : await collectBrowserDevXtbArtifacts(workDir);
  const summary = cancelled || timedOut ? null : await readBrowserDevXtbSummary(workDir);
  const primaryOpenPath = cancelled || timedOut ? null : primaryBrowserDevXtbOpenPath(operation, artifacts);
  const ok = commandError === null && !cancelled;
  const result = {
    ok,
    operation,
    command: [executable, ...args],
    workDir,
    elapsedMs: Date.now() - startedAt,
    exitCode: cancelled ? 130 : timedOut ? 124 : exitCode,
    logPath,
    reportPath,
    primaryOpenPath,
    artifacts,
    summary,
    error: cancelled
      ? "xTB job cancelled."
      : timedOut
        ? `xTB timed out after ${Math.round(timeout / 1000)} seconds. ${truncateText(log, 480)}`
        : ok ? null : `xTB failed. ${truncateText(log || String(commandError), 480)}`,
  };
  await writeBrowserDevXtbReport(reportPath, result, log);
  return result;
}

async function assertBrowserDevXtbDirectInput(
  request: BrowserDevXtbRunRequest,
  isDevFileReadAllowed: (path: string) => boolean,
) {
  const inlineText = typeof request.inputText === "string" && request.inputText.trim() ? request.inputText : "";
  if (inlineText) {
    assertBrowserDevDirectChemistryInput(inlineText, request.inputExtension || "xyz", "xTB");
    return;
  }
  const inputPath = request.inputPath ? resolve(request.inputPath) : "";
  if (!inputPath || !isDevFileReadAllowed(inputPath)) return;
  const text = await readFile(inputPath, "utf8").catch(() => "");
  if (text) assertBrowserDevDirectChemistryInput(text, fileExtension(inputPath), "xTB");
}

async function browserDevXtbWorkDir(
  request: BrowserDevXtbRunRequest,
  operation: string,
  startedAt: number,
  context: BrowserDevXtbRunnerContext,
) {
  if (request.saveRunFiles !== false) {
    const sourcePath = request.sourcePath || request.inputPath;
    if (sourcePath) {
      const inputPath = resolve(sourcePath);
      if (!context.isDevFileReadAllowed(inputPath)) throw new Error(`Forbidden source path: ${inputPath}`);
      const info = await stat(inputPath);
      if (!info.isFile()) throw new Error(`${inputPath} is not a file.`);
      const candidateParent = xtbRunParentForSourcePath(inputPath);
      const parentDir = context.isDevFileReadAllowed(candidateParent)
        ? candidateParent
        : (context.isDevFileReadAllowed(dirname(inputPath)) ? dirname(inputPath) : context.xtbJobsRoot);
      return createBrowserDevXtbRunDir(parentDir, operation);
    }
  }
  const workDir = join(context.xtbJobsRoot, `${startedAt}-${safeSlug(request.label || operation)}`);
  await mkdir(workDir, { recursive: true });
  return workDir;
}

async function createBrowserDevXtbRunDir(parentDir: string, operation: string) {
  const prefix = browserDevXtbRunDirPrefix(operation);
  for (let index = 1; index <= 9999; index += 1) {
    const workDir = join(parentDir, `${prefix}_${index}`);
    try {
      await mkdir(workDir);
      return workDir;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error(`Could not create a ${prefix}_N directory in ${parentDir}.`);
}

function xtbRunParentForSourcePath(sourcePath: string) {
  let parentDir = dirname(sourcePath);
  while (isXtbRunDirName(pathBasename(parentDir))) {
    parentDir = dirname(parentDir);
  }
  return parentDir;
}

function browserDevXtbRunDirPrefix(operation: string) {
  const prefixes: Record<string, string> = {
    optimize: "xtb_optimize",
    properties: "xtb_properties",
    "optimized-hessian": "xtb_hessian",
    vipea: "xtb_ip_ea",
    vfukui: "xtb_fukui",
    md: "xtb_md",
    metadyn: "xtb_metadyn",
  };
  return prefixes[operation] ?? "xtb_run";
}

function isXtbRunDirName(name: string) {
  return /^xtb_(?:run|optimize|properties|hessian|ip_ea|fukui|md|metadyn)_\d+$/u.test(name);
}

async function writeBrowserDevXtbRunMetadata(workDir: string, request: BrowserDevXtbRunRequest, operation: string, startedAt: number) {
  const operationLabel = browserDevXtbOperationLabel(operation);
  const inputLabel = pathBasename(request.sourcePath || request.inputPath || request.label || operation);
  const title = inputLabel ? `${operationLabel} · ${inputLabel}` : operationLabel;
  await writeFile(join(workDir, XTB_RUN_METADATA_FILE), `${JSON.stringify({
    kind: "xtb-run",
    operation,
    operationLabel,
    inputLabel,
    title,
    createdAt: new Date(startedAt).toISOString(),
  }, null, 2)}\n`);
}

function browserDevXtbOperationLabel(operation: string) {
  const labels: Record<string, string> = {
    optimize: "xTB Optimize",
    properties: "xTB Properties",
    cube: "xTB Cube",
    hessian: "xTB Hessian",
    "optimized-hessian": "xTB Optimized Hessian",
    vip: "xTB IP/EA",
    vea: "xTB IP/EA",
    vipea: "xTB IP/EA",
    vfukui: "xTB Fukui",
    vomega: "xTB Omega",
    md: "xTB MD",
    metadyn: "xTB Metadynamics",
  };
  return labels[operation] ?? `xTB ${operation}`;
}

function assertBrowserDevXtbOperation(operation: string) {
  if (operation === "grid-properties") {
    throw new Error("xTB Properties requires one molecule. Open a specific molecule in Mol* before running it.");
  }
}

function browserDevCommandTimedOut(error: unknown) {
  const value = error as { killed?: unknown; signal?: unknown } | null;
  return value?.killed === true && value.signal === "SIGTERM";
}

async function prepareBrowserDevXtbInput(
  request: BrowserDevXtbRunRequest,
  workDir: string,
  isDevFileReadAllowed: (path: string) => boolean,
) {
  const text = typeof request.inputText === "string" ? request.inputText.trim() : "";
  if (text) {
    const inputPath = join(workDir, `input.${safeExtension(request.inputExtension || "xyz")}`);
    await writeFile(inputPath, request.inputText || "");
    return inputPath;
  }
  const inputPath = request.inputPath ? resolve(request.inputPath) : "";
  if (!inputPath) throw new Error("xTB job requires inputPath or inputText.");
  if (!isDevFileReadAllowed(inputPath)) throw new Error(`Forbidden input path: ${inputPath}`);
  const info = await stat(inputPath);
  if (!info.isFile()) throw new Error(`${inputPath} is not a file.`);
  return inputPath;
}

export async function prepareBrowserDevXtbInputWithHydrogens(inputPath: string, workDir: string, outputStem: string) {
  const extension = fileExtension(inputPath);
  const prepLogPath = join(workDir, "xtb-prep.log");
  if (!supportsOpenBabelHydrogenExtension(extension)) {
    await appendBrowserDevXtbPrepLog(
      prepLogPath,
      `Skipped hydrogen preparation for unsupported input extension '${extension}': ${inputPath}`,
    );
    return inputPath;
  }
  const obabel = resolveExecutable("obabel");
  if (!obabel) {
    await appendBrowserDevXtbPrepLog(prepLogPath, "Open Babel executable 'obabel' was not found; xTB will use the original input.");
    return inputPath;
  }
  if (isCifExtension(extension)) {
    return prepareBrowserDevXtbCifInputWithHydrogens(inputPath, workDir, outputStem, obabel, prepLogPath);
  }
  const outputPath = join(workDir, `${outputStem}.${safeExtension(extension)}`);
  try {
    await execFileAsync(obabel, [inputPath, "-O", outputPath, "-h"], { timeout: 120_000, maxBuffer: XTB_LOG_CAPTURE_BYTES });
    const info = await stat(outputPath);
    if (info.isFile() && info.size > 0) {
      await appendBrowserDevXtbPrepLog(prepLogPath, `Prepared xTB input with hydrogens using ${obabel}: ${outputPath}`);
      return outputPath;
    }
    await appendBrowserDevXtbPrepLog(prepLogPath, "Open Babel hydrogen preparation produced an empty file; xTB will use the original input.");
  } catch (error) {
    const typed = error as { stdout?: string; stderr?: string; message?: string };
    await appendBrowserDevXtbPrepLog(
      prepLogPath,
      `Open Babel hydrogen preparation failed; xTB will use the original input. ${truncateText(`${typed.stdout || ""}${typed.stderr || ""}${typed.message || ""}`, 2000)}`,
    );
  }
  return inputPath;
}

async function prepareBrowserDevXtbCifInputWithHydrogens(
  inputPath: string,
  workDir: string,
  outputStem: string,
  obabel: string,
  prepLogPath: string,
) {
  const pdbPath = join(workDir, `${outputStem}-cif.pdb`);
  const outputPath = join(workDir, `${outputStem}.xyz`);
  try {
    await execFileAsync(obabel, [inputPath, "-O", pdbPath], { timeout: 120_000, maxBuffer: XTB_LOG_CAPTURE_BYTES });
    const pdbInfo = await stat(pdbPath);
    if (!pdbInfo.isFile() || pdbInfo.size === 0) {
      await appendBrowserDevXtbPrepLog(prepLogPath, "Open Babel CIF to PDB preparation produced an empty file; xTB will use the original input.");
      return inputPath;
    }
  } catch (error) {
    const typed = error as { stdout?: string; stderr?: string; message?: string };
    await appendBrowserDevXtbPrepLog(
      prepLogPath,
      `Open Babel CIF to PDB preparation failed; xTB will use the original input. ${truncateText(`${typed.stdout || ""}${typed.stderr || ""}${typed.message || ""}`, 2000)}`,
    );
    return inputPath;
  }
  try {
    await execFileAsync(obabel, [pdbPath, "-O", outputPath, "-h"], { timeout: 120_000, maxBuffer: XTB_LOG_CAPTURE_BYTES });
    const info = await stat(outputPath);
    if (info.isFile() && info.size > 0) {
      await appendBrowserDevXtbPrepLog(prepLogPath, `Prepared CIF xTB input as XYZ with hydrogens using ${obabel}: ${outputPath}`);
      return outputPath;
    }
    await appendBrowserDevXtbPrepLog(prepLogPath, "Open Babel CIF hydrogen preparation produced an empty file; xTB will use the original input.");
  } catch (error) {
    const typed = error as { stdout?: string; stderr?: string; message?: string };
    await appendBrowserDevXtbPrepLog(
      prepLogPath,
      `Open Babel CIF hydrogen preparation failed; xTB will use the original input. ${truncateText(`${typed.stdout || ""}${typed.stderr || ""}${typed.message || ""}`, 2000)}`,
    );
  }
  return inputPath;
}

function isCifExtension(extension: string) {
  return ["cif", "mcif", "mmcif"].includes(extension);
}

function supportsOpenBabelHydrogenExtension(extension: string) {
  return ["pdb", "ent", "mol", "mol2", "sdf", "sd", "xyz", "cif", "mcif", "mmcif"].includes(extension);
}

async function appendBrowserDevXtbPrepLog(path: string, message: string) {
  await writeFile(path, `${message}\n`, { flag: "a" });
}

async function buildBrowserDevXtbArgs(request: BrowserDevXtbRunRequest, operation: string, inputPath: string, workDir: string) {
  const args: string[] = [];
  args.push(inputPath);
  if (operation === "optimize") {
    args.push("--opt", xtbOptLevel(request.optLevel), "--json");
  } else if (operation === "properties") {
    args.push("--scc", "--json", ...browserDevXtbPropertyArgs(request.properties));
  } else if (operation === "cube") {
    const inputFile = join(workDir, "xcontrol.inp");
    await writeFile(inputFile, "$cube\n  density=true\n$end\n");
    args.push("--scc", "--json", "--input", inputFile);
  } else if (operation === "hessian") {
    args.push("--hess", "--json");
  } else if (operation === "optimized-hessian") {
    args.push("--ohess", xtbOptLevel(request.optLevel), "--json");
  } else if (["vip", "vea", "vipea", "vfukui", "vomega"].includes(operation)) {
    args.push(`--${operation}`, "--json");
  } else if (operation === "md") {
    const inputFile = join(workDir, "md.inp");
    await writeFile(inputFile, browserDevXtbMdInput(request));
    args.push("--omd", "--input", inputFile);
  } else if (operation === "metadyn") {
    const inputFile = join(workDir, "md.inp");
    await writeFile(inputFile, browserDevXtbMdInput(request));
    args.push("--metadyn", String(clampInteger(request.mdSnapshots, 1, 1000, 100)), "--input", inputFile);
  } else {
    throw new Error(`Unsupported xTB operation: ${operation}`);
  }
  appendBrowserDevXtbCommonArgs(args, request);
  return args;
}

function appendBrowserDevXtbCommonArgs(args: string[], request: BrowserDevXtbRunRequest) {
  if (request.method === "gfn0") args.push("--gfn", "0");
  else if (request.method === "gfn1") args.push("--gfn", "1");
  else if (request.method === "gfnff") args.push("--gfnff");
  else args.push("--gfn", "2");
  if (Number.isFinite(request.charge)) args.push("--chrg", String(request.charge));
  if (Number.isFinite(request.uhf)) args.push("--uhf", String(request.uhf));
  if (Number(request.threads) > 0) args.push("--parallel", String(clampInteger(request.threads, 1, 32, 1)));
  if (Number.isFinite(request.accuracy)) args.push("--acc", String(clampNumber(request.accuracy, 0.05, 10, 1)));
  if (Number.isFinite(request.electronicTemperature)) args.push("--etemp", String(clampInteger(request.electronicTemperature, 50, 5000, 300)));
  const solvent = typeof request.solvent === "string" ? request.solvent.trim() : "";
  const solvationModel = typeof request.solvationModel === "string" ? request.solvationModel.trim().toLowerCase() : "none";
  if (solvent && solvent !== "none" && solvationModel !== "none") {
    args.push(xtbSolvationFlag(solvationModel), solvent);
  }
}

function browserDevXtbPropertyArgs(properties: BrowserDevXtbRunRequest["properties"]) {
  const flags = [];
  const selected = properties || {};
  if (selected.dipole !== false) flags.push("--dipole");
  if (selected.wbo !== false) flags.push("--wbo");
  if (selected.population === true) flags.push("--pop");
  if (selected.molden === true) flags.push("--molden");
  if (selected.alpha === true) flags.push("--alpha");
  if (selected.fod === true) flags.push("--fod");
  if (selected.esp === true) flags.push("--esp");
  if (selected.fukui === true) flags.push("--vfukui");
  return flags;
}

function xtbOptLevel(value: unknown) {
  const text = String(value || "normal").trim().toLowerCase();
  return ["loose", "normal", "tight", "verytight"].includes(text) ? text : "normal";
}

function xtbSolvationFlag(model: string) {
  if (model === "gbsa") return "--gbsa";
  if (model === "cosmo") return "--cosmo";
  if (model === "cpcmx" || model === "cpcm-x") return "--cpcmx";
  return "--alpb";
}

function browserDevXtbMdInput(request: BrowserDevXtbRunRequest) {
  const mdTimePs = clampNumber(request.mdTimePs, 0.05, 100, 2);
  const mdStepFs = clampNumber(request.mdStepFs, 0.1, 10, 1);
  const mdSnapshots = clampInteger(request.mdSnapshots, 1, 1000, 100);
  return [
    "$md",
    `  temp=${clampInteger(request.mdTemperature, 50, 2000, 298)}`,
    `  time=${mdTimePs}`,
    `  step=${mdStepFs}`,
    `  dump=${Math.max(mdStepFs, (mdTimePs * 1000) / mdSnapshots)}`,
    "$end",
    "",
  ].join("\n");
}

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const number = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampNumber(value: unknown, min: number, max: number, fallback: number) {
  const number = Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

async function collectBrowserDevXtbArtifacts(workDir: string) {
  const artifacts = [];
  for (const entry of await readdir(workDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(workDir, entry.name);
    const info = await stat(path);
    const extension = fileExtension(path);
    const kind = browserDevXtbArtifactKind(entry.name, extension);
    if (kind === "internal") continue;
    artifacts.push({ path, title: entry.name, extension, kind, byteCount: info.size });
  }
  return artifacts.sort((left, right) => left.title.localeCompare(right.title));
}

function browserDevXtbArtifactKind(title: string, extension: string) {
  if (
    [XTB_RUN_METADATA_FILE, "xcontrol.inp", "md.inp", "input.sdf", "input.xyz", "input.mol", "input.pdb", "input.cif"].includes(title)
    || title.startsWith("input-with-h.")
    || title.startsWith("input-with-h-")
    || (title.startsWith("secondary-") && title.includes("-with-h."))
    || (title.startsWith("secondary-") && title.includes("-with-h-"))
  ) return "internal";
  if (title === "xtbopt.log") return "trajectory";
  if (["xyz", "sdf", "mol", "pdb", "cif"].includes(extension)) return "structure";
  if (["cub", "cube"].includes(extension)) return "cube";
  if (extension === "json") return "json";
  if (["log", "out"].includes(extension)) return "log";
  if (["trj", "arc"].includes(extension)) return "trajectory";
  if (["md", "txt"].includes(extension)) return "text";
  return "artifact";
}

async function readBrowserDevXtbSummary(workDir: string) {
  let summary: Record<string, unknown> = {};
  for (const name of ["xtbout.json", "xtb.json"]) {
    try {
      summary = JSON.parse(await readFile(join(workDir, name), "utf8"));
      break;
    } catch (_) {}
  }
  const charges = await readBrowserDevNumericRows(join(workDir, "charges"));
  const wbo = await readBrowserDevWboRows(join(workDir, "wbo"));
  const fukui = await readBrowserDevFukuiRows(join(workDir, "xtb.log"));
  const logMetrics = await readBrowserDevXtbLogMetrics(join(workDir, "xtb.log"));
  for (const [key, value] of Object.entries(logMetrics)) {
    if (!(key in summary)) summary[key] = value;
  }
  if (charges.length > 0 && !Array.isArray(summary["partial charges"])) summary.buretteCharges = charges;
  if (wbo.length > 0) summary.buretteWbo = wbo;
  if (fukui.length > 0) summary.buretteFukui = fukui;
  return Object.keys(summary).length > 0 ? summary : null;
}

async function readBrowserDevXtbLogMetrics(path: string) {
  try {
    return parseBrowserDevXtbLogMetrics(await readFile(path, "utf8"));
  } catch (_) {
    return {};
  }
}

function parseBrowserDevXtbLogMetrics(text: string) {
  const metrics: Record<string, unknown> = {};
  let inDipole = false;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const lower = trimmed.toLowerCase();
    if ((trimmed.includes(":: total energy") || trimmed.includes("| TOTAL ENERGY")) && !lower.includes("gain")) {
      const [energy] = parseBrowserDevXtbFloatValues(trimmed);
      if (Number.isFinite(energy)) metrics["total energy"] = energy;
    }
    if (trimmed.includes(":: HOMO-LUMO gap") || trimmed.includes("| HOMO-LUMO GAP")) {
      const [gap] = parseBrowserDevXtbFloatValues(trimmed);
      if (Number.isFinite(gap)) metrics["HOMO-LUMO gap / eV"] = gap;
    }
    if (lower === "molecular dipole:") {
      inDipole = true;
      continue;
    }
    if (inDipole) {
      if (lower.startsWith("full:")) {
        const values = parseBrowserDevXtbFloatValues(trimmed);
        if (values.length >= 3) metrics["dipole / a.u."] = values.slice(0, 3);
        inDipole = false;
      } else if (trimmed.startsWith("molecular quadrupole")) {
        inDipole = false;
      }
    }
  }
  return metrics;
}

function parseBrowserDevXtbFloatValues(line: string) {
  return line
    .split(/\s+/u)
    .map((token) => token.replace(/^[^0-9+\-.eE]+|[^0-9+\-.eE]+$/gu, ""))
    .map((token) => Number.parseFloat(token))
    .filter(Number.isFinite);
}

async function readBrowserDevNumericRows(path: string) {
  try {
    return (await readFile(path, "utf8"))
      .split(/\r?\n/u)
      .map((line) => Number.parseFloat(line.trim()))
      .filter(Number.isFinite);
  } catch (_) {
    return [];
  }
}

async function readBrowserDevWboRows(path: string) {
  try {
    return (await readFile(path, "utf8"))
      .split(/\r?\n/u)
      .map((line) => line.trim().split(/\s+/u).map(Number))
      .filter((row) => row.length >= 3 && row.every(Number.isFinite))
      .map(([from, to, order]) => ({ from, to, order }));
  } catch (_) {
    return [];
  }
}

async function readBrowserDevFukuiRows(path: string) {
  try {
    return parseBrowserDevFukuiRows(await readFile(path, "utf8"));
  } catch (_) {
    return [];
  }
}

function parseBrowserDevFukuiRows(text: string) {
  const rows: Array<{ atom: number; element: string; fplus: number; fminus: number; fzero: number }> = [];
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => line.includes("Fukui functions:"));
  if (start < 0) return rows;
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(\d+)\s*([A-Za-z]{1,3})\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/u);
    if (!match) {
      if (rows.length > 0) break;
      continue;
    }
    rows.push({
      atom: Number(match[1]),
      element: match[2],
      fplus: Number(match[3]),
      fminus: Number(match[4]),
      fzero: Number(match[5]),
    });
  }
  return rows;
}

function primaryBrowserDevXtbOpenPath(operation: string, artifacts: Awaited<ReturnType<typeof collectBrowserDevXtbArtifacts>>) {
  const preferred = operation === "optimize"
    ? ["xtbopt.xyz", "xtbopt.pdb", "xtbopt.sdf", "xtbopt.mol", "xtbopt.log"]
    : operation === "optimized-hessian"
      ? ["xtbopt.xyz", "xtbopt.pdb", "xtbopt.sdf", "xtbopt.mol"]
    : operation === "cube"
      ? ["density.cub", "fod.cub", "density.cube"]
      : operation === "md" || operation === "metadyn"
        ? ["xtb.trj", "xtbopt.xyz"]
        : [];
  for (const name of preferred) {
    const artifact = artifacts.find((item) => item.title === name);
    if (artifact) return artifact.path;
  }
  return null;
}

async function writeBrowserDevXtbReport(path: string, result: Awaited<ReturnType<typeof runBrowserDevXtbJob>>, log: string) {
  const lines = [
    "# xTB Job Report",
    "",
    `- Operation: \`${result.operation}\``,
    `- Status: \`${result.exitCode === 130 ? "cancelled" : result.ok ? "success" : result.primaryOpenPath ? "recovered" : "failed"}\``,
    `- Exit code: \`${result.exitCode ?? "none"}\``,
    `- Elapsed: \`${result.elapsedMs}\` ms`,
    `- Work directory: \`${result.workDir}\``,
    result.primaryOpenPath ? `- Primary artifact: \`${result.primaryOpenPath}\`` : null,
    result.error ? `- Error: \`${result.error.replaceAll("`", "'")}\`` : null,
    "",
    "## Command",
    "",
    "```text",
    result.command.join(" "),
    "```",
    "",
    "## Artifacts",
    "",
    result.artifacts.length ? result.artifacts.map((artifact) => `- \`${artifact.path}\` (${artifact.kind}, ${artifact.byteCount} bytes)`).join("\n") : "No artifacts were produced.",
    "",
    "## JSON Summary",
    "",
    "```json",
    JSON.stringify(result.summary ?? {}, null, 2),
    "```",
    "",
    "## Log Tail",
    "",
    "```text",
    truncateText(log, 8000),
    "```",
    "",
  ].filter((line) => line !== null);
  await writeFile(path, `${lines.join("\n")}\n`);
}

function safeSlug(value: string) {
  const slug = value.toLowerCase().replace(/[^a-z0-9_-]+/gu, "-").replace(/^-+|-+$/gu, "");
  return slug || "xtb-job";
}

function safeExtension(value: string) {
  const extension = value.toLowerCase().replace(/^\./u, "").replace(/[^a-z0-9]+/gu, "");
  return extension || "xyz";
}

function truncateText(text: string, limit: number) {
  return text.length <= limit ? text : `${text.slice(0, limit)}...`;
}
