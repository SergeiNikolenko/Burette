import { spawn } from "node:child_process";
import { extname } from "node:path";
import type { ViteDevServer } from "vite";

import { canonicalExistingPath } from "./file-discovery";
import { readJsonBody, sendJson, sendJsonError } from "./http";

const MDSMOOTH_DEPENDENCIES = ["numpy", "scipy", "MDAnalysis", "deeptime"];
// Must match PROGRESS_PREFIX in scripts/mdsmooth_runner.py.
const PROGRESS_PREFIX = "@burette-progress ";
const MDSMOOTH_TIMEOUT_MS = 10 * 60 * 1000;

export function registerBrowserDevMdsmoothRoute(
  server: ViteDevServer,
  runnerPath: string,
  options: { isDevFileReadAllowed: (path: string) => boolean | string },
) {
  server.middlewares.use("/__burette/mdsmooth", async (req, res) => {
    if ((req.method || "GET").toUpperCase() !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" }, "no-cache");
      return;
    }
    const controller = new AbortController();
    const abortRequest = () => controller.abort();
    const abortOnClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once?.("aborted", abortRequest);
    res.once?.("close", abortOnClose);
    try {
      const request = await readJsonBody(req);
      if (!request.operation || request.operation === "analyze") {
        if (typeof request.trajectoryPath !== "string" || !request.trajectoryPath.trim()) {
          sendJson(res, 400, { error: "trajectoryPath is required" }, "no-cache");
          return;
        }
        const inputs = ["trajectoryPath", "topologyPath"] as const;
        for (const key of [...inputs, "outputPath"] as const) {
          const value = request[key];
          if (value === undefined || value === null || value === "") continue;
          if (typeof value !== "string") {
            sendJson(res, 400, { error: `${key} must be a path string` }, "no-cache");
            return;
          }
          const path = canonicalExistingPath(value.trim());
          if (!options.isDevFileReadAllowed(path)) {
            sendJson(res, 403, { error: "Forbidden" }, "no-cache");
            return;
          }
          request[key] = path;
        }
        const trajectory = request.trajectoryPath as string;
        // The runner picks its default extension after loading topology. Check
        // both possible names, including existing symlinks, before launching.
        const stem = trajectory.slice(0, trajectory.length - extname(trajectory).length);
        const outputs = request.outputPath ? [request.outputPath as string]
          : [`${stem}.mdsmooth.pdb`, `${stem}.mdsmooth.xyz`, `${stem}.mdsmooth.dcd`];
        for (const output of outputs) {
          if (!options.isDevFileReadAllowed(output)) {
            sendJson(res, 403, { error: "Forbidden" }, "no-cache");
            return;
          }
          if (inputs.some((key) => request[key] === canonicalExistingPath(output))) {
            sendJson(res, 400, { error: "Output must not replace an input file" }, "no-cache");
            return;
          }
        }
      } else if (request.operation === "installDeepTica") {
        if (request.indexUrl !== undefined && request.indexUrl !== null && request.indexUrl !== "") {
          if (
            typeof request.indexUrl !== "string"
            || !/^https:\/\/download\.pytorch\.org\/whl\/[A-Za-z0-9._-]+$/u.test(request.indexUrl)
          ) {
            sendJson(res, 400, { error: "Unsupported PyTorch wheel index URL" }, "no-cache");
            return;
          }
        }
      } else if (request.operation !== "capabilities") {
        sendJson(res, 400, { error: "Unsupported MDSmooth operation" }, "no-cache");
        return;
      }
      if (!String(req.headers?.accept || "").includes("application/x-ndjson")) {
        sendJson(res, 200, await runMdsmooth(runnerPath, request, undefined, controller.signal), "no-cache");
        return;
      }
      // Streamed form: one {progress} line per runner update, then {result}
      // or {error}. The status is already sent, so failures travel in-band.
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache");
      const line = (value: unknown) => {
        if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(value)}\n`);
      };
      try {
        line({ result: await runMdsmooth(runnerPath, request, (progress) => line({ progress }), controller.signal) });
      } catch (error) {
        if (!controller.signal.aborted) {
          line({ error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!res.destroyed && !res.writableEnded) res.end();
    } catch (error) {
      if (!controller.signal.aborted && !res.destroyed && !res.writableEnded) {
        sendJsonError(res, 500, error, "no-cache");
      }
    } finally {
      req.off?.("aborted", abortRequest);
      res.off?.("close", abortOnClose);
    }
  });
}

function runMdsmooth(
  runnerPath: string,
  request: Record<string, unknown>,
  onProgress?: (progress: unknown) => void,
  signal?: AbortSignal,
) {
  return new Promise<unknown>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("MDSmooth analysis cancelled."));
      return;
    }
    const args = ["run"];
    for (const dependency of MDSMOOTH_DEPENDENCIES) args.push("--with", dependency);
    args.push("python", runnerPath);
    const child = spawn("uv", args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: string[] = [];
    let pending = "";
    let terminationError: Error | null = null;
    let forceKillTimeout: ReturnType<typeof setTimeout> | null = null;
    const terminate = (error: Error) => {
      if (terminationError || child.exitCode !== null) return;
      terminationError = error;
      child.kill("SIGTERM");
      forceKillTimeout = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 2_000);
      forceKillTimeout.unref();
    };
    const onAbort = () => terminate(new Error("MDSmooth analysis cancelled."));
    signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => {
      terminate(new Error("MDSmooth analysis timed out."));
    }, MDSMOOTH_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(timeout);
      if (forceKillTimeout) clearTimeout(forceKillTimeout);
      signal?.removeEventListener("abort", onAbort);
    };
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const text of lines) {
        if (!text.startsWith(PROGRESS_PREFIX)) stderr.push(text);
        else if (onProgress) {
          try { onProgress(JSON.parse(text.slice(PROGRESS_PREFIX.length))); } catch { /* progress is advisory */ }
        }
      }
    });
    child.on("error", (error) => {
      cleanup();
      reject(new Error(`Could not start MDSmooth: ${error.message}`));
    });
    child.on("close", (code) => {
      cleanup();
      if (terminationError) {
        reject(terminationError);
        return;
      }
      const errorText = [...stderr, pending].join("\n").trim();
      if (code !== 0) {
        reject(new Error(`MDSmooth exited with ${code}: ${errorText}`));
        return;
      }
      try {
        const response = JSON.parse(Buffer.concat(stdout).toString("utf8"));
        if (response?.ok !== true) throw new Error(response?.error || "MDSmooth analysis failed");
        resolve(response);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(request));
  });
}
