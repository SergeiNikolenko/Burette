import { execFile, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

export const execFileAsync = promisify(execFile);
export const DIRECT_CHEMISTRY_JOB_ATOM_LIMIT = 300;

const runningBrowserDevJobs = new Map<string, ChildProcess>();
const cancelledBrowserDevJobs = new Set<string>();

export function resolveExecutable(name: string, preferredPaths: string[] = []) {
  const candidates = [
    ...preferredPaths,
    process.env.HOME ? join(process.env.HOME, ".pixi/bin", name) : "",
    process.env.HOME ? join(process.env.HOME, ".local/bin", name) : "",
    process.env.HOME ? join(process.env.HOME, ".cargo/bin", name) : "",
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter(Boolean).map((candidate) => (candidate.endsWith(`/${name}`) || candidate.endsWith(`\\${name}`) ? candidate : join(candidate, name)));
  for (const row of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
    const candidate = join(row, name);
    candidates.push(candidate);
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export async function browserDevExecutableVersion(executable: string, args: string[]) {
  try {
    const { stdout, stderr } = await execFileAsync(executable, args, { timeout: 8_000, maxBuffer: 1024 * 1024 });
    return `${stdout || ""}\n${stderr || ""}`.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? null;
  } catch (_) {
    return null;
  }
}

export function browserDevJobKey(kind: "xtb" | "conformer", jobId: unknown) {
  const id = typeof jobId === "string" ? jobId.trim() : "";
  return id ? `${kind}:${id}` : null;
}

export function registerBrowserDevJobProcess(jobKey: string | null, child: ChildProcess) {
  if (!jobKey) return;
  runningBrowserDevJobs.set(jobKey, child);
  child.once("close", () => {
    if (runningBrowserDevJobs.get(jobKey) === child) runningBrowserDevJobs.delete(jobKey);
  });
}

export function cancelBrowserDevJob(kind: "xtb" | "conformer", jobId: unknown) {
  const jobKey = browserDevJobKey(kind, jobId);
  if (!jobKey) return { ok: false, cancelled: false, message: "Missing job id." };
  cancelledBrowserDevJobs.add(jobKey);
  const child = runningBrowserDevJobs.get(jobKey);
  if (!child) return { ok: true, cancelled: false, message: "No running process was attached to this job." };
  child.kill("SIGTERM");
  const forceKill = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 1500);
  child.once("close", () => clearTimeout(forceKill));
  forceKill.unref();
  return { ok: true, cancelled: true };
}

export function browserDevJobWasCancelled(jobKey: string | null) {
  return Boolean(jobKey && cancelledBrowserDevJobs.has(jobKey));
}

export function finishBrowserDevJob(jobKey: string | null) {
  if (!jobKey) return;
  runningBrowserDevJobs.delete(jobKey);
  cancelledBrowserDevJobs.delete(jobKey);
}

export async function runBrowserDevLoggedExecutable(
  executable: string,
  args: string[],
  cwd: string,
  logPath: string,
  timeout: number,
  jobKey: string | null = null,
) {
  if (browserDevJobWasCancelled(jobKey)) {
    const log = "Conformer job cancelled before the process started.\n";
    await writeFile(logPath, log, "utf8");
    return { status: 130, log };
  }
  await writeFile(logPath, `$ ${[executable, ...args].join(" ")}\n\n`, "utf8");
  return new Promise<{ status: number; log: string }>((resolveRun) => {
    const child = execFile(executable, args, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 }, () => {});
    registerBrowserDevJobProcess(jobKey, child);
    const stream = createWriteStream(logPath, { flags: "a" });
    const chunks: string[] = [];
    const append = (chunk: Buffer | string) => {
      const text = chunk.toString();
      chunks.push(text);
      stream.write(text);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => append(String(error)));
    child.on("close", (code, signal) => {
      stream.end(() => {
        const status = browserDevJobWasCancelled(jobKey)
          ? 130
          : typeof code === "number" ? code : (signal ? 124 : 1);
        resolveRun({ status, log: chunks.join("") });
      });
    });
  });
}

export function execBrowserDevJobFile(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number },
  jobKey: string | null,
) {
  return new Promise<{ stdout: string; stderr: string }>((resolveRun, rejectRun) => {
    if (browserDevJobWasCancelled(jobKey)) {
      rejectRun(Object.assign(new Error("Job cancelled before the process started."), {
        code: 130,
        stdout: "",
        stderr: "",
      }));
      return;
    }
    const child = execFile(executable, args, options, (error, stdout, stderr) => {
      if (jobKey && runningBrowserDevJobs.get(jobKey) === child) runningBrowserDevJobs.delete(jobKey);
      const normalized = { stdout: stdout || "", stderr: stderr || "" };
      if (error) {
        Object.assign(error, normalized);
        rejectRun(error);
        return;
      }
      resolveRun(normalized);
    });
    registerBrowserDevJobProcess(jobKey, child);
  });
}

export function assertBrowserDevDirectChemistryInput(text: string, extension: string, engine: "xTB" | "CREST" | "PRISM") {
  const atomCount = estimateBrowserDevAtomCount(text, extension);
  if (atomCount === null || atomCount <= DIRECT_CHEMISTRY_JOB_ATOM_LIMIT) return;
  throw new Error(`${engine} is disabled for full structures above ${DIRECT_CHEMISTRY_JOB_ATOM_LIMIT} atoms (${atomCount} atoms detected). Select a ligand or open a small-molecule file first.`);
}

export function estimateBrowserDevAtomCount(text: string, extension: string) {
  const normalizedExtension = extension.toLowerCase().replace(/^\./u, "");
  if (["pdb", "pdbqt", "ent"].includes(normalizedExtension)) {
    const count = text.split(/\r?\n/u).filter((line) => line.startsWith("ATOM") || line.startsWith("HETATM")).length;
    return count > 0 ? count : null;
  }
  if (["xyz", "trj", "log"].includes(normalizedExtension)) {
    const count = Number.parseInt(text.trimStart().split(/\s+/u)[0] ?? "", 10);
    return Number.isFinite(count) && count > 0 ? count : null;
  }
  const molCounts = text.split(/\r?\n/u).find((line) => /\bV(?:2000|3000)\b/u.test(line));
  if (molCounts) {
    const count = Number.parseInt(molCounts.trim().split(/\s+/u)[0] ?? "", 10);
    return Number.isFinite(count) && count > 0 ? count : null;
  }
  return null;
}
