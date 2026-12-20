import { ScienceSessionError } from "./contracts";
import { isCrystalSceneExtension, readSceneSourceFrames, type CrystalSceneExtension, type SceneSourceExtension } from "./source-frames";
import { periodicCrystalFormat, readCrystalView, writeExtendedXyz } from "../molecular-workbench/crystal-io";

/**
 * The text and format the scene shows for a source. A crystal is shown as the extended XYZ
 * of its full cell, written exactly as the viewer receives it (see crystal-preview).
 */
export async function shownSceneSource(text: string, extension: SceneSourceExtension): Promise<{ text: string; extension: Exclude<SceneSourceExtension, CrystalSceneExtension> }> {
  if (!isCrystalSceneExtension(extension)) return { text, extension };
  const format = periodicCrystalFormat(extension, text);
  if (format !== extension) throw new ScienceSessionError("source", "The scene source is not a crystal.");
  let view;
  try { view = await readCrystalView({ format, text }); }
  catch (error) { throw new ScienceSessionError("source", `The crystal source cannot be read: ${error instanceof Error ? error.message : String(error)}`); }
  return { text: writeExtendedXyz(view.atoms, view.cell, view.title), extension: "xyz" };
}

/** Frames of a source as the scene shows them. */
export async function sceneSourceFrames(text: string, extension: SceneSourceExtension) {
  const shown = await shownSceneSource(text, extension);
  return readSceneSourceFrames(shown.text, shown.extension);
}
