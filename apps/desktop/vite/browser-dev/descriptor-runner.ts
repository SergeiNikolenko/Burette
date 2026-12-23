import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { fileExtension, TEXT_FILE_READ_LIMIT } from "./file-helpers";
import { resolveExecutable } from "./job-processes";

const BROWSER_DEV_DESCRIPTOR_RUNTIME_DIR = process.env.BURETTE_DESCRIPTOR_RUNTIME_DIR
  ? resolve(process.env.BURETTE_DESCRIPTOR_RUNTIME_DIR)
  : join(homedir(), "Library", "Application Support", "Burette", "descriptor-python");
const DESCRIPTOR_INPUT_LIMIT_BYTES = 2 * 1024 * 1024;
const DESCRIPTOR_GRID_BATCH_SIZE = 16;
const DESCRIPTOR_STATUS_TIMEOUT_MS = 10_000;
const DESCRIPTOR_RUN_TIMEOUT_MS = 30_000;
const DESCRIPTOR_GRID_BATCH_TIMEOUT_MS = 300_000;
const DESCRIPTOR_INSTALL_TIMEOUT_MS = 600_000;
const DESCRIPTOR_INSTALL_SIZE_HINT = "~500 MB";

export type BrowserDevDescriptorCellValue = {
  id: string;
  label: string;
  value?: unknown;
  missingKind?: string | null;
  errorText?: string | null;
};

type BrowserDevGridRecord = {
  index: number;
  name: string;
  smiles?: string;
  molblock?: string;
};

export type BrowserDevGridDescriptorResultRow = {
  index: number;
  rowId: number;
  descriptors: Record<string, BrowserDevDescriptorCellValue>;
};

export type BrowserDevGridDescriptorRunSummary = {
  totalRows: number;
  calculatedRows: number;
  failedRows: number;
  descriptorIdCount: number;
  descriptorIds: string[];
};

export type BrowserDevGridDescriptorJobStatus = {
  documentId: string;
  status: "idle" | "running" | "completed" | "cancelled" | "failed";
  running: boolean;
  totalRows: number;
  processedRows: number;
  calculatedRows: number;
  failedRows: number;
  message: string;
  startedAtMs: number;
  finishedAtMs?: number | null;
  summary?: BrowserDevGridDescriptorRunSummary | null;
  rows?: BrowserDevGridDescriptorResultRow[];
};

export const browserDevDescriptorJobs = new Map<string, BrowserDevGridDescriptorJobStatus>();

const BROWSER_DEV_DESCRIPTOR_RUNNER = `
import io
import json
import math
import sys
import traceback


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), file=sys.__stdout__, flush=True)


def import_engine():
    try:
        from rdkit import Chem
        import rdkit
        import mordred
        from mordred import Calculator, descriptors
        return {
            "ok": True,
            "Chem": Chem,
            "rdkit_version": getattr(rdkit, "__version__", None),
            "mordred_version": getattr(mordred, "__version__", None),
            "Calculator": Calculator,
            "descriptors": descriptors,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def molecule_from_payload(Chem, payload):
    fmt = (payload.get("format") or "").lower()
    text = payload.get("text") or ""
    if fmt in ("molfile", "mol"):
        return Chem.MolFromMolBlock(text, sanitize=True, removeHs=False), None
    if fmt in ("sdf", "sd"):
        supplier = Chem.ForwardSDMolSupplier(io.BytesIO(text.encode("utf-8")), sanitize=True, removeHs=False)
        for mol in supplier:
            if mol is not None:
                return mol, None
        return None, "SDF did not contain a readable molecule"
    if fmt in ("smiles", "smi"):
        first = text.strip().splitlines()[0].strip() if text.strip() else ""
        smiles = first.split()[0] if first else ""
        return Chem.MolFromSmiles(smiles), None
    return None, f"Unsupported descriptor payload format: {fmt or 'unknown'}"


PREFERRED_LABELS = {
    "MW": "Molecular weight",
    "AMW": "Average molecular weight",
    "nAtom": "Atoms",
    "nHeavyAtom": "Heavy atoms",
    "nHetero": "Hetero atoms",
    "nBonds": "Bonds",
    "nBondsO": "Order-sensitive bonds",
    "nBondsS": "Single bonds",
    "nRot": "Rotatable bonds",
    "nRing": "Rings",
    "nAromAtom": "Aromatic atoms",
    "nAromBond": "Aromatic bonds",
    "TopoPSA": "Topological polar surface area",
    "SLogP": "SLogP",
}


def normalize_value(value):
    module = type(value).__module__
    if module.startswith("mordred.error"):
        return {"value": None, "missingKind": type(value).__name__, "errorText": str(value)}
    if value is None:
        return {"value": None, "missingKind": "missing", "errorText": None}
    if isinstance(value, bool):
        return {"value": value, "missingKind": None, "errorText": None}
    if isinstance(value, int):
        return {"value": value, "missingKind": None, "errorText": None}
    if isinstance(value, float):
        if math.isfinite(value):
            return {"value": value, "missingKind": None, "errorText": None}
        return {"value": None, "missingKind": "nonFinite", "errorText": str(value)}
    try:
        numeric = float(value)
        if math.isfinite(numeric):
            return {"value": numeric, "missingKind": None, "errorText": None}
    except Exception:
        pass
    return {"value": str(value), "missingKind": None, "errorText": None}


def descriptor_values(calc, mol):
    result = calc(mol).asdict()
    values = []
    for descriptor in calc.descriptors:
        key = str(descriptor)
        if key not in result:
            continue
        normalized = normalize_value(result[key])
        values.append({
            "id": key,
            "label": PREFERRED_LABELS.get(key, key),
            "value": normalized["value"],
            "missingKind": normalized["missingKind"],
            "errorText": normalized["errorText"],
        })
    return values


def calculate_payload(payload, engine, calc):
    mol, error = molecule_from_payload(engine["Chem"], payload)
    if mol is None:
        return {"ok": False, "error": error or "Descriptor payload did not produce a molecule"}
    return {
        "ok": True,
        "descriptorSet": payload.get("descriptorSet") or "all-2d",
        "molecule": {"atomCount": int(mol.GetNumAtoms()), "bondCount": int(mol.GetNumBonds())},
        "engine": {"mordredVersion": engine["mordred_version"], "rdkitVersion": engine["rdkit_version"]},
        "values": descriptor_values(calc, mol),
    }


def calculate(payload, engine):
    calc = engine["Calculator"](engine["descriptors"], ignore_3D=True)
    emit(calculate_payload(payload, engine, calc))


def calculate_grid_batch(payload, engine):
    calc = engine["Calculator"](engine["descriptors"], ignore_3D=True)
    results = []
    for row in payload.get("rows") or []:
        row_payload = {
            "format": row.get("format"),
            "text": row.get("text"),
            "label": row.get("sourceLabel"),
            "descriptorSet": payload.get("descriptorSet") or "all-2d",
        }
        result = calculate_payload(row_payload, engine, calc)
        result["rowId"] = row.get("rowId")
        result["index"] = row.get("index")
        results.append(result)
    emit({"ok": True, "descriptorSet": payload.get("descriptorSet") or "all-2d", "rows": results})


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    engine = import_engine()
    if payload.get("mode") == "status":
        if not engine["ok"]:
            emit({"ok": False, "error": engine["error"]})
            return
        emit({"ok": True, "mordredVersion": engine["mordred_version"], "rdkitVersion": engine["rdkit_version"]})
        return
    if not engine["ok"]:
        emit({"ok": False, "error": engine["error"]})
        return
    if payload.get("mode") == "gridBatch":
        calculate_grid_batch(payload, engine)
        return
    calculate(payload, engine)


try:
    main()
except Exception as exc:
    emit({"ok": False, "error": str(exc), "traceback": traceback.format_exc(limit=8)})
`;

function browserDevDescriptorInstallHint() {
  return resolveExecutable("uv")
    ? "The runtime installs through uv into Application Support/Burette/descriptor-python."
    : "Managed installation requires the uv package manager. Install uv (https://docs.astral.sh/uv) or set BURETTE_DESCRIPTOR_PYTHON to a Python interpreter with RDKit and mordredcommunity.";
}

export function browserDevDescriptorPythonCandidates() {
  const candidates = [
    process.env.BURETTE_DESCRIPTOR_PYTHON || "",
    join(BROWSER_DEV_DESCRIPTOR_RUNTIME_DIR, "bin", "python3"),
    join(homedir(), ".local", "share", "burette", "descriptor-python", "bin", "python3"),
    resolveExecutable("python3") || "",
    resolveExecutable("python") || "",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ].filter(Boolean);
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = resolve(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return existsSync(candidate);
  });
}

// Only the status probe knows which candidate actually has RDKit.
async function browserDevDescriptorPython() {
  const status = await browserDevDescriptorStatus();
  return status.available ? status.pythonPath : null;
}

const browserDevDescriptorInstallState: {
  installPhase: "idle" | "installing" | "completed" | "failed" | "cancelled";
  installLine: string | null;
  installError: string | null;
} = { installPhase: "idle", installLine: null, installError: null };
let browserDevDescriptorInstallChild: ReturnType<typeof spawn> | null = null;
let browserDevDescriptorInstallCancelled = false;

export async function browserDevDescriptorStatus(timeoutMs = DESCRIPTOR_STATUS_TIMEOUT_MS) {
  const installerAvailable = Boolean(resolveExecutable("uv"));
  const install = { ...browserDevDescriptorInstallState };
  for (const pythonPath of browserDevDescriptorPythonCandidates()) {
    try {
      const output = await runBrowserDevDescriptorRunner(pythonPath, { mode: "status" }, timeoutMs);
      const payload = parseBrowserDevDescriptorRunnerOutput(output);
      if (payload.ok === true) {
        return {
          available: true,
          pythonPath,
          mordredVersion: typeof payload.mordredVersion === "string" ? payload.mordredVersion : null,
          rdkitVersion: typeof payload.rdkitVersion === "string" ? payload.rdkitVersion : null,
          message: "Descriptor runtime is available",
          installHint: browserDevDescriptorInstallHint(),
          installerAvailable,
          installSizeHint: DESCRIPTOR_INSTALL_SIZE_HINT,
          ...install,
        };
      }
    } catch (_) {
    }
  }
  return {
    available: false,
    pythonPath: browserDevDescriptorPythonCandidates()[0] ?? null,
    mordredVersion: null,
    rdkitVersion: null,
    message: "Descriptor runtime could not import RDKit or Mordred",
    installHint: browserDevDescriptorInstallHint(),
    installerAvailable,
    installSizeHint: DESCRIPTOR_INSTALL_SIZE_HINT,
    ...install,
  };
}

export async function installBrowserDevDescriptorRuntime() {
  if (browserDevDescriptorInstallState.installPhase === "installing") return { ok: true };
  browserDevDescriptorInstallState.installPhase = "installing";
  browserDevDescriptorInstallState.installLine = "Preparing the descriptor runtime installation…";
  browserDevDescriptorInstallState.installError = null;
  browserDevDescriptorInstallCancelled = false;
  void runBrowserDevDescriptorInstall()
    .then(() => {
      browserDevDescriptorInstallState.installPhase = "completed";
      browserDevDescriptorInstallState.installLine = "Descriptor runtime installed.";
      browserDevDescriptorInstallState.installError = null;
    })
    .catch((error: unknown) => {
      browserDevDescriptorInstallState.installPhase = browserDevDescriptorInstallCancelled ? "cancelled" : "failed";
      browserDevDescriptorInstallState.installLine = null;
      browserDevDescriptorInstallState.installError = error instanceof Error ? error.message : String(error);
    })
    .finally(() => {
      browserDevDescriptorInstallChild = null;
    });
  return { ok: true };
}

async function runBrowserDevDescriptorInstall() {
  const uv = resolveExecutable("uv");
  if (!uv) {
    throw new Error("uv is required to install the browser-dev descriptor runtime.");
  }
  await mkdir(BROWSER_DEV_DESCRIPTOR_RUNTIME_DIR, { recursive: true });
  browserDevDescriptorInstallState.installLine = "Creating the Python environment…";
  await runBrowserDevDescriptorInstallStep(uv, ["venv", BROWSER_DEV_DESCRIPTOR_RUNTIME_DIR]);
  throwIfBrowserDevDescriptorInstallCancelled();
  const pythonPath = join(BROWSER_DEV_DESCRIPTOR_RUNTIME_DIR, "bin", "python3");
  browserDevDescriptorInstallState.installLine = "Downloading RDKit and mordredcommunity…";
  await runBrowserDevDescriptorInstallStep(uv, ["pip", "install", "--python", pythonPath, "rdkit", "mordredcommunity"]);
  throwIfBrowserDevDescriptorInstallCancelled();
  browserDevDescriptorInstallState.installLine = "Validating the installed runtime…";
  const payload = parseBrowserDevDescriptorRunnerOutput(
    await runBrowserDevDescriptorRunner(pythonPath, { mode: "status" }, DESCRIPTOR_INSTALL_TIMEOUT_MS),
  );
  if (payload.ok !== true) throw new Error(browserDevDescriptorInstallHint());
}

function throwIfBrowserDevDescriptorInstallCancelled() {
  if (browserDevDescriptorInstallCancelled) {
    throw new Error("The descriptor runtime installation was cancelled.");
  }
}

function runBrowserDevDescriptorInstallStep(uv: string, args: string[]) {
  return new Promise<void>((resolveStep, rejectStep) => {
    const child = spawn(uv, args, { stdio: ["ignore", "pipe", "pipe"] });
    browserDevDescriptorInstallChild = child;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-4096);
    });
    const timeout = setTimeout(() => {
      child.kill();
      rejectStep(new Error(`uv ${args[0]} timed out.`));
    }, DESCRIPTOR_INSTALL_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timeout);
      rejectStep(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolveStep();
      else rejectStep(new Error(`uv ${args[0]} failed with code ${code}: ${stderr.trim()}`));
    });
  });
}

export async function cancelBrowserDevDescriptorInstall() {
  if (browserDevDescriptorInstallState.installPhase !== "installing") return { ok: true };
  browserDevDescriptorInstallCancelled = true;
  browserDevDescriptorInstallChild?.kill();
  return { ok: true };
}

const browserDevDescriptorJobControllers = new Map<string, AbortController>();

export function cancelBrowserDevGridDescriptors(documentId: string): BrowserDevGridDescriptorJobStatus {
  const controller = browserDevDescriptorJobControllers.get(documentId);
  if (controller) {
    browserDevDescriptorJobControllers.delete(documentId);
    controller.abort();
  }
  const previous = browserDevDescriptorJobs.get(documentId);
  const cancelled: BrowserDevGridDescriptorJobStatus = {
    ...(previous ?? {
      documentId,
      totalRows: 0,
      processedRows: 0,
      calculatedRows: 0,
      failedRows: 0,
      startedAtMs: Date.now(),
      summary: null,
      rows: [],
    }),
    documentId,
    status: "cancelled",
    running: false,
    message: "Descriptor calculation cancelled.",
    finishedAtMs: Date.now(),
  };
  browserDevDescriptorJobs.set(documentId, cancelled);
  return cancelled;
}

function runBrowserDevDescriptorRunner(pythonPath: string, payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new Error("Descriptor calculation cancelled."));
      return;
    }
    const child = spawn(pythonPath, ["-c", BROWSER_DEV_DESCRIPTOR_RUNNER], { stdio: ["pipe", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let aborted = false;
    let forceKillTimeout: ReturnType<typeof setTimeout> | null = null;
    const terminate = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      if (!forceKillTimeout) {
        forceKillTimeout = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }, 1_000);
        forceKillTimeout.unref();
      }
    };
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => {
      terminate();
      signal?.removeEventListener("abort", onAbort);
      rejectPromise(new Error("Descriptor calculation timed out."));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timeout);
      if (forceKillTimeout) clearTimeout(forceKillTimeout);
      signal?.removeEventListener("abort", onAbort);
    };
    child.stdout.on("data", (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on("error", (error) => {
      cleanup();
      rejectPromise(error);
    });
    child.on("close", (code, signalName) => {
      cleanup();
      if (aborted) {
        rejectPromise(new Error("Descriptor calculation cancelled."));
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (code === 0 && stdout) {
        resolvePromise(stdout);
        return;
      }
      rejectPromise(new Error(stderr || `Descriptor runner exited with ${signalName || code}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

function parseBrowserDevDescriptorRunnerOutput(output: string) {
  const lastLine = output.trim().split(/\r?\n/u).filter(Boolean).at(-1) || "{}";
  const payload = JSON.parse(lastLine) as Record<string, unknown>;
  if (payload.ok === false) {
    throw new Error(typeof payload.error === "string" ? payload.error : "Descriptor calculation failed.");
  }
  return payload;
}

export async function calculateBrowserDevDescriptors(body: Record<string, unknown>) {
  const source = body.source && typeof body.source === "object" ? body.source as Record<string, unknown> : body;
  const format = typeof source.format === "string" ? source.format : "";
  const text = typeof source.text === "string" ? source.text : "";
  if (![
    "molfile",
    "mol",
    "sdf",
    "sd",
    "smiles",
    "smi",
  ].includes(format.toLowerCase())) {
    throw new Error("Descriptors support MOL, SDF, and SMILES input.");
  }
  if (!text.trim()) throw new Error("Descriptor input is empty.");
  if (Buffer.byteLength(text, "utf8") > DESCRIPTOR_INPUT_LIMIT_BYTES) {
    throw new Error("Descriptor input is too large for browser-dev calculation.");
  }
  const pythonPath = await browserDevDescriptorPython();
  if (!pythonPath) throw new Error(browserDevDescriptorInstallHint());
  return parseBrowserDevDescriptorRunnerOutput(await runBrowserDevDescriptorRunner(pythonPath, {
    format,
    text,
    label: typeof source.label === "string" ? source.label : null,
    descriptorSet: typeof body.descriptorSet === "string" ? body.descriptorSet : "all-2d",
  }, DESCRIPTOR_RUN_TIMEOUT_MS));
}

export async function calculateBrowserDevGridDescriptors(
  body: Record<string, unknown>,
  isDevFileReadAllowed?: (path: string) => boolean,
) {
  const documentId = typeof body.documentId === "string" && body.documentId ? body.documentId : "browser-dev-grid";
  const existing = browserDevDescriptorJobs.get(documentId);
  if (existing?.running) return existing;
  const sourcePath = typeof body.sourcePath === "string" ? body.sourcePath : typeof body.path === "string" ? body.path : "";
  const rowIndexes = new Set(normalizeBrowserDevDescriptorRowIndexes(body.rowIndexes));
  const startedAtMs = Date.now();
  const rows: BrowserDevGridDescriptorResultRow[] = [];
  let job = browserDevDescriptorJobStatus(documentId, "running", 0, rows, startedAtMs, "Preparing descriptors...");
  browserDevDescriptorJobs.set(documentId, job);
  const controller = new AbortController();
  browserDevDescriptorJobControllers.set(documentId, controller);
  // Cancellation replaces the stored snapshot; check ownership after every await.
  const isCurrent = () => browserDevDescriptorJobs.get(documentId) === job;
  const cancelled = () => browserDevDescriptorJobStatus(documentId, "cancelled", job.totalRows, rows, startedAtMs, "Descriptor calculation cancelled.");
  try {
    const allRecords = await browserDevDescriptorGridRecords(sourcePath, isDevFileReadAllowed);
    if (!isCurrent()) return cancelled();
    job.totalRows = allRecords.length;
    const selectedRecords = rowIndexes.size > 0
      ? allRecords.filter((record) => rowIndexes.has(record.index))
      : allRecords;
    const pythonPath = await browserDevDescriptorPython();
    if (!isCurrent()) return cancelled();
    if (!pythonPath) throw new Error(browserDevDescriptorInstallHint());
    let processedRows = 0;
    for (const chunk of chunkArray(selectedRecords, DESCRIPTOR_GRID_BATCH_SIZE)) {
      const result = parseBrowserDevDescriptorRunnerOutput(await runBrowserDevDescriptorRunner(pythonPath, {
        mode: "gridBatch",
        descriptorSet: "all-2d",
        rows: chunk.map((record) => ({
          rowId: record.index,
          index: record.index,
          format: record.molblock ? "sdf" : "smiles",
          text: record.molblock || record.smiles || "",
          sourceLabel: record.name,
        })),
      }, DESCRIPTOR_GRID_BATCH_TIMEOUT_MS, controller.signal));
      if (!isCurrent()) return cancelled();
      const resultRows = Array.isArray(result.rows) ? result.rows as Array<Record<string, unknown>> : [];
      for (const resultRow of resultRows) {
        const index = Number(resultRow.index);
        const descriptorValues = browserDevDescriptorValuesFromResult(resultRow);
        rows.push({
          index,
          rowId: Number.isFinite(Number(resultRow.rowId)) ? Number(resultRow.rowId) : index,
          descriptors: descriptorValues,
        });
      }
      processedRows += chunk.length;
      job = browserDevDescriptorJobStatus(documentId, "running", allRecords.length, rows, startedAtMs, `Calculated ${processedRows} of ${selectedRecords.length} selected rows.`);
      job.processedRows = processedRows;
      browserDevDescriptorJobs.set(documentId, job);
    }
    job = browserDevDescriptorJobStatus(documentId, "completed", allRecords.length, rows, startedAtMs, `Calculated descriptors for ${rows.length} rows.`);
  } catch (error) {
    if (!isCurrent()) return cancelled();
    job = browserDevDescriptorJobStatus(documentId, "failed", job.totalRows, rows, startedAtMs, error instanceof Error ? error.message : String(error));
  } finally {
    if (browserDevDescriptorJobControllers.get(documentId) === controller) {
      browserDevDescriptorJobControllers.delete(documentId);
    }
  }
  browserDevDescriptorJobs.set(documentId, job);
  return job;
}

function browserDevDescriptorJobStatus(
  documentId: string,
  status: BrowserDevGridDescriptorJobStatus["status"],
  totalRows: number,
  rows: BrowserDevGridDescriptorResultRow[],
  startedAtMs: number,
  message: string,
): BrowserDevGridDescriptorJobStatus {
  const descriptorIds = Array.from(new Set(rows.flatMap((row) => Object.keys(row.descriptors))));
  const failedRows = rows.filter((row) => Boolean(row.descriptors.error?.errorText)).length;
  return {
    documentId,
    status,
    running: status === "running",
    totalRows,
    processedRows: rows.length,
    calculatedRows: rows.length - failedRows,
    failedRows,
    message,
    startedAtMs,
    finishedAtMs: status === "running" ? null : Date.now(),
    summary: {
      totalRows,
      calculatedRows: rows.length - failedRows,
      failedRows,
      descriptorIdCount: descriptorIds.length,
      descriptorIds,
    },
    rows,
  };
}

function browserDevDescriptorValuesFromResult(resultRow: Record<string, unknown>) {
  if (resultRow.ok !== true || !Array.isArray(resultRow.values)) {
    return {
      error: {
        id: "error",
        label: "Error",
        value: null,
        missingKind: "error",
        errorText: typeof resultRow.error === "string" ? resultRow.error : "Descriptor calculation failed.",
      },
    };
  }
  const values: Record<string, BrowserDevDescriptorCellValue> = {};
  for (const value of resultRow.values as Array<Record<string, unknown>>) {
    const id = typeof value.id === "string" ? value.id : "";
    if (!id) continue;
    values[id] = {
      id,
      label: typeof value.label === "string" ? value.label : id,
      value: value.value,
      missingKind: typeof value.missingKind === "string" ? value.missingKind : null,
      errorText: typeof value.errorText === "string" ? value.errorText : null,
    };
  }
  return values;
}

function normalizeBrowserDevDescriptorRowIndexes(value: unknown) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value
    .map((item) => Math.trunc(Number(item)))
    .filter((item) => Number.isFinite(item) && item >= 0)))
    .sort((left, right) => left - right);
}

export async function browserDevDescriptorGridSummary(
  documentId: string,
  path: string,
  isDevFileReadAllowed: (path: string) => boolean,
) {
  const rows = path ? await browserDevDescriptorGridRecords(path, isDevFileReadAllowed) : [];
  const existing = browserDevDescriptorJobs.get(documentId);
  const descriptorIds = existing?.summary?.descriptorIds ?? [];
  return {
    totalRows: rows.length,
    calculatedRows: existing?.summary?.calculatedRows ?? 0,
    failedRows: existing?.summary?.failedRows ?? 0,
    descriptorIdCount: descriptorIds.length,
    descriptorIds,
  };
}

async function browserDevDescriptorGridRecords(path: string, isDevFileReadAllowed?: (path: string) => boolean) {
  const filePath = resolve(path);
  if (!filePath || !isDevFileReadAllowed?.(filePath)) throw new Error("Forbidden descriptor source path.");
  const info = await stat(filePath);
  if (!info.isFile() || info.size > TEXT_FILE_READ_LIMIT) throw new Error("Descriptor source file is too large.");
  const text = await readFile(filePath, "utf8");
  const extension = fileExtension(filePath);
  if (extension === "smi" || extension === "smiles") return parseBrowserDevDescriptorSmiles(text);
  if (extension === "sdf" || extension === "sd") return parseBrowserDevDescriptorSdf(text);
  if (extension === "tsv") return parseBrowserDevDescriptorDelimited(text, "\t");
  if (extension === "csv") return parseBrowserDevDescriptorDelimited(text, ",");
  throw new Error("Descriptor grid supports CSV, TSV, SMILES, and SDF files.");
}

function parseBrowserDevDescriptorSmiles(text: string) {
  const records: BrowserDevGridRecord[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [smiles, ...labelParts] = trimmed.split(/\s+/u);
    if (!descriptorLooksLikeSmiles(smiles)) continue;
    const index = records.length;
    records.push({ index, name: labelParts.join(" ") || `Molecule ${index + 1}`, smiles });
  }
  return records;
}

function parseBrowserDevDescriptorSdf(text: string) {
  return text.split(/\n\$\$\$\$\s*(?:\r?\n|$)/u)
    .map((record, index): BrowserDevGridRecord | null => {
      const molblock = record.trim();
      if (!molblock) return null;
      const name = molblock.split(/\r?\n/u)[0]?.trim() || `Molecule ${index + 1}`;
      return { index, name, molblock: `${molblock}\n$$$$\n` };
    })
    .filter((record): record is BrowserDevGridRecord => Boolean(record));
}

function parseBrowserDevDescriptorDelimited(text: string, separator: "," | "\t") {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim());
  if (lines.length === 0) return [];
  const header = parseBrowserDevDescriptorDelimitedLine(lines[0], separator).map((cell) => cell.trim().toLowerCase());
  const smilesColumn = header.findIndex((cell) => ["smiles", "smile", "canonical_smiles", "canonical smiles"].includes(cell));
  const nameColumn = header.findIndex((cell) => ["name", "id", "title", "molecule", "compound"].includes(cell));
  const dataStart = smilesColumn >= 0 ? 1 : 0;
  return lines.slice(dataStart)
    .map((line, offset): BrowserDevGridRecord | null => {
      const cells = parseBrowserDevDescriptorDelimitedLine(line, separator);
      const rowIndex = offset;
      const smiles = (smilesColumn >= 0 ? cells[smilesColumn] : cells.find(descriptorLooksLikeSmiles) || "").trim();
      if (!descriptorLooksLikeSmiles(smiles)) return null;
      const name = (nameColumn >= 0 ? cells[nameColumn] : "").trim() || `Molecule ${offset + 1}`;
      return { index: rowIndex, name, smiles };
    })
    .filter((record): record is BrowserDevGridRecord => Boolean(record));
}

function parseBrowserDevDescriptorDelimitedLine(line: string, separator: "," | "\t") {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\"") {
      if (quoted && line[index + 1] === "\"") {
        current += "\"";
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && character === separator) {
      cells.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  cells.push(current);
  return cells;
}

function descriptorLooksLikeSmiles(value: string | undefined) {
  const text = (value || "").trim();
  if (!text || /\s/u.test(text)) return false;
  return /[A-Za-z0-9@+\-[\]()=#\\/.%]/u.test(text) && !/^https?:/iu.test(text);
}

function chunkArray<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
