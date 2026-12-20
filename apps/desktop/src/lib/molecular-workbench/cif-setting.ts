import { hallOperations, spaceGroupSettings, type SpaceGroupSetting, type SymmetryOperation } from "./crystal-symmetry";
import { loadMoyo } from "./symmetry/moyo";

type Declaration = { hall?: string; hm?: string; full?: string; number?: number };
const compact = (s: string) => s.toUpperCase().replace(/[\s_]/gu, "");
const hallKey = (s: string) => s.trim().replace(/\s+/gu, " ").toUpperCase();

function matches(entry: SpaceGroupSetting, name: string) {
  const [hm, setting, ...extra] = compact(name).split(":");
  if (extra.length || (setting !== undefined && entry.setting.toUpperCase() !== setting)) return false;
  const { number, fullSymbol } = entry;
  if (compact(fullSymbol) === hm) return true;
  if (number >= 3 && number <= 15) return compact(fullSymbol.split(" ").filter(part => part !== "1").join("")) === hm;
  return compact(entry.symbol) === hm;
}

export async function cifSettings(group: Declaration, compatible: (op: SymmetryOperation) => boolean) {
  if (!group.hall && !group.hm && !group.full && !group.number) throw new Error("Provide a space group or explicit symmetry operations.");
  if ([group.hall, group.hm, group.full].some(symbol => symbol && symbol.length > 128)) throw new Error("The CIF space-group symbol is too long.");
  const engine = await loadMoyo();
  const candidates = spaceGroupSettings(engine).filter(entry =>
    (!group.number || entry.number === group.number) && (!group.hall || hallKey(entry.hallSymbol) === hallKey(group.hall))
    && (!group.hm || matches(entry, group.hm)) && (!group.full || matches(entry, group.full)));
  if (!candidates.length) throw new Error("Unknown or conflicting space group. Check the Hall symbol, H–M name and group number.");
  const settings = candidates.map(entry => ({ entry, operations: hallOperations(engine, entry.number, entry.hallNumber) }))
    .filter(candidate => candidate.operations.every(compatible));
  if (!settings.length) throw new Error("The CIF space group does not match the unit-cell metric.");
  return settings;
}
