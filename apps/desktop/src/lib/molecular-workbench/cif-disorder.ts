export type CifChoice = { hallNumber?: number; groups: [string, string][] };
type SiteOption = { label: string; occupancy: number; assembly: string; group: string };
type Group = { group: string; count: number; min: number; max: number };

const present = (value: string) => value === "0" ? "" : value;

export function inspectSites(rows: SiteOption[], choice?: CifChoice) {
  const assemblies = new Map<string, Map<string, Group>>();
  const partial: SiteOption[] = [];
  for (const site of rows) {
    if (site.occupancy < 0 || site.occupancy > 1) throw new Error(`Invalid occupancy at CIF site ${site.label}. Expected 0 to 1.`);
    if (!site.occupancy) continue;
    const assembly = present(site.assembly), group = present(site.group);
    if (!assembly || !group || group.startsWith("-")) {
      if (assembly || group || site.occupancy !== 1) partial.push(site);
      continue;
    }
    const groups = assemblies.get(assembly) ?? new Map<string, Group>();
    const range = groups.get(group) ?? { group, count: 0, min: 1, max: 0 };
    range.count++;
    range.min = Math.min(range.min, site.occupancy);
    range.max = Math.max(range.max, site.occupancy);
    groups.set(group, range);
    assemblies.set(assembly, groups);
    if (groups.size > 64 || assemblies.size > 64 || group.length > 64 || assembly.length > 64) {
      throw new Error("Too many CIF alternatives or long identifiers. Resolve the disorder in the source file.");
    }
  }
  const options = Array.from(assemblies, ([assembly, groups]) => ({
    assembly, groups: Array.from(groups.values()).sort((a, b) => b.max - a.max),
  }));
  const selected = new Map(choice?.groups);
  const unresolved = options.some(({ assembly, groups }) => !groups.some(({ group }) => group === selected.get(assembly)));
  if (choice && (partial.length || unresolved || selected.size !== options.length)) {
    throw new Error("Choose a group in every assembly and resolve unassigned sites before creating an ordered cell.");
  }
  return {
    disorder: !choice && (partial.length || options.length)
      ? { options, partial: partial.slice(0, 50), partialCount: partial.length } : undefined,
    include: (row: number) => !choice || !present(rows[row].group) || selected.get(present(rows[row].assembly)) === rows[row].group,
  };
}
