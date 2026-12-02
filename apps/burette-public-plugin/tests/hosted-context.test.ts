import { describe, expect, test } from "bun:test";
import { viewerActionSchema } from "../lib/contracts";
import { createSelectionContext, sanitizeViewerActions } from "../lib/hosted-context";

describe("hosted-context rich selection and playback actions", () => {
  test("preserves sourceIndices, elements, centroid, and drawn region in model context", () => {
    const ctx = createSelectionContext(
      {
        source: "region",
        label: "7 atoms in drawn region",
        atoms: 7,
        sourceIndices: [3, 8, 9, 10, 15, 16, 17],
        elements: { C: 2, H: 5 },
        centroid: [-2.36612, 0.0004, 0.1234],
        region: {
          rect: { x: 0.12, y: 0.26, width: 0.33, height: 0.55 },
          relative_to: "view",
        },
        residues: [],
        atomIdentities: [],
      },
      "p-xylene.xyz",
      { kind: "attachment", fileName: "p-xylene.xyz" },
    );

    const active = ctx.structuredContent.burette.activeSelection;
    expect(active).not.toBeNull();
    expect(active?.sourceIndices).toEqual([3, 8, 9, 10, 15, 16, 17]);
    expect(active?.elements).toEqual({ C: 2, H: 5 });
    expect(active?.centroid).toEqual([-2.366, 0, 0.123]);
    expect(active?.region).toEqual({
      rect: { x: 0.12, y: 0.26, width: 0.33, height: 0.55 },
      relative_to: "view",
    });
    expect(ctx.content[0].text).toContain("centroid -2.366, 0, 0.123 Å");
    expect(ctx.content[0].text).toContain("C:2, H:5");
  });

  test("sanitizes and validates play_mode and set_frame actions", () => {
    const sanitized = sanitizeViewerActions([
      { type: "set_frame", frame: 4 },
      { type: "play_mode", playing: true, fps: 15, loop: true },
      { type: "play_mode", fps: 999 }, // invalid fps -> dropped
      { type: "set_frame", frame: -1 }, // negative frame -> dropped
    ]);
    expect(sanitized).toEqual([
      { type: "set_frame", frame: 4 },
      { type: "play_mode", playing: true, fps: 15, loop: true },
    ]);
    expect(viewerActionSchema.parse({ type: "set_frame", frame: 2 })).toEqual({
      type: "set_frame",
      frame: 2,
    });
    expect(viewerActionSchema.parse({ type: "play_mode", playing: true, fps: 12, loop: true })).toEqual({
      type: "play_mode",
      playing: true,
      fps: 12,
      loop: true,
    });
  });
});

