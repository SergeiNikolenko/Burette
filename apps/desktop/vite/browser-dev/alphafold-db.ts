import { mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ViteDevServer } from "vite";
import { parseAlphaFoldQuery } from "../../src/lib/structure-fetch";
import { fetchStructureText } from "../../src/lib/structure-download";
import { sendJson, sendJsonError } from "./http";

async function download(path: string, limit = 48) {
  const { text } = await fetchStructureText("https://alphafold.ebi.ac.uk/" + path, {
    maxBytes: limit * 1024 * 1024, timeoutMs: 60_000, redirect: "error",
    httpError: response => "AlphaFold DB returned HTTP " + response.status,
  });
  return text;
}

export function registerAlphaFoldDownload(server: ViteDevServer) {
  server.middlewares.use("/__burette/alphafold", async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST required" });
    const params = new URL(req.url || "", "http://localhost").searchParams;
    const model = "AF-" + params.get("accession") + "-F" + params.get("fragment");
    const query = parseAlphaFoldQuery(model);
    if (!query) return sendJson(res, 400, { error: "Invalid AlphaFold DB accession or fragment" });
    let directory = "";
    try {
      const records = JSON.parse(await download("api/prediction/" + query.accession, 2));
      const version = records.find((record: { modelEntityId: string }) => record.modelEntityId === model)?.latestVersion;
      if (!Number.isSafeInteger(version)) throw new Error("No AlphaFold DB prediction found for " + model);
      const filename = model + "-model_v" + version + ".cif";
      const cif = await download("files/" + filename);
      if (!cif.includes("_atom_site.")) throw new Error("Invalid AlphaFold DB structure");
      const root = resolve(process.env.BURETTE_BROWSER_DEV_GENERATED_FILES_ROOT || join(homedir(), ".cache", "burette", "generated-files"), "AlphaFold DB");
      await mkdir(root, { recursive: true });
      directory = await mkdtemp(join(root, model + "-"));
      const path = join(directory, filename);
      await writeFile(path, cif);
      await Promise.allSettled(["confidence", "predicted_aligned_error"].map(async kind => {
        const name = model + "-" + kind + "_v" + version + ".json";
        const text = await download("files/" + name);
        JSON.parse(text);
        await writeFile(join(directory, name), text);
      }));
      sendJson(res, 200, { path }, "no-store");
    } catch (error) {
      if (directory) await rm(directory, { recursive: true, force: true });
      sendJsonError(res, 500, error);
    }
  });
}
