import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  assertPublicHttpsUrl,
  MAX_PUBLIC_STRUCTURE_BYTES,
  MAX_PUBLIC_STRUCTURE_LINES,
  prepareStructureText,
  StructureServiceError,
} from "../lib/structure-service";
import { PUBLIC_OUTPUT_LIMITS } from "../lib/contracts";

const miniPdbPath = new URL("../../../samples/mini.pdb", import.meta.url);

describe("public structure preparation", () => {
  test("returns a bounded PDB summary and viewer payload without local paths", async () => {
    const text = await readFile(miniPdbPath, "utf8");
    const prepared = prepareStructureText(text, "mini.pdb", "attachment");

    expect(prepared.summary.source).toBe("attachment");
    expect(prepared.summary.fileName).toBe("mini.pdb");
    expect(prepared.summary.counts.atoms).toBe(9);
    expect(prepared.summary.components.chains?.length).toBe(1);
    expect("path" in prepared.summary).toBe(false);
    expect(prepared.viewer).toEqual({
      data: text,
      format: "pdb",
      label: "mini.pdb",
    });
  });

  test("prepares an SDF molecule for the same viewer", () => {
    const text = [
      "Methane",
      "  Burette",
      "",
      "  1  0  0  0  0  0            999 V2000",
      "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
      "M  END",
      "$$$$",
      "",
    ].join("\n");
    const prepared = prepareStructureText(text, "methane.sdf", "attachment");

    expect(prepared.summary.format).toBe("SDF");
    expect(prepared.summary.counts.molecules).toBe(1);
    expect(prepared.viewer.format).toBe("sdf");
  });

  test("returns review-facing chain and element details for the submitted fixtures", async () => {
    const cif = prepareStructureText(
      await readFile(new URL("../../../samples/mini.cif", import.meta.url), "utf8"),
      "mini.cif",
      "attachment",
    );
    expect(cif.summary.counts).toMatchObject({ atoms: 4, residues: 1, chains: 1 });
    expect(cif.summary.components.chains?.[0]?.id).toBe("A");
    expect(cif.summary.components.elements).toEqual({ N: 1, C: 2, O: 1 });

    const sdfText = await readFile(new URL("../../../samples/mini.sdf", import.meta.url), "utf8");
    for (const block of sdfText.split(/\$\$\$\$/u).filter((value) => value.trim())) {
      expect(block.trimStart().split(/\r?\n/u)[3]).toMatch(/\bV(?:2000|3000)\b/u);
    }
    const sdf = prepareStructureText(
      sdfText,
      "mini.sdf",
      "attachment",
    );
    expect(sdf.summary.counts).toMatchObject({ molecules: 2, atoms: 9, bonds: 8 });
    expect(sdf.summary.components.elements).toEqual({ O: 1, H: 2, C: 6 });
  });

  test("packs symmetric small-molecule CIFs into P1 to merge special-position duplicates", () => {
    const rocksaltCif = [
      "data_rocksalt",
      "_cell_length_a 5.64",
      "_cell_length_b 5.64",
      "_cell_length_c 5.64",
      "_cell_angle_alpha 90",
      "_cell_angle_beta 90",
      "_cell_angle_gamma 90",
      "_symmetry_space_group_name_H-M 'F m -3 m'",
      "loop_",
      "_symmetry_equiv_pos_as_xyz",
      "'x, y, z'",
      "'-x, -y, z'",
      "'x+1/2, y+1/2, z'",
      "'x+1/2, y, z+1/2'",
      "'x, y+1/2, z+1/2'",
      "loop_",
      "_atom_site_label",
      "_atom_site_type_symbol",
      "_atom_site_fract_x",
      "_atom_site_fract_y",
      "_atom_site_fract_z",
      "Na1 Na 0 0 0",
      "Cl1 Cl 0.5 0.5 0.5",
      "",
    ].join("\n");
    const prepared = prepareStructureText(rocksaltCif, "rocksalt.cif", "attachment");
    expect(prepared.summary.counts.packedAtoms).toBe(8);
    expect(prepared.summary.counts.symmetryOperators).toBe(5);
    expect(prepared.viewer.data).toContain("_symmetry_space_group_name_H-M 'P 1'");
    expect(prepared.summary.notes.some((note) => note.includes("unique P1 unit-cell atoms"))).toBe(true);
  });

  test("rejects unsupported formats", () => {
    expect(() => prepareStructureText("hello", "notes.txt", "attachment")).toThrow(
      StructureServiceError,
    );
  });

  test("rejects oversized inline structures before parsing", () => {
    expect(() =>
      prepareStructureText(
        "x".repeat(MAX_PUBLIC_STRUCTURE_BYTES + 1),
        "large.xyz",
        "attachment",
      ),
    ).toThrow(/public preview limit/u);
  });

  test("bounds attacker-controlled SDF titles before model exposure", () => {
    const text = [
      "x".repeat(1024 * 1024),
      "  Burette",
      "",
      "  1  0  0  0  0  0            999 V2000",
      "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
      "M  END",
      "$$$$",
      "",
    ].join("\n");
    const prepared = prepareStructureText(text, "bounded.sdf", "attachment");
    const title = prepared.summary.components.molecules?.[0]?.title;

    expect(String(title).length).toBe(PUBLIC_OUTPUT_LIMITS.scalarChars);
    expect(JSON.stringify(prepared.summary).length).toBeLessThan(10_000);
  });

  test("rejects pathological line-count amplification before parsing", () => {
    expect(() =>
      prepareStructureText(
        "\n".repeat(MAX_PUBLIC_STRUCTURE_LINES),
        "many-lines.xyz",
        "attachment",
      ),
    ).toThrow(/line public preview limit/u);
  });
});

describe("attachment URL boundary", () => {
  test("rejects non-HTTPS URLs", async () => {
    await expect(assertPublicHttpsUrl("http://example.com/file.pdb")).rejects.toThrow(
      /public HTTPS URL/u,
    );
  });

  test("rejects private IPv4 URLs", async () => {
    await expect(assertPublicHttpsUrl("https://127.0.0.1/file.pdb")).rejects.toThrow(
      /Private or local/u,
    );
  });

  test("rejects local hostnames", async () => {
    await expect(assertPublicHttpsUrl("https://viewer.local/file.pdb")).rejects.toThrow(
      /Private or local/u,
    );
  });

  test("rejects private and translated IPv6 literals", async () => {
    await expect(assertPublicHttpsUrl("https://[::1]/file.pdb")).rejects.toThrow(
      /Private or local/u,
    );
    await expect(
      assertPublicHttpsUrl("https://[64:ff9b::7f00:1]/file.pdb"),
    ).rejects.toThrow(/Private or local/u);
  });
});
