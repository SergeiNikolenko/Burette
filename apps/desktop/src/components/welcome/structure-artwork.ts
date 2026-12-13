import crambin from "./structures/1crn.webp?inline";
import dehydrogenase from "./structures/1htb.webp?inline";
import streptavidin from "./structures/1stp.webp?inline";
import protease from "./structures/6lu7.webp?inline";
import caffeine from "./structures/caffeine.webp?inline";

const entries = new Map([
  ["1CRN", crambin],
  ["1HTB", dehydrogenase],
  ["1STP", streptavidin],
  ["6LU7", protease],
]);

export function exampleArtwork(uri: string) {
  if (uri === "/example/caffeine") return caffeine;
  if (uri === "/example/1htb") return dehydrogenase;
  const entry = /^(?:\/pdb\/|https:\/\/www\.rcsb\.org\/structure\/)([0-9a-z]{4})$/iu.exec(uri);
  return entry && entries.get(entry[1].toUpperCase());
}

export function recentArtwork(path: string) {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.endsWith("/assets/examples/caffeine.xyz")) return caffeine;
  if (normalized.endsWith("/assets/examples/1htb.pdb")) return dehydrogenase;
  const entry = /^(?:.*\/burette-pdb-entries\/)?([0-9a-z]{4})\.(?:pdb|cif)$/iu.exec(normalized);
  return entry && entries.get(entry[1].toUpperCase());
}
