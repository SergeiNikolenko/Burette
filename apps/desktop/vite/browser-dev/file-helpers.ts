import { existsSync, readFileSync, statSync } from "node:fs";
import { basename as pathBasename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

import {
  collectBrowserDevFiles,
  emptyBrowserDevFileScan,
  isBrowserDevPathAllowed,
  type BrowserDevFileScanLimits,
} from "./file-discovery";
import { isNumpyArtifactExtension, numpyArtifactTextSummary } from "./folding-results";

export const DEV_FILE_SIZE_LIMIT = 75 * 1024 * 1024;
export const MESOSCALE_DEV_FILE_SIZE_LIMIT = 512 * 1024 * 1024;
export const DEV_FILE_SCAN_MAX_FILES = 2_000;
export const DEV_FILE_SCAN_MAX_DIRECTORIES = 400;
export const DEV_FILE_SCAN_MAX_ENTRIES = 20_000;
export const TEXT_FILE_READ_LIMIT = 12 * 1024 * 1024;

export type StructureAttachmentRole = "topology" | "trajectory" | "trajectoryPointer" | "configuration";
export type StructureFileBundle = {
  kind: "desmond" | "md" | "single";
  primaryPath: string;
  inputPath: string;
  attachments: Array<{ role: StructureAttachmentRole; path: string }>;
};

export const MD_COORDINATE_EXTENSIONS = [
  "xtc", "trr", "dcd", "nctraj", "tng", "h5md", "gsd", "trz", "coor", "namdbin",
  "nc", "ncdf", "netcdf", "ncrst", "lammpstrj", "dump", "pos", "cfg", "trj", "mdcrd", "crdbox",
  "trc", "arc", "config", "history",
];
export const MD_TOPOLOGY_EXTENSIONS = [
  "pdb", "ent", "pdbqt", "pqr", "xpdb", "gro", "cif", "mmcif", "mcif", "bcif",
  "mmtf", "mol2", "psf", "prmtop", "top", "tpr", "parm7", "parm", "itp", "data",
  "lammps", "lmp", "txyz", "xml", "inpcrd", "rst7", "crd", "rst", "state",
];
export const MOLECULAR_BINARY_METADATA_EXTENSIONS = new Set([
  "chk", "checkpoint", "coor", "dcd", "dms", "edr", "gsd", "h5md", "namdbin", "nc",
  "ncdf", "ncrst", "nctraj", "netcdf", "tng", "tpr", "trr", "trz", "xtc",
]);

export function loadDevFileExtensions(repoRoot: string) {
  const previewFormatRegistry = JSON.parse(readFileSync(join(repoRoot, "config", "preview-formats.json"), "utf8"));
  return new Set<string>([
    ...previewFormatRegistry.documentTypes.extensions,
    "vasp",
    "poscar",
    "pdf",
    "docx",
    "xlsx",
    "xls",
    "xlsm",
    "pptx",
    "eml",
    "tif",
    "tiff",
    "dtr",
    "magma",
    "md",
    "markdown",
    "mdx",
    "mgf",
    "ms",
    "msp",
    "mzml",
    "mzxml",
    "txt",
    "log",
    "err",
    "sh",
    "bash",
    "zsh",
    "py",
    "rs",
    "js",
    "jsx",
    "ts",
    "tsx",
    "json",
    "npy",
    "npz",
    "pkl",
    "yaml",
    "yml",
    "toml",
    "html",
    "css",
    "csv",
    "tsv",
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "svg",
    "avif",
    "ico",
    "",
  ]);
}

export function devFileSizeLimitForPath(path: string) {
  const extension = fileExtension(path);
  const name = pathBasename(path).toLowerCase();
  return extension === "molj" || extension === "molx" || extension === "mesozip" || name.startsWith("mesoscale-")
    ? MESOSCALE_DEV_FILE_SIZE_LIMIT
    : DEV_FILE_SIZE_LIMIT;
}

export function fileExtension(path: string) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".mae.gz")) return "maegz";
  if (/^(?:POSCAR|CONTCAR)(?:[_-][^.]*)?$/u.test(path.replace(/\\/g, "/").split("/").pop() ?? "")) return "vasp";
  const index = lower.lastIndexOf(".");
  return index >= 0 ? lower.slice(index + 1) : "";
}

export function fileTitle(path: string) {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).pop() || "Text file";
}

export function looksBinary(bytes: Buffer) {
  const limit = Math.min(bytes.length, TEXT_FILE_READ_LIMIT);
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

export function textFileReadLimit(value: string | null) {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return TEXT_FILE_READ_LIMIT;
  return Math.min(parsed, TEXT_FILE_READ_LIMIT);
}

export function readableTextBytes(bytes: Buffer, extension: string) {
  if (extension === "maegz") return gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 });
  return bytes;
}

export function molecularBinaryArtifactSummary(path: string, byteCount: number) {
  const extension = fileExtension(path);
  if (extension === "chk" || extension === "checkpoint") {
    return `Binary OpenMM checkpoint artifact\n\nFile: ${path}\nSize: ${byteCount} bytes\n\nBurette registers this file as an OpenMM workflow artifact, but does not deserialize checkpoint payloads. OpenMM checkpoints are tied to the matching System, Platform, OpenMM version, and hardware context, so this viewer shows metadata instead of raw binary bytes.\n`;
  }
  return `Binary molecular workflow artifact\n\nFile: ${path}\nSize: ${byteCount} bytes\nFormat: .${extension}\n\nBurette registers this file as an MDAnalysis-compatible molecular artifact. This text viewer shows metadata because the file is a binary payload; structure preview can still use it when a compatible topology/trajectory pair is available.\n`;
}

export function languageForTextExtension(extension: string) {
  if (extension === "csv") return "csv";
  if (extension === "tsv") return "tsv";
  if (extension === "md" || extension === "markdown" || extension === "mdx") return "markdown";
  if (extension === "sh" || extension === "bash" || extension === "zsh") return "shell";
  if (extension === "js" || extension === "jsx" || extension === "mjs" || extension === "cjs") return "javascript";
  if (extension === "ts" || extension === "tsx") return "typescript";
  if (extension === "json" || extension === "cjson") return "json";
  if (extension === "yaml" || extension === "yml") return "yaml";
  if (extension === "toml") return "toml";
  if (extension === "py") return "python";
  if (extension === "rs") return "rust";
  if (extension === "css") return "css";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "xml") return "xml";
  if (extension === "mae" || extension === "maegz" || extension === "cms") return "maestro";
  return "text";
}

export function imageMimeTypeForExtension(extension: string) {
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  if (extension === "bmp") return "image/bmp";
  return null;
}

export function candidateDesmondBaseNames(stem: string) {
  const bases = [stem];
  for (const suffix of ["-out", "_out", "-in", "_in"]) {
    if (stem.endsWith(suffix)) bases.push(stem.slice(0, -suffix.length));
  }
  for (const base of [...bases]) {
    bases.push(base.replace(/_replica_(\d+)$/u, "_replica$1"));
    bases.push(base.replace(/replica_(\d+)$/u, "replica$1"));
  }
  return Array.from(new Set(bases.filter(Boolean)));
}

function candidateDesmondBases(path: string) {
  const name = path.replace(/\\/g, "/").split("/").pop() || "";
  const extension = fileExtension(name);
  const stem = extension ? name.slice(0, Math.max(0, name.length - extension.length - 1)) : name;
  return candidateDesmondBaseNames(stem);
}

function existingFileCandidate(candidates: string[]) {
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) || null;
}

function existingDirectoryCandidate(candidates: string[]) {
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isDirectory()) || null;
}

// Browser-dev opens a Desmond bundle as its static .cms; only the desktop app
// decodes the DTR frames (src-tauri/src/preview/desmond_trajectory.rs).
export function resolveStructureFileBundle(path: string): StructureFileBundle {
  return resolveDesmondFileBundle(path) ?? resolveMdFileBundle(path) ?? {
    kind: "single",
    primaryPath: path,
    inputPath: path,
    attachments: [],
  };
}

export function resolveDesmondFileBundle(path: string): StructureFileBundle | null {
  const extension = fileExtension(path);
  if (extension === "dtr") {
    const trjDirectory = dirname(path);
    const base = trjDirectory.replace(/\\/g, "/").split("/").pop()?.replace(/_trj$/u, "") || "";
    const cmsPath = existingFileCandidate(candidateDesmondBaseNames(base).flatMap((candidate) => [
      join(dirname(trjDirectory), `${candidate}-out.cms`),
      join(dirname(trjDirectory), `${candidate}.cms`),
    ]));
    if (!cmsPath || !existsSync(trjDirectory) || !statSync(trjDirectory).isDirectory()) return null;
    return {
      kind: "desmond",
      primaryPath: cmsPath,
      inputPath: path,
      attachments: [
        { role: "topology", path: cmsPath },
        { role: "trajectory", path: trjDirectory },
        { role: "trajectoryPointer", path },
      ],
    };
  }
  if (extension !== "cms") return null;
  for (const base of candidateDesmondBases(path)) {
    const trjDirectory = existingDirectoryCandidate([join(dirname(path), `${base}_trj`)]);
    if (!trjDirectory) continue;
    const clickme = join(trjDirectory, "clickme.dtr");
    const attachments: StructureFileBundle["attachments"] = [
      { role: "topology", path },
      { role: "trajectory", path: trjDirectory },
    ];
    if (existsSync(clickme) && statSync(clickme).isFile()) {
      attachments.push({ role: "trajectoryPointer", path: clickme });
    }
    return {
      kind: "desmond",
      primaryPath: path,
      inputPath: path,
      attachments,
    };
  }
  return null;
}

export function resolveMdFileBundle(path: string): StructureFileBundle | null {
  const extension = fileExtension(path);
  const base = path.slice(0, Math.max(0, path.length - extension.length - 1));
  if (MD_COORDINATE_EXTENSIONS.includes(extension)) {
    const topology = existingFileCandidate(
      MD_TOPOLOGY_EXTENSIONS.map((candidate) => `${base}.${candidate}`),
    );
    if (!topology) return null;
    return {
      kind: "md",
      primaryPath: topology,
      inputPath: path,
      attachments: [
        { role: "topology", path: topology },
        { role: "trajectory", path },
      ],
    };
  }
  if (MD_TOPOLOGY_EXTENSIONS.includes(extension)) {
    const trajectory = existingFileCandidate(
      MD_COORDINATE_EXTENSIONS.map((candidate) => `${base}.${candidate}`),
    );
    if (!trajectory) return null;
    return {
      kind: "md",
      primaryPath: path,
      inputPath: path,
      attachments: [
        { role: "topology", path },
        { role: "trajectory", path: trajectory },
      ],
    };
  }
  return null;
}

export function createBrowserDevFileRouteHelpers(options: {
  devFileExtensions: Set<string>;
  defaultDevFileSources: string[];
  devFsAllowRoots: string[];
}) {
  const { devFileExtensions, defaultDevFileSources, devFsAllowRoots } = options;

  function isDevFileReadAllowed(path: string) {
    return isBrowserDevPathAllowed(path, devFsAllowRoots);
  }

  function browserDevFileScanOptions() {
    return {
      allowedExtensions: devFileExtensions,
      fileExtension,
      maxDirectories: DEV_FILE_SCAN_MAX_DIRECTORIES,
      maxEntries: DEV_FILE_SCAN_MAX_ENTRIES,
      maxFileBytes: devFileSizeLimitForPath,
      maxFiles: DEV_FILE_SCAN_MAX_FILES,
    };
  }

  async function collectDefaultDevFiles() {
    const files: string[] = [];
    const scan = emptyBrowserDevFileScan();
    for (const source of defaultDevFileSources) {
      await collectBrowserDevFiles(source, files, browserDevFileScanOptions(), scan);
    }
    return Array.from(new Set(files)).sort((left, right) => {
      const leftLarge = left.includes("/samples/large/");
      const rightLarge = right.includes("/samples/large/");
      if (leftLarge !== rightLarge) return leftLarge ? -1 : 1;
      return left.localeCompare(right);
    });
  }

  async function collectDevFiles(
    path: string,
    files: string[],
    limits: Partial<BrowserDevFileScanLimits> = {},
  ) {
    const scanOptions = browserDevFileScanOptions();
    return collectBrowserDevFiles(path, files, {
      ...scanOptions,
      maxDirectories: Math.min(scanOptions.maxDirectories, limits.maxDirectories ?? scanOptions.maxDirectories),
      maxEntries: Math.min(scanOptions.maxEntries, limits.maxEntries ?? scanOptions.maxEntries),
      maxFiles: Math.min(scanOptions.maxFiles, limits.maxFiles ?? scanOptions.maxFiles),
    });
  }

  const fileRoutes = {
    collectDefaultDevFiles,
    collectDevFiles,
    devFileExtensions,
    devFileSizeLimit: DEV_FILE_SIZE_LIMIT,
    devFileSizeLimitForPath,
    fileExtension,
    fileTitle,
    isDevFileReadAllowed,
    isNumpyArtifactExtension,
    imageMimeTypeForExtension,
    languageForTextExtension,
    looksBinary,
    molecularBinaryArtifactSummary,
    molecularBinaryMetadataExtensions: MOLECULAR_BINARY_METADATA_EXTENSIONS,
    numpyArtifactTextSummary,
    readableTextBytes,
    resolveStructureFileBundle,
    textFileReadLimit,
  };

  return {
    isDevFileReadAllowed,
    collectDefaultDevFiles,
    collectDevFiles,
    fileRoutes,
  };
}
