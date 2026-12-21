import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { TEXT_FILE_READ_LIMIT } from "./file-helpers";
import { execFileAsync, resolveExecutable } from "./job-processes";

export const CONFORMER_PYTHON_STATUS_TIMEOUT_MS = 10_000;

export type PythonCommand = {
  label: string;
  command: string;
  args: string[];
};

export function conformerPythonCandidates() {
  const candidates: PythonCommand[] = [];
  const configuredPython = String(process.env.BURETTE_RDKIT_PYTHON || "").trim();
  if (configuredPython) candidates.push({ label: configuredPython, command: configuredPython, args: [] });
  const packageName = "rdkit";
  const uvx = resolveExecutable("uvx", [
    process.env.HOME ? join(process.env.HOME, ".local/bin/uvx") : "",
    "/opt/homebrew/bin/uvx",
    "/usr/local/bin/uvx",
  ]);
  if (uvx) candidates.push({ label: `${uvx} --from ${packageName} python`, command: uvx, args: ["--from", packageName, "python"] });
  candidates.push(
    { label: "python3", command: "python3", args: [] },
    { label: "python", command: "python", args: [] },
  );
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = [candidate.command, ...candidate.args].join("\0");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function conformerPythonStatusCandidates() {
  return conformerPythonCandidates().filter((candidate) => !isUvxFromPythonCandidate(candidate));
}

function isUvxFromPythonCandidate(candidate: PythonCommand) {
  return candidate.args[0] === "--from" && candidate.args.at(-1) === "python";
}

export async function browserDevConformerPythonStatus() {
  const spec = {
    engine: "rdkit",
    packageName: "rdkit",
    envName: "BURETTE_RDKIT_PYTHON",
    label: "RDKit",
    script: "import rdkit\nprint(getattr(rdkit, '__version__', 'unknown'))",
  };
  let lastError: string | null = null;
  for (const python of conformerPythonStatusCandidates()) {
    try {
      const version = await browserDevConformerPythonVersion(python, spec.script);
      return {
        available: true,
        engine: spec.engine,
        packageName: spec.packageName,
        pythonLabel: python.label,
        executablePath: python.command,
        command: [python.command, ...python.args],
        version,
        message: `${spec.label} conformer Python is available`,
        installHint: null,
        lastError: null,
      };
    } catch (error) {
      lastError = error instanceof Error ? `${python.label}: ${error.message}` : `${python.label}: ${String(error)}`;
    }
  }
  return {
    available: false,
    engine: spec.engine,
    packageName: spec.packageName,
    pythonLabel: null,
    executablePath: null,
    command: null,
    version: null,
    message: lastError ? `${spec.label} conformer Python was not found: ${lastError}` : `${spec.label} conformer Python was not found`,
    installHint: `Set ${spec.envName} to a Python executable with ${spec.packageName} installed, or install ${spec.packageName} into python3.`,
    lastError,
  };
}

async function browserDevConformerPythonVersion(python: PythonCommand, script: string) {
  const { stdout } = await execFileAsync(python.command, [...python.args, "-c", script], {
    timeout: CONFORMER_PYTHON_STATUS_TIMEOUT_MS,
    maxBuffer: 128 * 1024,
  });
  return String(stdout || "").split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? null;
}

function safeTextStructureFileName(title: string, extension: string) {
  const rawName = title.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "molecule";
  const dotIndex = rawName.lastIndexOf(".");
  const rawStem = dotIndex > 0 ? rawName.slice(0, dotIndex) : rawName;
  const stem = rawStem
    .replace(/[^A-Za-z0-9_.-]/gu, "-")
    .replace(/^[-_.]+|[-_.]+$/gu, "")
    || "molecule";
  return `${stem}.${extension}`;
}

function generatedConformerTitle(title: string) {
  const fileName = safeTextStructureFileName(title, "sdf");
  const dotIndex = fileName.lastIndexOf(".");
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : "molecule";
  return `${stem}-3d.sdf`;
}

function generatedConformerSetTitle(title: string) {
  const fileName = safeTextStructureFileName(title, "sdf");
  const dotIndex = fileName.lastIndexOf(".");
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : "molecule";
  return `${stem}-3d-conformers.sdf`;
}

function readConformerRequestBody(body: unknown) {
  const source = body && typeof body === "object" && "request" in body
    ? (body as { request?: unknown }).request
    : body;
  if (!source || typeof source !== "object") {
    throw new Error("Missing conformer generation request");
  }
  const request = source as Record<string, unknown>;
  const title = typeof request.title === "string" && request.title.trim() ? request.title : "molecule.sdf";
  const extension = String(request.extension || "").trim().replace(/^\./u, "").toLowerCase();
  const text = typeof request.text === "string" ? request.text : "";
  const requestedEngine = String(request.engine || "rdkit").trim().toLowerCase();
  const engine = requestedEngine === "datamol" ? "rdkit" : requestedEngine;
  const operation = String(request.operation || "generate").trim().toLowerCase();
  const mode = String(request.mode || "single").trim().toLowerCase() === "ensemble" ? "ensemble" : "single";
  const candidateCount = boundedNumber(request.candidateCount, 128, 1, 512);
  const rmsdCutoff = boundedNumber(request.rmsdCutoff, 0.75, 0, 5);
  const source3d = request.source3d && typeof request.source3d === "object"
    ? request.source3d as Record<string, unknown>
    : null;
  const source3dRequest = source3d
    ? {
        title: typeof source3d.title === "string" ? source3d.title : "",
        extension: typeof source3d.extension === "string" ? source3d.extension : "",
        text: typeof source3d.text === "string" ? source3d.text : "",
      }
    : null;

  if (!["sdf", "sd", "mol", "smi", "smiles"].includes(extension)) {
    throw new Error("3D conformer generation currently supports MOL, SDF, and SMILES input.");
  }
  if (engine !== "rdkit") {
    throw new Error("Legacy Python conformer generation supports the RDKit engine.");
  }
  if (!["generate", "optimize"].includes(operation)) {
    throw new Error("Browser dev conformer operation must be generate or optimize.");
  }
  if (!text.trim()) {
    throw new Error("Draw a molecule first");
  }
  if (Buffer.byteLength(text, "utf8") > TEXT_FILE_READ_LIMIT) {
    throw new Error("Structure text is too large");
  }
  if (text.includes("$RXN")) {
    throw new Error("3D conformer generation supports single small molecules, not reactions.");
  }
  if (source3dRequest) {
    const sourceExtension = source3dRequest.extension.trim().replace(/^\./u, "").toLowerCase();
    if (!["sdf", "sd", "mol"].includes(sourceExtension)) {
      throw new Error("3D pose preservation currently supports MOL and SDF sources.");
    }
    if (Buffer.byteLength(source3dRequest.text, "utf8") > TEXT_FILE_READ_LIMIT) {
      throw new Error("Source 3D structure text is too large");
    }
  }

  return { title, extension, text, engine, operation, mode, candidateCount, rmsdCutoff, source3d: source3dRequest };
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

export async function generate3DConformerForBrowserDev(body: unknown, rdkitConformerScriptPath: string) {
  const request = readConformerRequestBody(body);
  const script = await readFile(rdkitConformerScriptPath, "utf8");
  const input = JSON.stringify({
    text: request.text,
    extension: request.extension,
    engine: request.engine,
    operation: request.operation,
    mode: request.mode,
    candidateCount: request.candidateCount,
    rmsdCutoff: request.rmsdCutoff,
    source3d: request.source3d,
  });
  const errors: string[] = [];
  for (const python of conformerPythonCandidates()) {
    try {
      const outputText = await runPythonWithStdin(python, script, input, conformerGenerationTimeoutMs(request.candidateCount));
      const generated = JSON.parse(outputText) as { text?: unknown; method?: unknown; conformerCount?: unknown };
      if (typeof generated.text !== "string" || !generated.text.trim()) {
        throw new Error("3D conformer generator returned an empty structure.");
      }
      return {
        title: request.operation === "optimize"
          ? safeTextStructureFileName(`${request.title.replace(/\.[^.]+$/u, "")}-optimized`, "sdf")
          : request.mode === "ensemble" ? generatedConformerSetTitle(request.title) : generatedConformerTitle(request.title),
        extension: "sdf",
        text: generated.text,
        method: typeof generated.method === "string" && generated.method.trim() ? generated.method : "ETKDG",
        conformerCount: typeof generated.conformerCount === "number" ? generated.conformerCount : undefined,
      };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `${python.label}: ${String(error)}`);
    }
  }
  throw new Error(errors.length
    ? `RDKit conformer generation failed: ${errors.join("; ")}`
    : "RDKit Python is required for legacy 3D conformer generation. Set BURETTE_RDKIT_PYTHON to a Python executable with rdkit installed.");
}

function conformerGenerationTimeoutMs(candidateCount: number) {
  return Math.max(30_000, candidateCount * 1_000);
}

function runPythonWithStdin(python: PythonCommand, script: string, input: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(python.command, [...python.args, "-c", script], { stdio: ["pipe", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const timeout = setTimeout(() => {
      child.kill();
      rejectPromise(new Error(`${python.label}: conformer generator timed out`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on("error", (error) => {
      clearTimeout(timeout);
      rejectPromise(new Error(`${python.label}: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (code === 0) {
        resolvePromise(Buffer.concat(stdoutChunks).toString("utf8"));
        return;
      }
      rejectPromise(new Error(stderr || `${python.label}: conformer generator exited with ${signal || code}`));
    });
    child.stdin.end(input);
  });
}
