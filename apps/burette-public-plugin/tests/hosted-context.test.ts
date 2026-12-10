import { describe, expect, test } from "bun:test";
import { viewerActionSchema } from "../lib/contracts";
import { sanitizeViewerActions } from "../lib/hosted-context";

describe("hosted-context playback actions", () => {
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

  test("sanitizes and validates pose overlay actions", () => {
    const sanitized = sanitizeViewerActions([
      { type: "set_sdf_pose_mode", mode: "all" },
      { type: "set_sdf_pose_index", index: 2, keepPoseMode: true },
      { type: "set_sdf_pose_mode", mode: "bogus" },
      { type: "set_sdf_pose_index", index: -1 },
    ]);
    expect(sanitized).toEqual([
      { type: "set_sdf_pose_mode", mode: "all" },
      { type: "set_sdf_pose_index", index: 2, keepPoseMode: true },
    ]);
    expect(viewerActionSchema.parse({ type: "set_sdf_pose_mode", mode: "all" })).toEqual({
      type: "set_sdf_pose_mode",
      mode: "all",
    });
    expect(viewerActionSchema.parse({ type: "set_sdf_pose_index", index: 1, keepPoseMode: true })).toEqual({
      type: "set_sdf_pose_index",
      index: 1,
      keepPoseMode: true,
    });
  });
});

