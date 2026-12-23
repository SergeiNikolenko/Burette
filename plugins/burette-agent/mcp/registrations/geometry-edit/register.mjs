import { access, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

import { packSmallMoleculeCif } from "../../lib/crystal-pack.mjs";
import { editGeometryFile, GeometryEditError } from "../../lib/geometry-edit.mjs";
import { toolText } from "../../lib/tool-response.mjs";

const MAX_PACK_CIF_BYTES = 16 * 1024 * 1024;

function errorResult(toolName, error) {
  const code = error instanceof GeometryEditError ? error.code : "edit_failed";
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: toolText(`${toolName} failed (${code}): ${message}`),
    structuredContent: {
      ok: false,
      tool: toolName,
      error: { code, message },
    },
  };
}

async function nextPackedCifPath(sourcePath) {
  const dir = path.dirname(sourcePath);
  const ext = path.extname(sourcePath) || ".cif";
  const stem = path.basename(sourcePath, ext).replace(/\.p1(?:\.\d+)?$/u, "");
  for (let n = 0; n < 1000; n += 1) {
    const suffix = n === 0 ? ".p1" : `.p1.${n}`;
    const candidate = path.join(dir, `${stem}${suffix}${ext}`);
    try {
      await access(candidate);
    } catch {
      return candidate;
    }
  }
  throw new Error("No free packed CIF filename available next to source.");
}

export function registerGeometryEdit(server) {
  registerAppTool(
    server,
    "burette.set_geometry",
    {
      title: "Set Molecular Geometry",
      description:
        "Set a bond length (2 bonded atoms, Å), valence angle (3 bonded atoms, degrees), or dihedral angle (4 bonded atoms, degrees) in an XYZ/extxyz, PDB/PDBQT, or V2000 SDF/MOL file. Rigidly moves the smaller fragment, refuses ring bonds, and writes a new name.editN.ext file beside the source without overwriting it.",
      inputSchema: {
        file: z.string().trim().min(1).describe("Path to the source XYZ, PDB/PDBQT, or V2000 SDF/MOL file."),
        atoms: z
          .array(z.number().int().nonnegative())
          .min(2)
          .max(4)
          .describe("2, 3, or 4 0-based atom indices in file order (distance, angle, or dihedral)."),
        value: z.number().finite().describe("Target bond length in Å or angle/dihedral in degrees."),
        frame: z.number().int().nonnegative().optional().describe("0-based frame or model index (default 0)."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async ({ file, atoms, value, frame }) => {
      const kind = atoms.length === 2 ? "distance" : atoms.length === 3 ? "angle" : "dihedral";
      try {
        const edit = await editGeometryFile(file, { kind, atoms, value, frame: frame ?? 0 });
        const unit = kind === "distance" ? "Å" : "°";
        return {
          content: toolText(
            `Set ${kind} on atoms [${atoms.join(", ")}] from ${edit.before}${unit} to ${edit.after}${unit} (${edit.movedAtoms.length} moved atoms). Wrote ${edit.editedPath}. ${edit.note}`,
          ),
          structuredContent: { ok: true, tool: "burette.set_geometry", edit },
        };
      } catch (error) {
        return errorResult("burette.set_geometry", error);
      }
    },
  );

  registerAppTool(
    server,
    "burette.move_atom",
    {
      title: "Move Atom",
      description:
        "Move one atom (0-based file index) to an absolute 3D position [x,y,z] or by a displacement [dx,dy,dz] in Å in an XYZ/extxyz, PDB/PDBQT, or V2000 SDF/MOL file. Writes a new name.editN.ext file beside the source without overwriting it.",
      inputSchema: {
        file: z.string().trim().min(1).describe("Path to the source XYZ, PDB/PDBQT, or V2000 SDF/MOL file."),
        atom: z.number().int().nonnegative().describe("0-based atom index in file order."),
        position: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional().describe("Absolute target coordinates [x, y, z] in Å."),
        displacement: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional().describe("Relative shift [dx, dy, dz] in Å."),
        frame: z.number().int().nonnegative().optional().describe("0-based frame or model index (default 0)."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async ({ file, atom, position, displacement, frame }) => {
      try {
        const edit = await editGeometryFile(file, {
          kind: "move_atom",
          atoms: [atom],
          position,
          displacement,
          frame: frame ?? 0,
        });
        return {
          content: toolText(
            `Moved atom ${atom} from [${edit.before.join(", ")}] Å to [${edit.after.join(", ")}] Å. Wrote ${edit.editedPath}. ${edit.note}`,
          ),
          structuredContent: { ok: true, tool: "burette.move_atom", edit },
        };
      } catch (error) {
        return errorResult("burette.move_atom", error);
      }
    },
  );

  registerAppTool(
    server,
    "burette.pack_crystal_cif",
    {
      title: "Pack Symmetric Crystal CIF to P1",
      description:
        "Expand symmetry operators in a small-molecule core CIF, wrap fractional coordinates into [0, 1), and merge special-position duplicates into a clean P1 CIF (preventing duplicate atoms and bonds in Mol*). Writes a new name.p1.cif beside the source when writeFile is true (default).",
      inputSchema: {
        file: z.string().trim().min(1).describe("Path to the source small-molecule .cif file."),
        writeFile: z.boolean().optional().describe("Write packed P1 CIF beside source (default true)."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["model"] } },
    },
    async ({ file, writeFile: shouldWrite = true }) => {
      try {
        const resolved = path.resolve(file);
        if (path.extname(resolved).toLowerCase() !== ".cif") {
          return errorResult("burette.pack_crystal_cif", new GeometryEditError("invalid_format", `pack_crystal_cif requires a .cif file: ${resolved}`));
        }
        const info = await stat(resolved);
        if (!info.isFile()) {
          return errorResult("burette.pack_crystal_cif", new GeometryEditError("not_a_file", `Not a regular file: ${resolved}`));
        }
        if (info.size > MAX_PACK_CIF_BYTES) {
          return errorResult("burette.pack_crystal_cif", new GeometryEditError("file_too_large", `CIF file exceeds ${MAX_PACK_CIF_BYTES} bytes: ${resolved}`));
        }
        const text = await readFile(resolved, "utf8");
        const packed = packSmallMoleculeCif(text);
        if (!packed) {
          return {
            content: toolText(`No symmetry packing needed for ${resolved} (already P1, macromolecular mmCIF, or no fractional symmetry operators).`),
            structuredContent: { ok: true, tool: "burette.pack_crystal_cif", packed: false, sourcePath: resolved },
          };
        }
        let outputPath = null;
        if (shouldWrite) {
          for (let attempt = 0; attempt < 16; attempt += 1) {
            const candidate = await nextPackedCifPath(resolved);
            try {
              await writeFile(candidate, packed.text, { flag: "wx" });
              outputPath = candidate;
              break;
            } catch (writeError) {
              if (writeError?.code === "EEXIST" && attempt < 15) continue;
              throw writeError;
            }
          }
        }
        return {
          content: toolText(
            `Packed ${packed.operators} symmetry operators across ${packed.sites} sites into ${packed.atoms} unique P1 atoms${packed.spaceGroup ? ` (from ${packed.spaceGroup})` : ""}${outputPath ? `. Wrote ${outputPath}.` : "."}`,
          ),
          structuredContent: {
            ok: true,
            tool: "burette.pack_crystal_cif",
            packed: true,
            sourcePath: resolved,
            outputPath,
            operators: packed.operators,
            sites: packed.sites,
            atoms: packed.atoms,
            spaceGroup: packed.spaceGroup,
          },
        };
      } catch (error) {
        return errorResult("burette.pack_crystal_cif", error);
      }
    },
  );
}

