import { loadMoyo } from "../molecular-workbench/symmetry/moyo";
import niggliWasmUrl from "../molecular-workbench/symmetry/burette-niggli.wasm?url";
import { runCrystalRequest, type CrystalRequest } from "../molecular-workbench/crystal-symmetry-io";
import { instantiateStandaloneWasm, type StandaloneWasm } from "../molecular-workbench/symmetry/wasm-module";

const scope = globalThis as unknown as { onmessage: (event: MessageEvent<CrystalRequest>) => void; postMessage: (message: unknown) => void };

let niggli: Promise<StandaloneWasm> | undefined;
const engines = {
  moyo: loadMoyo,
  niggli: () => (niggli ??= instantiateStandaloneWasm(new URL(niggliWasmUrl, import.meta.url))),
};

scope.onmessage = async ({ data }) => {
  try {
    scope.postMessage({ ok: true, result: await runCrystalRequest(engines, data) });
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
