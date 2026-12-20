import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauri";

export async function fetchAlphaFoldModel(request: { accession: string; fragment: number }): Promise<string> {
  if (isTauriRuntime()) return invoke<string>("fetch_alphafold_structure", request);
  const parameters = new URLSearchParams({ accession: request.accession, fragment: String(request.fragment) });
  const response = await fetch("/__burette/alphafold?" + parameters, { method: "POST" });
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("AlphaFold DB download requires the desktop app or a local development server.");
  }
  const result = await response.json();
  if (!response.ok || typeof result.path !== "string") throw new Error(result.error || "AlphaFold DB download failed.");
  return result.path;
}
