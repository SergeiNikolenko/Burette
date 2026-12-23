import type { MoyoAnalyzer } from "../crystal-symmetry";

let loading: Promise<MoyoAnalyzer> | undefined;

export function loadMoyo() {
  return loading ??= import("./moyo-runtime")
    .then((module) => module.loadMoyoRuntime())
    .catch((error) => { loading = undefined; throw error; });
}
