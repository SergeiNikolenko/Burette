import { molstarPatchPlugin } from './molstar-source.mjs';

export function patchMolstarArchiveLabel(source) {
  const readEntry = 'let entry = location.unit.model.entry;';
  if (source.split(readEntry).length !== 2) throw new Error('Review the Mol* element label before vendoring.');
  return source.replace(readEntry, `${readEntry}
    if (entry.startsWith("arcp://")) {
      const file = entry.split(/[?#]/, 1)[0].split("/").pop();
      entry = file && /^[a-zA-Z0-9_.%+~-]+$/.test(file) ? file.replaceAll("%20", " ") : "Model";
    }`);
}

export const molstarArchiveLabelPlugin = molstarPatchPlugin(
  'molstar-archive-label', '@molstar/model/model/label', patchMolstarArchiveLabel,
);
