import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export const XYZRENDER_PRESET_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "flat", label: "Flat" },
  { value: "paton", label: "Paton" },
  { value: "pmol", label: "PMol" },
  { value: "skeletal", label: "Skeletal" },
  { value: "bubble", label: "Bubble" },
  { value: "tube", label: "Tube" },
  { value: "btube", label: "BTube" },
  { value: "mtube", label: "MTube" },
  { value: "wire", label: "Wire" },
  { value: "graph", label: "Graph" },
  { value: "vdw", label: "vdW" },
  { value: "custom", label: "Custom JSON" },
];

export function readOptionalNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function readOptionalNonNegativeNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function readOptionalFiniteNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function readOptionalInteger(value: unknown) {
  const number = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(number) ? number : null;
}

function readOptionalBoolean(value: unknown) {
  if (value === true || value === false) return value;
  return null;
}

function readOptionalText(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text : null;
}

function readFieldMode(value: unknown) {
  const text = readOptionalText(value);
  return text && ["auto", "off", "density", "mo", "esp", "nci"].includes(text) ? text : null;
}

function readFieldSurfaceStyle(value: unknown) {
  const text = readOptionalText(value);
  return text && ["solid", "mesh", "contour", "dot"].includes(text) ? text : null;
}

function readDisplayHydrogens(value: unknown) {
  const text = readOptionalText(value);
  return text && ["all", "auto", "none"].includes(text) ? text : null;
}

function readBondNotation(value: unknown) {
  const text = readOptionalText(value);
  return text && ["aromatic", "kekule"].includes(text) ? text : null;
}

function readHullMode(value: unknown) {
  const text = readOptionalText(value);
  return text && ["off", "benzene-ring", "anthracene-rings", "auto-rings", "faces", "pore", "mof5-faces", "mof5-pore", "faces-pore"].includes(text) ? text : null;
}

function xyzrenderHullArgument(mode: string | null | undefined) {
  if (mode === "benzene-ring" || mode === "anthracene-rings" || mode === "auto-rings") return "rings";
  if (mode === "faces" || mode === "mof5-faces" || mode === "faces-pore") return "faces";
  return null;
}

function xyzrenderPoreEnabled(mode: string | null | undefined) {
  return mode === "pore" || mode === "mof5-pore" || mode === "faces-pore";
}

function normalizeSupercell(value: unknown) {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const parsed = value.map((item) => readOptionalInteger(item));
  if (parsed.some((item) => !item || item < 1)) return null;
  return parsed as [number, number, number];
}

function normalizeXyzrenderAtomSelector(value: unknown) {
  const text = String(value || "").replace(/\s+/gu, "");
  if (!text || !/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/u.test(text)) return null;
  const parts: string[] = [];
  for (const part of text.split(",")) {
    const [rawStart, rawEnd] = part.split("-");
    const start = Number(rawStart);
    const end = rawEnd == null ? start : Number(rawEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start <= 0 || end <= 0 || end < start) return null;
    parts.push(start === end ? String(start) : `${start}-${end}`);
  }
  return parts.join(",");
}

function normalizeXyzrenderRegions(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((region) => {
    if (!region || typeof region !== "object") return null;
    const source = region as Record<string, unknown>;
    const atoms = normalizeXyzrenderAtomSelector(source.atoms);
    if (!atoms) return null;
    return { atoms, preset: normalizeXyzrenderPreset(readOptionalText(source.preset)) };
  }).filter((region): region is { atoms: string; preset: string } => Boolean(region));
}

export function normalizeXyzrenderControls(value: unknown) {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    transparentBackground: readOptionalBoolean(source.transparentBackground),
    canvasSize: readOptionalNumber(source.canvasSize),
    atomScale: readOptionalNumber(source.atomScale),
    bondWidth: readOptionalNumber(source.bondWidth),
    atomStrokeWidth: readOptionalNumber(source.atomStrokeWidth),
    molColor: readOptionalText(source.molColor),
    gradients: readOptionalBoolean(source.gradients),
    fog: readOptionalBoolean(source.fog),
    fogStrength: readOptionalNumber(source.fogStrength),
    showVdw: readOptionalBoolean(source.showVdw),
    vdwAtoms: normalizeXyzrenderAtomSelector(source.vdwAtoms),
    vdwOpacity: readOptionalNumber(source.vdwOpacity),
    vdwScale: readOptionalNumber(source.vdwScale),
    hullMode: readHullMode(source.hullMode),
    hullAtoms: normalizeXyzrenderAtomSelector(source.hullAtoms),
    hullOpacity: readOptionalNonNegativeNumber(source.hullOpacity),
    poreOpacity: readOptionalNonNegativeNumber(source.poreOpacity),
    hideBonds: readOptionalBoolean(source.hideBonds),
    displayHydrogens: readDisplayHydrogens(source.displayHydrogens),
    bondNotation: readBondNotation(source.bondNotation),
    showCell: readOptionalBoolean(source.showCell),
    showGhosts: readOptionalBoolean(source.showGhosts),
    showAxes: readOptionalBoolean(source.showAxes),
    cellWidth: readOptionalNumber(source.cellWidth),
    supercell: normalizeSupercell(source.supercell),
    fieldMode: readFieldMode(source.fieldMode),
    fieldIso: readOptionalNumber(source.fieldIso),
    fieldOpacity: readOptionalNonNegativeNumber(source.fieldOpacity),
    fieldSurfaceStyle: readFieldSurfaceStyle(source.fieldSurfaceStyle),
    fieldMoPositiveColor: readOptionalText(source.fieldMoPositiveColor),
    fieldMoNegativeColor: readOptionalText(source.fieldMoNegativeColor),
    fieldDensityColor: readOptionalText(source.fieldDensityColor),
    fieldCmapPalette: readOptionalText(source.fieldCmapPalette),
    fieldCmapMin: readOptionalFiniteNumber(source.fieldCmapMin),
    fieldCmapMax: readOptionalFiniteNumber(source.fieldCmapMax),
    customConfigPath: readOptionalText(source.customConfigPath),
    extraArguments: readOptionalText(source.extraArguments),
    regions: normalizeXyzrenderRegions(source.regions),
  };
}

function splitCommandLine(value: string) {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) {
        quote = null;
      } else {
        current += character;
      }
      continue;
    }
    if (character === "'" || character === "\"") {
      quote = character;
      continue;
    }
    if (/\s/u.test(character)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current) tokens.push(current);
  return tokens;
}

const XYZRENDER_EXTRA_FILE_FLAGS = ["--overlay", "--esp", "--nci-surf", "--label", "--cmap", "--vector"] as const;

function matchesExtraFileFlag(optionName: string): boolean {
  return XYZRENDER_EXTRA_FILE_FLAGS.some((flag) => {
    if (flag === optionName) return true;
    if (optionName.length < 3) return false;
    if (flag === "--nci-surf") return optionName.startsWith("--nci-") && flag.startsWith(optionName);
    return flag.startsWith(optionName);
  });
}

export function extractXyzrenderExtraFilePaths(value: string | null): string[] {
  const tokens = sanitizedExtraArguments(value);
  const paths: string[] = [];
  let expectPath = false;
  for (const token of tokens) {
    if (expectPath) {
      expectPath = false;
      if (token) paths.push(token);
      continue;
    }
    if (!token.startsWith("--")) continue;
    const eqIndex = token.indexOf("=");
    const optionName = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
    if (!matchesExtraFileFlag(optionName)) continue;
    if (eqIndex >= 0) {
      const inlineValue = token.slice(eqIndex + 1);
      if (inlineValue) paths.push(inlineValue);
    } else {
      expectPath = true;
    }
  }
  return paths;
}

function sanitizedExtraArguments(value: string | null, stripFieldArguments = false, fieldOff = false) {
  if (!value) return [];
  const blockedValueFlags = new Set(["-o", "--output", "-go", "--gif-output", "--config", "--ref"]);
  const blockedLongValueFlags = ["--output", "--gif-output", "--config", "--ref"];
  const blocked = new Set(blockedValueFlags);
  const blockedValueCounts = new Map<string, number>();
  blocked.add("--region");
  blockedValueCounts.set("--region", 2);
  blocked.add("--hull");
  ["--hull-opacity", "--pore-opacity"].forEach((flag) => { blocked.add(flag); blockedValueFlags.add(flag); });
  blocked.add("--pore");
  ["--hy", "--no-hy", "--bo", "--no-bo", "-k", "-I", "--interactive", "--gif-rot", "--gif-bounce", "--gif-trj", "--gif-ts", "--gif-diffuse"].forEach((flag) => blocked.add(flag));
  if (stripFieldArguments) {
    if (!splitCommandLine(value).some((token) => token === "--overlay" || token === "--ensemble")) { blocked.add("--opacity"); blockedValueFlags.add("--opacity"); }
    ["--iso", "--surface-style", "--dens-color", "--cmap-palette"].forEach((flag) => {
      blocked.add(flag);
      blockedValueFlags.add(flag);
    });
    [["--mo-colors", 2], ["--cmap-range", 2]].forEach(([flag, count]) => {
      blocked.add(String(flag));
      blockedValueCounts.set(String(flag), Number(count));
    });
    ["--mo", "--dens"].forEach((flag) => blocked.add(flag));
  }
  if (fieldOff) { for (const flag of ["--esp", "--nci-surf"]) { blocked.add(flag); blockedValueFlags.add(flag); } }
  const blockedPrefixes = [...blocked].map((flag) => `${flag}=`);
  const blockedLongFlags = [...blocked].filter((flag) => flag.startsWith("--"));
  const result: string[] = [];
  let skipNext = 0;
  for (const token of splitCommandLine(value)) {
    if (skipNext > 0) {
      skipNext -= 1;
      continue;
    }
    if (token === "--") continue;
    if (blocked.has(token)) {
      skipNext = blockedValueCounts.get(token) ?? (blockedValueFlags.has(token) ? 1 : 0);
      continue;
    }
    if (blockedPrefixes.some((flag) => token.startsWith(flag))) continue;
    if (/^-[^-]/u.test(token)) {
      const cluster = token.slice(1);
      if (/[ogkI]/u.test(cluster)) {
        if (/(?:o|g)$/u.test(cluster)) skipNext = 1;
        continue;
      }
    }
    if (token.startsWith("--")) {
      const eqIndex = token.indexOf("=");
      const optionName = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
      if (optionName.startsWith("--gif-") || optionName === "--gif") continue;
      if (optionName.length >= 3 && blockedLongFlags.some((flag) => flag.startsWith(optionName))) {
        if (eqIndex < 0) {
          const matchedLong = blockedLongFlags.find((flag) => flag.startsWith(optionName));
          const matchedValueFlag = blockedLongValueFlags.some((flag) => flag.startsWith(optionName));
          skipNext = (matchedLong && blockedValueCounts.get(matchedLong))
            ?? ((matchedValueFlag || (matchedLong && blockedValueFlags.has(matchedLong))) ? 1 : 0);
        }
        continue;
      }
    }
    result.push(token);
  }
  return result;
}

export function resolveConfigArgument(preset: string, controls: ReturnType<typeof normalizeXyzrenderControls>) {
  if (preset !== "custom") return preset;
  return controls.customConfigPath || "default";
}

export function resolveEffectivePreset(preset: string, controls: ReturnType<typeof normalizeXyzrenderControls>) {
  return preset === "custom" && resolveConfigArgument(preset, controls) === "default" ? "default" : preset;
}

export function buildXyzrenderArgs(
  inputPath: string,
  outputPath: string,
  preset: string,
  orientationRefPath: string | null,
  controls: ReturnType<typeof normalizeXyzrenderControls>,
) {
  const args = ["-o", outputPath, "--config", resolveConfigArgument(preset, controls)];
  if (orientationRefPath) args.push("--ref", orientationRefPath);
  args.push(inputPath);
  if (controls.transparentBackground === true) args.push("--transparent");
  if (controls.canvasSize) args.push("-S", String(controls.canvasSize));
  if (controls.atomScale) args.push("-a", String(controls.atomScale));
  if (controls.bondWidth) args.push("-b", String(controls.bondWidth));
  if (controls.atomStrokeWidth) args.push("-s", String(controls.atomStrokeWidth));
  if (controls.molColor) args.push("--mol-color", controls.molColor);
  if (controls.gradients === true) args.push("--grad");
  if (controls.gradients === false) args.push("--no-grad");
  if (controls.fog === true) args.push("--fog");
  if (controls.fog === false) args.push("--no-fog");
  if (controls.fogStrength) args.push("-F", String(controls.fogStrength));
  if (preset !== "vdw" && controls.showVdw === true) {
    args.push("--vdw");
    if (controls.vdwAtoms) args.push(controls.vdwAtoms);
  }
  if (controls.vdwOpacity) args.push("--vdw-opacity", String(controls.vdwOpacity));
  if (controls.vdwScale) args.push("--vdw-scale", String(controls.vdwScale));
  const hullArgument = controls.hullAtoms || xyzrenderHullArgument(controls.hullMode);
  if (hullArgument) {
    args.push("--hull");
    args.push(hullArgument);
  }
  if (controls.hullOpacity != null) args.push("--hull-opacity", String(controls.hullOpacity));
  if (xyzrenderPoreEnabled(controls.hullMode)) args.push("--pore");
  if (controls.poreOpacity != null) args.push("--pore-opacity", String(controls.poreOpacity));
  if (controls.hideBonds === true) args.push("--no-bonds");
  if (controls.displayHydrogens === "all") args.push("--hy");
  if (controls.displayHydrogens === "none") args.push("--no-hy");
  if (controls.bondNotation === "aromatic") args.push("--bo");
  if (controls.bondNotation === "kekule") args.push("--bo", "-k");
  if (controls.showCell === true) args.push("--cell");
  if (controls.showCell === false) args.push("--no-cell");
  if (controls.showGhosts === true) args.push("--ghosts");
  if (controls.showGhosts === false) args.push("--no-ghosts");
  if (controls.showAxes === true) args.push("--axes");
  if (controls.showAxes === false) args.push("--no-axes");
  if (controls.cellWidth) args.push("--cell-width", String(controls.cellWidth));
  if (controls.supercell) args.push("--supercell", ...controls.supercell.map(String));
  for (const region of controls.regions) args.push("--region", region.atoms, region.preset);
  args.push(...sanitizedExtraArguments(controls.extraArguments, Boolean(controls.fieldMode), controls.fieldMode === "off"));
  if (controls.fieldMode && controls.fieldMode !== "auto") {
    if (controls.fieldMode === "density") args.push("--dens");
    else if (controls.fieldMode === "mo") args.push("--mo");
    else if (controls.fieldMode === "esp" && !args.includes("--esp")) throw new Error("Choose an ESP colour map file in Surfaces.");
    else if (controls.fieldMode === "nci" && !args.includes("--nci-surf")) throw new Error("Choose an interaction surface cube in Surfaces.");
  }
  if (controls.fieldMode && controls.fieldMode !== "auto") {
    if (controls.fieldIso != null && controls.fieldIso > 0) args.push("--iso", String(controls.fieldIso));
    if (controls.fieldOpacity != null && !args.includes("--opacity")) args.push("--opacity", String(controls.fieldOpacity));
    if (controls.fieldSurfaceStyle) args.push("--surface-style", controls.fieldSurfaceStyle);
    if (controls.fieldMoPositiveColor && controls.fieldMoNegativeColor) args.push("--mo-colors", controls.fieldMoPositiveColor, controls.fieldMoNegativeColor);
    if (controls.fieldDensityColor) args.push("--dens-color", controls.fieldDensityColor);
    if (controls.fieldCmapPalette) args.push("--cmap-palette", controls.fieldCmapPalette);
    if (controls.fieldCmapMin != null && controls.fieldCmapMax != null) args.push("--cmap-range", String(controls.fieldCmapMin), String(controls.fieldCmapMax));
  }
  if ((!controls.fieldMode || controls.fieldMode === "auto") && controls.fieldCmapPalette) args.push("--cmap-palette", controls.fieldCmapPalette);
  if ((!controls.fieldMode || controls.fieldMode === "auto") && controls.fieldCmapMin != null && controls.fieldCmapMax != null) args.push("--cmap-range", String(controls.fieldCmapMin), String(controls.fieldCmapMax));
  return args;
}

export function normalizeXyzrenderPreset(value: string | null) {
  const normalized = String(value || "default").trim().toLowerCase();
  return XYZRENDER_PRESET_OPTIONS.some((option) => option.value === normalized) ? normalized : "default";
}

export function normalizeXyzrenderInputExtension(value: string | null) {
  const normalized = String(value || "xyz").trim().toLowerCase().replace(/^\./, "");
  return ["xyz", "sdf", "sd", "smi", "smiles", "pdb", "cif", "cjson"].includes(normalized) ? normalized : "xyz";
}

export function normalizeOrientationRef(value: string | null) {
  if (!value) return null;
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (Buffer.byteLength(normalized, "utf8") > 4 * 1024 * 1024) return null;
  const lines = normalized.split("\n");
  const atomCount = Number.parseInt((lines[0] || "").trim().split(/\s+/u)[0] || "", 10);
  if (!Number.isFinite(atomCount) || atomCount <= 0 || lines.length < atomCount + 2) return null;
  return normalized.endsWith("\n") ? normalized : `${normalized}\n`;
}

export function resolveXyzrenderExecutable() {
  if (process.env.BURETTE_XYZRENDER_ENV) {
    const executable = join(process.env.BURETTE_XYZRENDER_ENV, "bin/xyzrender");
    return existsSync(executable) ? executable : null;
  }
  const candidates = [
    process.env.HOME ? join(process.env.HOME, ".local/bin/xyzrender") : "",
    "/opt/homebrew/bin/xyzrender",
    "/usr/local/bin/xyzrender",
  ].filter(Boolean);
  const pathRows = String(process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const row of pathRows) candidates.push(join(row, "xyzrender"));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function sourceForRuntimePath(path: string) {
  if (path.includes("xyzrender-runtime")) return "bundled";
  if (path.includes(".local/bin") || path.includes(".local/share")) return "user-local";
  if (path.includes("/opt/") || path.includes("/usr/local/") || path.includes("/opt/homebrew/")) return "system";
  return "resolved-path";
}

export function browserDevXyzrenderStatus() {
  const executable = resolveXyzrenderExecutable();
  return executable
    ? {
        installed: true,
        executablePath: executable,
        source: sourceForRuntimePath(executable),
        installHint: "Install xyzrender in ~/.local/bin or make it available on PATH.",
        message: "External xyzrender runtime is available",
      }
    : {
        installed: false,
        executablePath: null,
        source: null,
        installHint: "Install xyzrender in ~/.local/bin or make it available on PATH.",
        message: "External xyzrender executable was not found.",
      };
}
