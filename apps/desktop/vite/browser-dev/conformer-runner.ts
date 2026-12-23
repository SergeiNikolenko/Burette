import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename as pathBasename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { canonicalExistingPath } from "./file-discovery";

import { conformerPythonStatusCandidates } from "./conformer-inline-runner";
import { DEV_FILE_SIZE_LIMIT, fileExtension, fileTitle } from "./file-helpers";
import {
  assertBrowserDevDirectChemistryInput,
  browserDevExecutableVersion,
  browserDevJobKey,
  browserDevJobWasCancelled,
  finishBrowserDevJob,
  resolveExecutable,
  runBrowserDevLoggedExecutable,
} from "./job-processes";
import { prepareBrowserDevXtbInputWithHydrogens } from "./xtb-runner";
import { resolveBrowserDevXtb } from "./xtb-runtime";
import { readOptionalInteger, readOptionalNumber } from "./xyzrender-controls";

const CONFORMER_RUN_METADATA_FILE = ".burette-conformer-run.json";

export type BrowserDevConformerRunRequest = {
  operation?: unknown;
  jobId?: unknown;
  path?: unknown;
  title?: unknown;
  extension?: unknown;
  inputDataBase64?: unknown;
  outputDirectory?: unknown;
  workDir?: unknown;
  method?: unknown;
  solvent?: unknown;
  charge?: unknown;
  uhf?: unknown;
  threads?: unknown;
  timeoutSeconds?: unknown;
  energyWindowKcalMol?: unknown;
  rmsdThresholdAngstrom?: unknown;
  samplingMode?: unknown;
  prismEnergySort?: unknown;
};

export type BrowserDevConformerRunnerContext = {
  isDevFileReadAllowed: (path: string) => boolean;
  conformerJobsRoot: string;
  ccdCacheRoot: string;
  rdkitCrestPrepScriptPath: string;
};

export async function browserDevConformerStatus() {
  const crest = resolveExecutable("crest");
  const prism = resolveExecutable("prism_pruner") ?? resolveExecutable("prism-pruner");
  const obabel = resolveExecutable("obabel");
  return {
    openbabel: obabel
      ? {
          installed: true,
          executable: obabel,
          version: await browserDevExecutableVersion(obabel, ["--version"]),
          installHint: "Open Babel is available for conformer input preparation.",
        }
      : {
          installed: false,
          executable: null,
          version: null,
          installHint: "Install Open Babel or expose obabel on PATH to prepare non-XYZ CREST inputs.",
        },
    crest: crest
      ? {
          installed: true,
          executable: crest,
          version: await browserDevExecutableVersion(crest, ["--version"]),
          installHint: "CREST is available. Browser dev will use this executable for conformer generation.",
        }
      : {
          installed: false,
          executable: null,
          version: null,
          installHint: "Install CREST with pixi global install crest, conda-forge, or expose crest on PATH.",
        },
    prism: prism
      ? {
          installed: true,
          executable: prism,
          version: await browserDevExecutableVersion(prism, ["--help"]),
          installHint: "PRISM Pruner is available. Browser dev will use this executable for ensemble pruning.",
        }
      : {
          installed: false,
          executable: null,
          version: null,
          installHint: "Install PRISM Pruner with uv tool install prism_pruner, or expose prism_pruner on PATH.",
        },
  };
}

export async function prepareBrowserDevConformerJob(
  request: BrowserDevConformerRunRequest,
  context: BrowserDevConformerRunnerContext,
) {
  const operation = browserDevConformerOperation(request.operation);
  const outputRoot = browserDevConformerOutputRoot(request, context);
  const workDir = await createBrowserDevConformerRunDir(outputRoot, operation);
  const logPath = join(workDir, `${operation}.log`);
  const reportPath = join(workDir, `${operation}-report.md`);
  await writeBrowserDevConformerRunMetadata(workDir, request, operation, Date.now());
  await writeFile(logPath, "Waiting for job to start...\n", "utf8");
  await writeFile(reportPath, "# Conformer Job\n\nStatus: waiting for job to start.\n", "utf8");
  return { operation, workDir, logPath, reportPath, outputRoot };
}

export async function runBrowserDevConformerJob(
  request: BrowserDevConformerRunRequest,
  context: BrowserDevConformerRunnerContext,
) {
  const jobKey = browserDevJobKey("conformer", request.jobId);
  try {
    return await runBrowserDevConformerJobImpl(request, jobKey, context);
  } finally {
    finishBrowserDevJob(jobKey);
  }
}

async function runBrowserDevConformerJobImpl(
  request: BrowserDevConformerRunRequest,
  jobKey: string | null,
  context: BrowserDevConformerRunnerContext,
) {
  const operation = browserDevConformerOperation(request.operation);
  const executable = operation === "crest-generate"
    ? resolveExecutable("crest")
    : resolveExecutable("prism_pruner") ?? resolveExecutable("prism-pruner");
  if (!executable) {
    throw new Error(operation === "crest-generate"
      ? "CREST executable was not found. Install it with pixi global install crest or expose crest on PATH."
      : "PRISM Pruner executable was not found. Install it with uv tool install prism_pruner or expose prism_pruner on PATH.");
  }
  const startedAt = Date.now();
  const outputRoot = browserDevConformerOutputRoot(request, context);
  const requestedWorkDir = typeof request.workDir === "string" && request.workDir.trim() ? resolve(request.workDir) : "";
  const workDir = requestedWorkDir && isPathAtOrUnder(requestedWorkDir, outputRoot)
    ? requestedWorkDir
    : await createBrowserDevConformerRunDir(outputRoot, operation);
  await mkdir(workDir, { recursive: true });
  await writeBrowserDevConformerRunMetadata(workDir, request, operation, startedAt);
  const logPath = join(workDir, `${operation}.log`);
  const reportPath = join(workDir, `${operation}-report.md`);
  const timeout = Math.max(5, Math.min(86_400, Number(request.timeoutSeconds) || (operation === "crest-generate" ? 3600 : 300))) * 1000;
  const copiedInput = await browserDevConformerInputPath(request, workDir, context.isDevFileReadAllowed);
  const inputBytes = await readFile(copiedInput.inputPath);
  const inputText = inputBytes.toString("utf8");
  assertBrowserDevDirectChemistryInput(inputText, copiedInput.inputExtension, operation === "crest-generate" ? "CREST" : "PRISM");
  let preparedInput = operation === "crest-generate"
    ? await prepareBrowserDevCrestInput(copiedInput.inputPath, inputText, workDir, jobKey, context)
    : { path: copiedInput.inputPath, text: inputText, source: "input" };
  let runRequest = request;
  let args = operation === "crest-generate"
    ? browserDevCrestArgs(runRequest, preparedInput.path, inputText, preparedInput.text, preparedInput.source)
    : browserDevPrismArgs(runRequest, copiedInput.inputPath);
  let exitCode = 1;
  let log = "";
  const recoveries: string[] = [];
  try {
    const result = await runBrowserDevLoggedExecutable(executable, args, workDir, logPath, timeout, jobKey);
    exitCode = result.status;
    log = result.log;
    if (operation === "crest-generate" && shouldRetryCrestWithXtbPreopt(request, exitCode, log)) {
      let xtb: string | null = null;
      try {
        xtb = resolveBrowserDevXtb().executablePath;
      } catch (_) {
        xtb = null;
      }
      if (xtb) {
        const recovery = "xTB pre-optimization after CREST initial geometry optimization failure";
        const xtbLogPath = join(workDir, `${operation}-xtb-preopt.log`);
        const preoptCharge = effectiveConformerCharge(request, preparedInput.text, preparedInput.source);
        const xtbArgs = browserDevXtbPreoptArgs(request, preparedInput.path, preparedInput.text, preparedInput.source);
        const xtbResult = await runBrowserDevLoggedExecutable(xtb, xtbArgs, workDir, xtbLogPath, timeout, jobKey);
        log = `${log}\n\n--- ${recovery} ---\n\n${xtbResult.log}`;
        const xtbOptPath = await browserDevXtbPreoptResultPath(workDir);
        if (xtbResult.status === 0 && xtbOptPath) {
          const xtbOptText = await readFile(xtbOptPath, "utf8");
          preparedInput = { path: xtbOptPath, text: xtbOptText, source: "xtb:preopt" };
          const retryLogPath = join(workDir, `${operation}-xtb-preopt-retry.log`);
          runRequest = { ...request, charge: preoptCharge ?? request.charge };
          const retryArgs = browserDevCrestArgs(runRequest, preparedInput.path, inputText, preparedInput.text, preparedInput.source);
          const retry = await runBrowserDevLoggedExecutable(executable, retryArgs, workDir, retryLogPath, timeout, jobKey);
          recoveries.push(recovery);
          log = `${log}\n\n--- CREST retry after xTB pre-optimization ---\n\n${retry.log}`;
          await writeFile(logPath, log || "(no output)\n", "utf8");
          exitCode = retry.status;
          args = retryArgs;
          if (shouldRetryCrestWithoutSolventAfterPreopt(runRequest, exitCode, retry.log)) {
            const solventRecovery = "CREST retry without implicit solvent after xTB pre-optimization";
            const solventRetryLogPath = join(workDir, `${operation}-xtb-preopt-vacuum-retry.log`);
            const solventRetryRequest = { ...runRequest, solvent: "none" };
            const solventRetryArgs = browserDevCrestArgs(solventRetryRequest, preparedInput.path, inputText, preparedInput.text, preparedInput.source);
            const solventRetry = await runBrowserDevLoggedExecutable(executable, solventRetryArgs, workDir, solventRetryLogPath, timeout, jobKey);
            recoveries.push(solventRecovery);
            log = `${log}\n\n--- ${solventRecovery} ---\n\n${solventRetry.log}`;
            await writeFile(logPath, log || "(no output)\n", "utf8");
            exitCode = solventRetry.status;
            args = solventRetryArgs;
            runRequest = solventRetryRequest;
          }
        } else {
          await writeFile(logPath, log || "(no output)\n", "utf8");
        }
      }
    }
    if (operation === "crest-generate" && shouldRetryCrestWithGfnff(request, exitCode, log)) {
      const recovery = "GFN-FF retry after initial geometry optimization failure";
      const retryLogPath = join(workDir, `${operation}-gfnff-retry.log`);
      const retryArgs = browserDevCrestArgs(
        { ...runRequest, method: "gfnff" },
        preparedInput.path,
        inputText,
        preparedInput.text,
        preparedInput.source,
      );
      const retry = await runBrowserDevLoggedExecutable(executable, retryArgs, workDir, retryLogPath, timeout, jobKey);
      recoveries.push(recovery);
      log = `${log}\n\n--- ${recovery} ---\n\n${retry.log}`;
      await writeFile(logPath, log || "(no output)\n", "utf8");
      exitCode = retry.status;
      args = retryArgs;
    }
  } catch (error) {
    exitCode = 1;
    log = error instanceof Error ? error.stack ?? error.message : String(error);
    await writeFile(logPath, `${log}\n`, "utf8");
  }
  const cancelled = browserDevJobWasCancelled(jobKey);
  if (cancelled) {
    exitCode = 130;
    log = log || "Conformer job cancelled.\n";
    await writeFile(logPath, log, "utf8");
  }
  const artifacts = cancelled ? [] : await collectBrowserDevConformerArtifacts(workDir);
  const recoveredPrimaryOpenPath = exitCode !== 0 && exitCode !== 124
    ? primaryBrowserDevConformerOpenPath(operation, artifacts, true)
    : null;
  const primaryOpenPath = primaryBrowserDevConformerOpenPath(operation, artifacts, exitCode === 0) ?? recoveredPrimaryOpenPath;
  const ok = !cancelled && (exitCode === 0 || recoveredPrimaryOpenPath !== null);
  const result = {
    ok,
    operation,
    title: copiedInput.inputTitle,
    inputPath: copiedInput.sourcePath,
    workDir,
    logPath,
    reportPath,
    exitCode,
    errorSummary: cancelled
      ? "Conformer job cancelled."
      : recoveredPrimaryOpenPath
        ? browserDevConformerRecoverySummary(operation, recoveredPrimaryOpenPath, exitCode)
        : browserDevConformerErrorSummary(operation, exitCode, log, preparedInput.source, inputText),
    elapsedMs: Date.now() - startedAt,
    command: [executable, ...args],
    preparation: { path: preparedInput.path, source: preparedInput.source },
    recovery: recoveries.length > 0 ? recoveries.join("; ") : null,
    artifacts,
    primaryOpenPath,
  };
  await writeBrowserDevConformerReport(reportPath, result, log);
  return result;
}

function browserDevConformerOperation(value: unknown): "crest-generate" | "prism-prune" {
  if (value === "crest-generate" || value === "prism-prune") return value;
  throw new Error(`Unsupported conformer operation: ${String(value || "missing")}`);
}

function browserDevConformerOutputRoot(
  request: BrowserDevConformerRunRequest,
  context: BrowserDevConformerRunnerContext,
) {
  const requested = typeof request.outputDirectory === "string" && request.outputDirectory.trim()
    ? resolve(request.outputDirectory)
    : "";
  if (requested && context.isDevFileReadAllowed(requested)) return requested;
  const inputPath = typeof request.path === "string" && request.path.trim() ? resolve(request.path) : "";
  if (inputPath && context.isDevFileReadAllowed(inputPath)) {
    let candidate = dirname(inputPath);
    try {
      if (existsSync(inputPath) && statSync(inputPath).isDirectory()) candidate = inputPath;
    } catch {}
    if (context.isDevFileReadAllowed(candidate)) return candidate;
  }
  return context.conformerJobsRoot;
}

function isPathAtOrUnder(path: string, root: string) {
  const relation = relative(canonicalExistingPath(root), canonicalExistingPath(path));
  return relation === "" || (!isAbsolute(relation) && relation !== ".." && !relation.startsWith(`..${sep}`));
}

async function createBrowserDevConformerRunDir(parentDir: string, operation: "crest-generate" | "prism-prune") {
  const prefix = operation === "prism-prune" ? "prism_run" : "crest_run";
  await mkdir(parentDir, { recursive: true });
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

async function writeBrowserDevConformerRunMetadata(workDir: string, request: BrowserDevConformerRunRequest, operation: "crest-generate" | "prism-prune", startedAt: number) {
  const operationLabel = operation === "prism-prune" ? "PRISM Prune" : "CREST Generate";
  const inputLabel = typeof request.title === "string" && request.title.trim()
    ? request.title.trim()
    : pathBasename(typeof request.path === "string" ? request.path : operation);
  await writeFile(join(workDir, CONFORMER_RUN_METADATA_FILE), `${JSON.stringify({
    kind: "conformer-run",
    operation,
    operationLabel,
    inputLabel,
    title: `${operationLabel} · ${inputLabel}`,
    createdAt: new Date(startedAt).toISOString(),
  }, null, 2)}\n`, "utf8");
}

async function browserDevConformerInputPath(
  request: BrowserDevConformerRunRequest,
  workDir: string,
  isDevFileReadAllowed: (path: string) => boolean,
) {
  const sourcePath = typeof request.path === "string" && request.path.trim() ? resolve(request.path) : "";
  const title = typeof request.title === "string" && request.title.trim()
    ? request.title.trim()
    : (sourcePath ? pathBasename(sourcePath) : "input");
  const extension = browserDevConformerInputExtension(request);
  const inputPath = join(workDir, `input.${extension}`);
  if (typeof request.inputDataBase64 === "string" && request.inputDataBase64.trim()) {
    const bytes = Buffer.from(request.inputDataBase64, "base64");
    if (bytes.length === 0 || bytes.length > DEV_FILE_SIZE_LIMIT) throw new Error("Inline conformer input is empty or too large.");
    await writeFile(inputPath, bytes);
    return { inputPath, sourcePath: inputPath, inputTitle: title, inputExtension: extension };
  }
  if (!sourcePath || !isDevFileReadAllowed(sourcePath)) throw new Error("Input path is not available to browser dev.");
  const bytes = await readFile(sourcePath);
  await writeFile(inputPath, bytes);
  return { inputPath, sourcePath, inputTitle: title, inputExtension: extension };
}

function browserDevConformerInputExtension(request: BrowserDevConformerRunRequest) {
  const raw = typeof request.extension === "string" && request.extension.trim()
    ? request.extension
    : typeof request.path === "string" ? fileExtension(request.path) : "xyz";
  const extension = raw.toLowerCase().replace(/^\./u, "");
  return ["xyz", "sdf", "sd", "mol", "mol2", "pdb", "pdbqt", "ent", "cif", "mcif", "mmcif"].includes(extension) ? extension : "xyz";
}

async function prepareBrowserDevCrestInput(
  inputPath: string,
  inputText: string,
  workDir: string,
  jobKey: string | null,
  context: BrowserDevConformerRunnerContext,
) {
  const rawPdbLigandSelection = isRawPdbLigandSelection(inputText);
  if (!rawPdbLigandSelection && shouldUsePreparedSdfDirectly(inputPath, inputText)) {
    const rdkitPrepared = await prepareBrowserDevCrestInputWithRdkit(inputPath, workDir, "input:prepared_sdf", jobKey, context.rdkitCrestPrepScriptPath);
    if (rdkitPrepared) return rdkitPrepared;
    return { path: inputPath, text: inputText, source: "input:prepared_sdf" };
  }
  const ligandCode = rawPdbLigandSelection ? rawPdbLigandCode(inputText) : null;
  if (ligandCode) {
    const ccdSdf = await fetchBrowserDevCcdIdealSdf(ligandCode, context.ccdCacheRoot);
    if (ccdSdf) {
      const preparedPath = join(workDir, `prepared_${ligandCode.toLowerCase()}_ccd.sdf`);
      await writeFile(preparedPath, ccdSdf.text, "utf8");
      const rdkitPrepared = await prepareBrowserDevCrestInputWithRdkit(preparedPath, workDir, ccdSdf.source, jobKey, context.rdkitCrestPrepScriptPath);
      if (rdkitPrepared) return rdkitPrepared;
      return { path: preparedPath, text: ccdSdf.text, source: ccdSdf.source };
    }
  }
  if (rawPdbLigandSelection || shouldPrepareBrowserDevCrestInputWithOpenBabel(inputPath)) {
    const obabel = resolveExecutable("obabel");
    if (!obabel) return { path: inputPath, text: inputText, source: "input" };
    const preparedPath = join(workDir, "prepared_obabel.sdf");
    const prepLogPath = join(workDir, "ligand-prep.log");
    const prepArgs = [inputPath, "-O", preparedPath, "-h"];
    if (shouldGenerateBrowserDevCrestInput3d(inputText)) prepArgs.push("--gen3d");
    const { status } = await runBrowserDevLoggedExecutable(obabel, prepArgs, workDir, prepLogPath, 120_000, jobKey);
    if (status === 0 && existsSync(preparedPath)) {
      const preparedText = await readFile(preparedPath, "utf8");
      const source = prepArgs.includes("--gen3d") ? "obabel:gen3d_add_h" : "obabel:add_h";
      const rdkitPrepared = await prepareBrowserDevCrestInputWithRdkit(preparedPath, workDir, source, jobKey, context.rdkitCrestPrepScriptPath);
      if (rdkitPrepared) return rdkitPrepared;
      return { path: preparedPath, text: preparedText, source };
    }
  }
  const xTbPreparedPath = await prepareBrowserDevXtbInputWithHydrogens(inputPath, workDir, "input-with-h");
  if (xTbPreparedPath !== inputPath) {
    const preparedText = await readFile(xTbPreparedPath, "utf8");
    const rdkitPrepared = await prepareBrowserDevCrestInputWithRdkit(xTbPreparedPath, workDir, "obabel:add_h", jobKey, context.rdkitCrestPrepScriptPath);
    if (rdkitPrepared) return rdkitPrepared;
    return { path: xTbPreparedPath, text: preparedText, source: "obabel:add_h" };
  }
  const rdkitPrepared = await prepareBrowserDevCrestInputWithRdkit(inputPath, workDir, "input", jobKey, context.rdkitCrestPrepScriptPath);
  if (rdkitPrepared) return rdkitPrepared;
  return { path: inputPath, text: inputText, source: "input" };
}

function shouldUsePreparedSdfDirectly(inputPath: string, inputText: string) {
  const extension = fileExtension(inputPath);
  if (extension !== "sdf" && extension !== "sd") return false;
  if (!isValidSdfText(inputText)) return false;
  const stats = sdfAtomBlockStats(inputText);
  return stats.atomCount > 0 && stats.hasExplicitHydrogen && stats.hasNonPlanar3dCoordinates;
}

function shouldPrepareBrowserDevCrestInputWithOpenBabel(inputPath: string) {
  const extension = fileExtension(inputPath);
  return ["sdf", "sd", "mol", "mol2", "pdb", "pdbqt", "ent", "cif", "mcif", "mmcif"].includes(extension);
}

function shouldGenerateBrowserDevCrestInput3d(inputText: string) {
  const stats = sdfAtomBlockStats(inputText);
  if (stats.atomCount > 0) return !stats.hasNonPlanar3dCoordinates;
  return false;
}

async function prepareBrowserDevCrestInputWithRdkit(
  inputPath: string,
  workDir: string,
  source: string,
  jobKey: string | null,
  rdkitCrestPrepScriptPath: string,
) {
  if (!shouldPrepareBrowserDevCrestInputWithRdkit(inputPath)) return null;
  const preparedPath = join(workDir, "prepared_rdkit.sdf");
  const prepLogPath = join(workDir, "rdkit-prep.log");
  const commands = browserDevRdkitPrepCommands(inputPath, preparedPath, rdkitCrestPrepScriptPath);
  for (const command of commands) {
    const { status } = await runBrowserDevLoggedExecutable(command.executable, command.args, workDir, prepLogPath, 300_000, jobKey);
    if (status !== 0 || !existsSync(preparedPath)) continue;
    const preparedText = await readFile(preparedPath, "utf8");
    if (!isValidSdfText(preparedText)) continue;
    return { path: preparedPath, text: preparedText, source: `${source}:rdkit_mmff` };
  }
  return null;
}

function shouldPrepareBrowserDevCrestInputWithRdkit(inputPath: string) {
  const extension = fileExtension(inputPath);
  return ["sdf", "sd", "mol", "mol2", "pdb", "pdbqt", "ent"].includes(extension);
}

function browserDevRdkitPrepCommands(inputPath: string, outputPath: string, rdkitCrestPrepScriptPath: string) {
  const scriptArgs = [rdkitCrestPrepScriptPath, inputPath, outputPath];
  const commands = conformerPythonStatusCandidates().map((python) => ({
    executable: python.command,
    args: [...python.args, ...scriptArgs],
  }));
  const uv = resolveExecutable("uv");
  if (uv) commands.push({ executable: uv, args: ["run", "--with", "rdkit", "python", ...scriptArgs] });
  return commands;
}

function sdfAtomBlockStats(inputText: string) {
  const lines = inputText.split(/\r?\n/u);
  const countsIndex = lines.findIndex((line) => /V2000/u.test(line) && /^\s*\d+\s+\d+/u.test(line));
  if (countsIndex < 0) return { atomCount: 0, hasExplicitHydrogen: false, hasNonPlanar3dCoordinates: false };
  const atomCount = Number.parseInt(lines[countsIndex].trim().split(/\s+/u)[0], 10);
  if (!Number.isFinite(atomCount) || atomCount <= 0) return { atomCount: 0, hasExplicitHydrogen: false, hasNonPlanar3dCoordinates: false };
  const atomLines = lines.slice(countsIndex + 1, countsIndex + 1 + atomCount);
  let parsedAtoms = 0;
  let maxAbsZ = 0;
  let hasExplicitHydrogen = false;
  for (const line of atomLines) {
    const match = line.match(/^\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([A-Za-z][a-z]?|\*)\b/u);
    if (!match) continue;
    parsedAtoms += 1;
    maxAbsZ = Math.max(maxAbsZ, Math.abs(Number.parseFloat(match[3])));
    if (match[4].toUpperCase() === "H") hasExplicitHydrogen = true;
  }
  return {
    atomCount: parsedAtoms === atomCount ? atomCount : 0,
    hasExplicitHydrogen,
    hasNonPlanar3dCoordinates: parsedAtoms === atomCount && maxAbsZ >= 1e-4,
  };
}

function rawPdbLigandCode(inputText: string) {
  const firstLine = inputText.split(/\r?\n/u)[0]?.trim() ?? "";
  const match = firstLine.match(/^([A-Za-z0-9]{2,4})(?:\s|$)/u);
  return match ? match[1].toUpperCase() : null;
}

async function fetchBrowserDevCcdIdealSdf(ligandCode: string, ccdCacheRoot: string) {
  const cachePath = join(ccdCacheRoot, `${ligandCode}_ideal.sdf`);
  const cached = await readCachedBrowserDevCcdIdealSdf(cachePath);
  if (cached) return { text: cached, source: `ccd-cache:${ligandCode}` };
  try {
    const response = await fetch(`https://files.rcsb.org/ligands/download/${encodeURIComponent(ligandCode)}_ideal.sdf`);
    if (!response.ok) return null;
    const text = await response.text();
    if (!isValidSdfText(text)) return null;
    await mkdir(ccdCacheRoot, { recursive: true });
    await writeFile(cachePath, text, "utf8");
    return { text, source: `ccd:${ligandCode}` };
  } catch {
    return null;
  }
}

async function readCachedBrowserDevCcdIdealSdf(cachePath: string) {
  try {
    const text = await readFile(cachePath, "utf8");
    return isValidSdfText(text) ? text : null;
  } catch {
    return null;
  }
}

function isValidSdfText(text: string) {
  return text.includes("$$") && /M\s+END/u.test(text);
}

function browserDevCrestArgs(
  request: BrowserDevConformerRunRequest,
  inputPath: string,
  inputText: string,
  preparedInputText: string,
  preparedInputSource: string,
) {
  const method = typeof request.method === "string" ? request.method : "gfn2";
  const rawPdbLigandSelection = isRawPdbLigandSelection(inputText);
  const args = [inputPath];
  if (method === "gfnff") args.push("--gfnff");
  else if (method === "gfn1") args.push("--gfn1");
  else if (method === "gfn0") args.push("--gfn0");
  else args.push("--gfn2");
  if (method === "gfnff" && rawPdbLigandSelection) args.push("-nocbonds");
  const samplingMode = typeof request.samplingMode === "string" ? request.samplingMode : "auto";
  if (samplingMode === "quick") args.push("-quick");
  else if (samplingMode === "squick") args.push("-squick");
  else if (samplingMode === "mquick") args.push("-mquick");
  const solvent = typeof request.solvent === "string" ? request.solvent : "none";
  if (solvent && solvent !== "none") args.push("--gbsa", solvent);
  const charge = effectiveConformerCharge(request, preparedInputText, preparedInputSource);
  if (charge !== null && charge !== 0) args.push("--chrg", String(charge));
  const uhf = readOptionalInteger(request.uhf);
  if (uhf !== null && uhf > 0) args.push("--uhf", String(uhf));
  const threads = readOptionalInteger(request.threads);
  if (threads !== null && threads > 0) args.push("-T", String(Math.min(threads, 16)));
  const energyWindow = readOptionalNumber(request.energyWindowKcalMol);
  if (energyWindow !== null) args.push("--ewin", String(energyWindow));
  const rmsdThreshold = readOptionalNumber(request.rmsdThresholdAngstrom);
  if (rmsdThreshold !== null) args.push("--rthr", String(rmsdThreshold));
  return args;
}

function browserDevXtbPreoptArgs(
  request: BrowserDevConformerRunRequest,
  inputPath: string,
  preparedInputText: string,
  preparedInputSource: string,
) {
  const method = typeof request.method === "string" ? request.method : "gfn2";
  const args = [inputPath];
  if (method === "gfn1") args.push("--gfn", "1");
  else if (method === "gfn0") args.push("--gfn", "0");
  else args.push("--gfn", "2");
  args.push("--opt");
  const charge = effectiveConformerCharge(request, preparedInputText, preparedInputSource);
  if (charge !== null) args.push("--chrg", String(charge));
  const uhf = readOptionalInteger(request.uhf);
  if (uhf !== null && uhf > 0) args.push("--uhf", String(uhf));
  const threads = readOptionalInteger(request.threads);
  if (threads !== null && threads > 0) args.push("--parallel", String(Math.min(threads, 16)));
  return args;
}

async function browserDevXtbPreoptResultPath(workDir: string) {
  const entries = await readdir(workDir, { withFileTypes: true });
  const preferred = ["xtbopt.sdf", "xtbopt.xyz", "xtbopt.mol", "xtbopt.pdb"];
  for (const name of preferred) {
    const entry = entries.find((item) => item.isFile() && item.name === name);
    if (entry) return join(workDir, name);
  }
  const fallback = entries.find((entry) => entry.isFile() && /^xtbopt\./iu.test(entry.name));
  return fallback ? join(workDir, fallback.name) : null;
}

function effectiveConformerCharge(
  request: BrowserDevConformerRunRequest,
  preparedInputText: string,
  preparedInputSource: string,
) {
  const requestedCharge = readOptionalInteger(request.charge);
  const inferredCharge = inferSdfFormalCharge(preparedInputText);
  if ((preparedInputSource.startsWith("ccd") || preparedInputSource === "xtb:preopt") && inferredCharge !== null) return inferredCharge;
  return requestedCharge !== null && (requestedCharge !== 0 || inferredCharge === null)
    ? requestedCharge
    : inferredCharge;
}

function shouldRetryCrestWithXtbPreopt(
  request: BrowserDevConformerRunRequest,
  status: number,
  log: string,
) {
  if (request.method === "gfnff") return false;
  return shouldRetryCrestAfterInitialOptimizationFailure(status, log);
}

function shouldRetryCrestWithGfnff(
  request: BrowserDevConformerRunRequest,
  status: number,
  log: string,
) {
  if (request.method === "gfnff") return false;
  return shouldRetryCrestAfterInitialOptimizationFailure(status, log);
}

function shouldRetryCrestWithoutSolventAfterPreopt(
  request: BrowserDevConformerRunRequest,
  status: number,
  log: string,
) {
  const solvent = typeof request.solvent === "string" ? request.solvent : "none";
  return status !== 0 &&
    status !== 124 &&
    status !== 130 &&
    solvent !== "none" &&
    /Initial geometry optimization failed/iu.test(log);
}

function shouldRetryCrestAfterInitialOptimizationFailure(
  status: number,
  log: string,
) {
  if (status === 0 || status === 124 || status === 130) return false;
  return /Initial geometry optimization failed/iu.test(log);
}

function inferSdfFormalCharge(inputText: string) {
  const chargeLinePattern = /^M\s+CHG\s+\d+\s+(.+)$/gmu;
  let charge = 0;
  let foundChargeLine = false;
  for (const match of inputText.matchAll(chargeLinePattern)) {
    foundChargeLine = true;
    const values = match[1].trim().split(/\s+/u);
    for (let index = 1; index < values.length; index += 2) {
      const atomCharge = Number.parseInt(values[index], 10);
      if (Number.isFinite(atomCharge)) charge += atomCharge;
    }
  }
  if (foundChargeLine) return charge;
  const propertyMatch = inputText.match(/^>\s*<(?:formal_?charge|charge)>\s*\r?\n\s*([+-]?\d+)\s*$/imu);
  if (!propertyMatch) return null;
  const propertyCharge = Number.parseInt(propertyMatch[1], 10);
  return Number.isFinite(propertyCharge) ? propertyCharge : null;
}

function isRawPdbLigandSelection(inputText: string) {
  return /\bPDB ligand selection\b/u.test(inputText);
}

function browserDevPrismArgs(request: BrowserDevConformerRunRequest, inputPath: string) {
  const args: string[] = [];
  if (request.prismEnergySort !== false) args.push("-e");
  args.push(inputPath);
  return args;
}

async function collectBrowserDevConformerArtifacts(workDir: string) {
  const entries = await readdir(workDir, { withFileTypes: true });
  const artifacts = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === CONFORMER_RUN_METADATA_FILE) continue;
    const path = join(workDir, entry.name);
    const info = await stat(path);
    artifacts.push({
      title: entry.name,
      path,
      extension: fileExtension(entry.name),
      byteCount: info.size,
      kind: browserDevConformerArtifactKind(entry.name),
      validEnsemble: await validBrowserDevConformerArtifact(entry.name, path, info.size),
    });
  }
  return artifacts.sort((left, right) => left.title.localeCompare(right.title));
}

async function validBrowserDevConformerArtifact(name: string, path: string, byteCount: number) {
  if (byteCount <= 0 || name.startsWith(".")) return false;
  const lower = name.toLowerCase();
  if (!isBrowserDevConformerResultArtifact(lower)) return false;
  if (!["xyz", "sdf", "sd", "mol"].includes(fileExtension(lower))) return false;
  if (lower.endsWith(".xyz")) return validXyzEnsembleText(await readFile(path, "utf8"));
  if (lower.endsWith(".sdf") || lower.endsWith(".sd")) return validSdfEnsembleText(await readFile(path, "utf8"));
  return byteCount > 20;
}

function isBrowserDevConformerResultArtifact(lowerName: string) {
  return lowerName === "crest_best.xyz" ||
    lowerName === "crest_conformers.xyz" ||
    lowerName === "crest_conformers.sdf" ||
    lowerName === "crest_ensemble.xyz" ||
    lowerName === "crest_rotamers.xyz" ||
    lowerName === "xtbopt.sdf" ||
    lowerName === "xtbopt.xyz" ||
    lowerName === "xtbopt.mol" ||
    lowerName === "xtbtopo.sdf" ||
    lowerName === "input_pruned.xyz" ||
    lowerName === "input_pruned.sdf";
}

function validXyzEnsembleText(text: string) {
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length;) {
    const atomCount = Number.parseInt(lines[index]?.trim() ?? "", 10);
    if (!Number.isFinite(atomCount) || atomCount <= 0) return false;
    const end = index + atomCount + 2;
    if (end > lines.length) return false;
    const atoms = lines.slice(index + 2, end).filter((line) => line.trim()).length;
    if (atoms !== atomCount) return false;
    return true;
  }
  return false;
}

function validSdfEnsembleText(text: string) {
  return text.split(/\$\$\$\$/u).some((record) => /\bV2000\b|\bV3000\b/u.test(record) && record.trim().length > 80);
}

function browserDevConformerArtifactKind(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes("report")) return "report";
  if (lower.endsWith(".log") || lower.endsWith(".out")) return "log";
  if (lower === "coord" || lower === "crest_input_copy.xyz" || lower.startsWith("input.") || lower.startsWith("prepared_")) return "artifact";
  if (lower.endsWith(".json")) return "summary";
  if (lower.endsWith(".xyz") || lower.endsWith(".sdf") || lower.endsWith(".sd") || lower.endsWith(".mol")) return "ensemble";
  return "artifact";
}

function primaryBrowserDevConformerOpenPath(operation: "crest-generate" | "prism-prune", artifacts: Awaited<ReturnType<typeof collectBrowserDevConformerArtifacts>>, ok: boolean) {
  if (!ok) return null;
  const preferred = operation === "crest-generate"
    ? ["crest_conformers.xyz", "crest_conformers.sdf", "crest_ensemble.xyz", "crest_best.xyz", "crest_rotamers.xyz", "xtbopt.sdf", "xtbopt.xyz", "xtbopt.mol", "xtbtopo.sdf"]
    : ["input_pruned.xyz", "input_pruned.sdf"];
  const isValid = (artifact: (typeof artifacts)[number] | undefined) => artifact?.validEnsemble === true;
  return preferred.map((name) => artifacts.find((artifact) => artifact.title === name && isValid(artifact))?.path).find(Boolean)
    ?? preferred.map((prefix) => artifacts.find((artifact) => artifact.title.startsWith(prefix) && isValid(artifact))?.path).find(Boolean)
    ?? null;
}

function browserDevConformerRecoverySummary(operation: "crest-generate" | "prism-prune", primaryOpenPath: string, status: number) {
  const name = fileTitle(primaryOpenPath).toLowerCase();
  if (operation === "crest-generate" && (name === "xtbopt" || name === "xtbtopo")) {
    return "CREST failed during initial optimization, but xTB produced an optimized fallback structure; review it before using it as an ensemble.";
  }
  return `${operation === "crest-generate" ? "CREST" : "PRISM"} produced an ensemble but exited with code ${status}; review the report before using it.`;
}

function browserDevConformerErrorSummary(
  operation: "crest-generate" | "prism-prune",
  status: number,
  log: string,
  preparationSource: string,
  inputText: string,
) {
  if (status === 0) return null;
  if (status === 124) return `${operation === "crest-generate" ? "CREST" : "PRISM"} timed out before producing an ensemble. Increase the timeout or use a faster preset.`;
  if (/Initial geometry optimization failed/iu.test(log)) {
    if (operation !== "crest-generate") return "Initial geometry optimization failed.";
    if (preparationSource !== "input") return "Initial geometry optimization failed after ligand preparation. Check charge, protonation, or the prepared ligand template.";
    return isRawPdbLigandSelection(inputText)
      ? "Initial geometry optimization failed. Raw PDB ligands need preparation: add hydrogens, set charge/protonation, or use a prepared SDF."
      : "Initial geometry optimization failed. Check input geometry, charge, protonation, or use a prepared SDF.";
  }
  const lines = log.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (/\b(error|failed|failure)\b/iu.test(lines[index])) return lines[index];
  }
  return `${operation === "crest-generate" ? "CREST" : "PRISM"} exited with code ${status}.`;
}

async function writeBrowserDevConformerReport(path: string, result: Awaited<ReturnType<typeof runBrowserDevConformerJob>>, log: string) {
  const lines = [
    "# Conformer Job Report",
    "",
    `- Operation: ${result.operation}`,
    `- Input: ${result.inputPath}`,
    `- Work dir: ${result.workDir}`,
    `- Exit code: ${result.exitCode}`,
    `- Error summary: ${result.errorSummary ?? "None"}`,
    `- Preparation: ${result.preparation.source}`,
    `- Prepared input: ${result.preparation.path}`,
    `- Elapsed: ${(result.elapsedMs / 1000).toFixed(1)} s`,
    `- Command: ${result.command.map((part) => part.includes(" ") ? JSON.stringify(part) : part).join(" ")}`,
    `- Recovery: ${result.recovery ?? "None"}`,
    `- Primary output: ${result.primaryOpenPath ?? "None"}`,
    "",
    "## Artifacts",
    "",
    ...result.artifacts.map((artifact) => `- ${artifact.title} (${artifact.kind}, ${artifact.byteCount} B): ${artifact.path}`),
    "",
    "## Log excerpt",
    "",
    "```text",
    log.slice(-8000),
    "```",
    "",
  ];
  await writeFile(path, `${lines.join("\n")}\n`, "utf8");
}
