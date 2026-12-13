---
name: preview-molecular-structures
description: Preview supported molecular attachments, interactive 2D molecule grids, or an explicit public PDB ID in Burette's interactive viewer, or use the bounded hosted Burette molecular editor for transient chemical sketches.
---

# Preview molecular structures

Use Burette for bounded molecular inspection, interactive molecule grids, and transient chemical sketching.

## Choose the tool

- Use `preview_molecular_file` when the user provides one supported molecular
  structure attachment.
- Use `preview_docking_poses` when the user wants to inspect or overlay
  pre-computed ligand docking poses or multiple candidate analogs on the same
  receptor in one shared coordinate frame (never merge multiple ligand poses
  into one flat PDB and never split same-receptor pose comparisons into separate
  single-structure cards). Provide one receptor (`receptorPdbId`,
  `receptorFile`, or bounded inline `receptorContent`) and pre-computed ligand
  poses (`ligandFile`, `ligandFiles`, or bounded inline multi-pose SDF
  `ligandContent`) within 3 MiB total, with `poseMode: "all"` (default) to
  overlay all poses immediately with pose stepper, reference pinning, and
  alignment controls. Visualization only: do not use it as a substitute for
  running docking calculations or simulations.
- Use `preview_molecule_grid` when the user wants to inspect multiple small
  molecules, a compound series, SAR table, docking hit list, or ligand TSV/CSV/SMILES/SDF/DWAR
  table as an interactive 2D molecule grid and filterable property table. Pass
  bounded inline `molecules` (`smiles`, optional `name`, optional scalar `properties`),
  inline `content` with `format` (`csv`, `tsv`, `smiles`, `sdf`, or `dwar`), or one
  authorized `gridFile` attachment. When working from a local TSV/CSV/SMI/SDF file in
  a host without remote attachment URLs, extract the bounded rows (up to 500 molecules
  or 3 MiB) and pass them inline via `molecules` or `content` after cloud-processing
  consent for private data.
- Use `preview_pdb_structure` only when the user explicitly names a
  four-character PDB ID or clearly asks to open that public PDB entry. A PDB
  entry the user picked with an `@Burette` mention counts as named.
- Use `render_molecular_scene` when the user asks to select or focus a typed
  chain, residue range, or component; clear a selection; reset the camera; or
  hide/show polymers, ligands, ions, or water. Pass the same PDB ID or authorized
  attachment again because the public server does not retain widget sessions.
  When the source and selector are supplied, call this tool directly once:
  it loads the structure and applies the actions, so a preliminary preview is
  unnecessary. Do not split opening, selecting, focusing, and hiding waters
  across multiple cards.
- Use `open_molecular_editor` when the user asks to draw or edit a small chemical
  structure in the hosted Burette molecular editor. Seed only bounded inline KET, MOL, RXN, or
  SMILES content when it is supplied.
- Use `control_molecular_editor` for a follow-up editor action. First use the current
  `surfaceId` and `structureRevision` from the editor snapshot; send a
  revision-checked `set_structure`, `clear_structure`, `highlight_atoms`, or
  `get_structure` action. `request_persist` only reaches a user-confirmation
  boundary and never writes silently.
- If several supported attachments are present and the target is unclear, ask
  which single structure to open.
- If no structure is identified in this conversation, ask for an attachment or
  PDB ID before any molecular call. Do not borrow an identifier from another
  chat, a cached widget, a suggested demo, or earlier unrelated activity.

## Present the result

1. Call the selected tool once with the user's attachment or PDB ID.
2. Report the bounded composition summary returned by the tool. Do not infer
   counts that are absent from the result.
3. Match the user's conversation language and explain the scene for a reader
   who has not inspected raw files: state what components/poses are shown,
   what structural feature to inspect, and the provenance boundary (experimental
   structure vs. predicted model or docking hypothesis). Let the interactive
   Burette preview carry the detailed 3D inspection.
   The user can rotate, zoom, select residues, inspect the sequence, change
   representations, and use measurements directly in the result.
4. State format limitations or parser notes when the result includes them.
5. Treat `burette.activeSelection` from widget context as the user's current
   selection only when its source matches the structure explicitly opened in
   this conversation. Tool-returned data and a prepared scene are not a loaded
   view. Do not say “done”, “selected”, “focused”, or “hidden” until the widget
   reports those applied actions. If there is no acknowledgement, explicitly
   state that rendering/application is unconfirmed, not completed.

## Boundaries

- For unsupported docking, affinity, simulation, or local overwrite requests,
  explain the limitation without opening a preview as a substitute. Offer
  inspection separately; a PDB ID in a docking request is not an inspection request.
- Do not claim that this public plugin edits, overwrites, or deletes molecular
  source files. Editor edits exist only in the ephemeral hosted widget relay.
- Do not claim local macOS app control, docking, simulation, structure
  prediction, or remote job execution. Those are outside this hosted plugin.
- Do not treat a molecular preview as medical diagnosis, clinical advice, or
  proof of biological function.
- Do not request credentials, private URLs, local paths, health records, or
  other sensitive identifiers.
- Files larger than 3 MiB or unsupported formats need a smaller supported
  structure file.
- Arbitrary residue isolation and persistent representation overpaint are not
  available in the hosted action allowlist.

## Cloud transport and unavailable inputs

- All tools use the hosted HTTPS service. Never install or start a local MCP,
  run a desktop bridge, or open a localhost URL to fulfill this skill.
- Before processing a private attachment, explain that its contents are sent
  to Burette's hosted service. Proceed only when the user authorizes cloud
  processing of that file. A request for local inspection is not permission
  to upload it.
- Use only a host-provided attachment reference with its real `file_id` and
  `download_url`. Never invent an ID or URL, upload a file to public storage,
  or substitute a local path, file URL, or private-network URL. If the host
  cannot provide a downloadable attachment, explain that this input is not
  supported in the current host and ask for an accessible attachment or PDB ID.
- On network/service failure, report the failed operation. Do not silently
  fall back to a local installation.
- An expired editor surface is not recoverable from its ID. Offer to reopen
  it from the last user-supplied structure; never claim unsaved edits survived.
- If the host does not mount MCP Apps resources, report the returned summary
  and explicitly say the interactive viewer has not been displayed.
