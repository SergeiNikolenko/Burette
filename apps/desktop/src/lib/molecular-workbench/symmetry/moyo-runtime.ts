import init, { analyze_cell, hall_symbol_entry, operations_from_number } from "@spglib/moyo-wasm";
import moyoWasmUrl from "@spglib/moyo-wasm/moyo_wasm_bg.wasm?url";
import type { MoyoAnalyzer } from "../crystal-symmetry";

export function loadMoyoRuntime(): Promise<MoyoAnalyzer> {
  return init({ module_or_path: new URL(moyoWasmUrl, import.meta.url) })
    .then(() => ({ analyze_cell, operations_from_number, hall_symbol_entry }));
}
