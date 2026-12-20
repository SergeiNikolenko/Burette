use tauri::menu::{
    AboutMetadata, CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem,
    SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{Manager, Runtime};

use super::events::PendingNativeMenuCommands;
use super::quit::ExitPreflightCoordinator;
use super::state::{OpenDocumentRegistry, QuitGuard, RecentMenuSnapshot};

pub(crate) fn configure_menu<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    app.manage(RecentMenuSnapshot::default());
    app.manage(PendingNativeMenuCommands::default());
    app.manage(ExitPreflightCoordinator::default());
    app.manage(QuitGuard::default());
    app.manage(OpenDocumentRegistry::default());

    let pkg = app.package_info();
    let settings = MenuItemBuilder::with_id("settings.open", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let updates = MenuItemBuilder::with_id("updater.check", "Check for Updates…").build(app)?;
    let about = PredefinedMenuItem::about(
        app,
        None,
        Some(AboutMetadata {
            name: Some("Burette".into()),
            version: Some(pkg.version.to_string()),
            short_version: Some(pkg.version.to_string()),
            comments: Some("Native molecular structure viewer and analysis workspace.".into()),
            ..Default::default()
        }),
    )?;
    let quit = MenuItemBuilder::with_id("app.quit", "Quit Burette")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    // GTK applications have no application menu: Quit ends File, Settings ends
    // Edit, and the update check and About end Help.
    #[cfg(target_os = "macos")]
    let app_menu = SubmenuBuilder::new(app, "Burette")
        .items(&[
            &about,
            &updates,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ])
        .build()?;

    let new_window = MenuItemBuilder::with_id("file.new-window", "New Window")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let resume =
        MenuItemBuilder::with_id("file.resume-session", "Resume Last Session").build(app)?;
    let new_tab = MenuItemBuilder::with_id("file.new-tab", "New Tab")
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let open = MenuItemBuilder::with_id("file.open", "Open…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let open_clipboard =
        MenuItemBuilder::with_id("file.open-clipboard", "Open from Clipboard").build(app)?;
    let no_recent = MenuItemBuilder::with_id("file.open-recent.empty", "No Recent Documents")
        .enabled(false)
        .build(app)?;
    let open_recent = SubmenuBuilder::with_id(app, "file.open-recent", "Open Recent")
        .enabled(false)
        .item(&no_recent)
        .build()?;
    let save = MenuItemBuilder::with_id("file.save", "Save")
        .enabled(false)
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let save_as = MenuItemBuilder::with_id("file.save-as", "Save As…")
        .enabled(false)
        .accelerator("CmdOrCtrl+Shift+S")
        .build(app)?;
    let reveal_label = if cfg!(target_os = "macos") {
        "Reveal in Finder"
    } else if cfg!(windows) {
        "Show in File Explorer"
    } else {
        "Show in File Manager"
    };
    let reveal_active = MenuItemBuilder::with_id("file.reveal-active", reveal_label)
        .enabled(false)
        .accelerator("CmdOrCtrl+Shift+R")
        .build(app)?;
    let copy_active_path = MenuItemBuilder::with_id("file.copy-active-path", "Copy Path")
        .enabled(false)
        .accelerator("CmdOrCtrl+Shift+C")
        .build(app)?;
    let show_active_metadata = MenuItemBuilder::with_id("file.show-active-metadata", "Get Info")
        .enabled(false)
        .accelerator("CmdOrCtrl+I")
        .build(app)?;
    let export_smiles = MenuItemBuilder::with_id("file.export-smiles", "SMILES…")
        .enabled(false)
        .build(app)?;
    let export_csv = MenuItemBuilder::with_id("file.export-csv", "CSV…")
        .enabled(false)
        .build(app)?;
    let export_preview_png = MenuItemBuilder::with_id("file.export-preview-png", "Preview as PNG…")
        .enabled(false)
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;
    let export_preview_svg = MenuItemBuilder::with_id("file.export-preview-svg", "Preview as SVG…")
        .enabled(false)
        .accelerator("CmdOrCtrl+Alt+E")
        .build(app)?;
    let export_menu = SubmenuBuilder::with_id(app, "file.export", "Export")
        .enabled(false)
        .items(&[
            &export_smiles,
            &export_csv,
            &PredefinedMenuItem::separator(app)?,
            &export_preview_png,
            &export_preview_svg,
        ])
        .build()?;
    let close_tab = MenuItemBuilder::with_id("file.close-tab", "Close Tab")
        .enabled(false)
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let close_other_tabs = MenuItemBuilder::with_id("file.close-other-tabs", "Close Other Tabs")
        .enabled(false)
        .accelerator("CmdOrCtrl+Alt+W")
        .build(app)?;
    let close_all_tabs = MenuItemBuilder::with_id("file.close-all-tabs", "Close All Tabs")
        .enabled(false)
        .build(app)?;
    let reopen_closed_tab = MenuItemBuilder::with_id("file.reopen-closed-tab", "Reopen Closed Tab")
        .accelerator("CmdOrCtrl+Shift+T")
        .build(app)?;
    let close_window = MenuItemBuilder::with_id("file.close-window", "Close Window")
        .accelerator("CmdOrCtrl+Shift+W")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "File").items(&[
        &new_window,
        &resume,
        &new_tab,
        &PredefinedMenuItem::separator(app)?,
        &open,
        &open_clipboard,
        &open_recent,
        &PredefinedMenuItem::separator(app)?,
        &save,
        &save_as,
        &PredefinedMenuItem::separator(app)?,
        &reveal_active,
        &copy_active_path,
        &show_active_metadata,
        &PredefinedMenuItem::separator(app)?,
        &export_menu,
        &PredefinedMenuItem::separator(app)?,
        &close_tab,
        &close_other_tabs,
        &close_all_tabs,
        &reopen_closed_tab,
        &close_window,
    ]);
    #[cfg(not(target_os = "macos"))]
    let file_menu = file_menu.separator().item(&quit);
    let file_menu = file_menu.build()?;

    let find = MenuItemBuilder::with_id("edit.find", "Find")
        .accelerator("CmdOrCtrl+F")
        .build(app)?;
    let edit_menu = SubmenuBuilder::with_id(app, "edit.menu", "Edit").items(&[
        &PredefinedMenuItem::undo(app, None)?,
        &PredefinedMenuItem::redo(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?,
        &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
        &PredefinedMenuItem::separator(app)?,
        &find,
    ]);
    #[cfg(not(target_os = "macos"))]
    let edit_menu = edit_menu.separator().item(&settings);
    let edit_menu = edit_menu.build()?;

    let show_sidebar = CheckMenuItemBuilder::with_id("view.toggle-sidebar", "Sidebar")
        .checked(true)
        .accelerator("CmdOrCtrl+B")
        .build(app)?;
    let show_inspector = CheckMenuItemBuilder::with_id("view.toggle-inspector", "Inspector")
        .checked(true)
        .accelerator("CmdOrCtrl+Alt+B")
        .build(app)?;
    let show_bottom_panel =
        CheckMenuItemBuilder::with_id("view.toggle-bottom-panel", "Bottom Panel")
            .checked(false)
            .accelerator("CmdOrCtrl+J")
            .build(app)?;
    let cards = CheckMenuItemBuilder::with_id("view.grid-cards", "Cards")
        .enabled(false)
        .checked(false)
        .build(app)?;
    let table = CheckMenuItemBuilder::with_id("view.grid-table", "Table")
        .enabled(false)
        .checked(false)
        .build(app)?;
    let properties = CheckMenuItemBuilder::with_id("view.grid-properties", "Properties")
        .enabled(false)
        .checked(false)
        .build(app)?;
    let rdkit = CheckMenuItemBuilder::with_id("view.grid-renderer-rdkit", "RDKit")
        .enabled(false)
        .checked(false)
        .build(app)?;
    let xyzrender = CheckMenuItemBuilder::with_id("view.grid-renderer-xyzrender", "xyzrender")
        .enabled(false)
        .checked(false)
        .build(app)?;
    let molecule_renderer = SubmenuBuilder::with_id(app, "view.grid-renderer", "Molecule Renderer")
        .enabled(false)
        .items(&[&rdkit, &xyzrender])
        .build()?;
    let command_palette = MenuItemBuilder::with_id("view.command-palette", "Command Palette…")
        .accelerator("CmdOrCtrl+P")
        .build(app)?;
    let zoom_actual = MenuItemBuilder::with_id("view.zoom-actual", "Actual Size")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;
    let zoom_in = MenuItemBuilder::with_id("view.zoom-in", "Zoom In")
        .accelerator("CmdOrCtrl+=")
        .build(app)?;
    let zoom_out = MenuItemBuilder::with_id("view.zoom-out", "Zoom Out")
        .accelerator("CmdOrCtrl+-")
        .build(app)?;
    let navigate_back = MenuItemBuilder::with_id("view.navigate-back", "Back")
        .accelerator("CmdOrCtrl+[")
        .build(app)?;
    let navigate_forward = MenuItemBuilder::with_id("view.navigate-forward", "Forward")
        .accelerator("CmdOrCtrl+]")
        .build(app)?;
    let view_menu = SubmenuBuilder::new(app, "View")
        .items(&[
            &navigate_back,
            &navigate_forward,
            &PredefinedMenuItem::separator(app)?,
            &show_sidebar,
            &show_inspector,
            &show_bottom_panel,
            &PredefinedMenuItem::separator(app)?,
            &cards,
            &table,
            &properties,
            &molecule_renderer,
            &PredefinedMenuItem::separator(app)?,
            &zoom_actual,
            &zoom_in,
            &zoom_out,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &command_palette,
        ])
        .build()?;

    let open_in_molstar =
        MenuItemBuilder::with_id("structure.open-in-molstar", "Open Molecule in Mol*")
            .enabled(false)
            .build(app)?;
    let edit_in_ketcher =
        MenuItemBuilder::with_id("structure.edit-in-ketcher", "Edit in Molecular Editor")
            .enabled(false)
            .build(app)?;
    let edit_in_3d = MenuItemBuilder::with_id("structure.edit-3d", "Edit in 3D")
        .enabled(false)
        .accelerator("CmdOrCtrl+E")
        .build(app)?;
    let build_peptide =
        MenuItemBuilder::with_id("structure.build-peptide", "Build Peptide…").build(app)?;
    let build_nucleic =
        MenuItemBuilder::with_id("structure.build-nucleic", "Build DNA or RNA…").build(app)?;
    let build_metal =
        MenuItemBuilder::with_id("structure.build-metal", "Build Metal Complex…").build(app)?;
    let build_polymer = MenuItemBuilder::with_id("structure.build-polymer", "Build Polymer…")
        .enabled(false)
        .build(app)?;
    let build_assembly =
        MenuItemBuilder::with_id("structure.build-assembly", "Build Biological Assembly…")
            .enabled(false)
            .build(app)?;
    let build_menu = SubmenuBuilder::with_id(app, "structure.build", "Build")
        .items(&[
            &build_peptide,
            &build_nucleic,
            &build_metal,
            &PredefinedMenuItem::separator(app)?,
            &build_polymer,
            &build_assembly,
        ])
        .build()?;
    let generate_3d = MenuItemBuilder::with_id("structure.generate-3d", "Generate 3D Conformer")
        .enabled(false)
        .build(app)?;
    let crest_generate =
        MenuItemBuilder::with_id("structure.crest-generate", "Generate Ensemble with CREST")
            .enabled(false)
            .build(app)?;
    let prism_prune =
        MenuItemBuilder::with_id("structure.prism-prune", "Prune Conformers with PRISM")
            .enabled(false)
            .build(app)?;
    let conformers = SubmenuBuilder::with_id(app, "structure.conformers", "Conformers")
        .items(&[&generate_3d, &crest_generate, &prism_prune])
        .build()?;
    let xtb_optimize = MenuItemBuilder::with_id("structure.xtb-optimize", "Optimize Geometry")
        .enabled(false)
        .build(app)?;
    let xtb_properties =
        MenuItemBuilder::with_id("structure.xtb-properties", "Calculate Properties")
            .enabled(false)
            .build(app)?;
    let xtb_frequencies = MenuItemBuilder::with_id(
        "structure.xtb-frequencies",
        "Optimize & Calculate Frequencies",
    )
    .enabled(false)
    .build(app)?;
    let xtb_vipea =
        MenuItemBuilder::with_id("structure.xtb-vipea", "Calculate Vertical IP/EA (IPEA-xTB)")
            .enabled(false)
            .build(app)?;
    let xtb_fukui = MenuItemBuilder::with_id("structure.xtb-fukui", "Calculate Fukui Indices")
        .enabled(false)
        .build(app)?;
    let xtb = SubmenuBuilder::with_id(app, "structure.xtb", "xTB")
        .items(&[
            &xtb_optimize,
            &xtb_properties,
            &xtb_frequencies,
            &xtb_vipea,
            &xtb_fukui,
        ])
        .build()?;
    // Avogadro's Extensions › Optimize Geometry and Calculate commands, run by the
    // Edit (SDF/MOL) or Geometry (XYZ) panel of the active structure.
    let optimize_geometry =
        MenuItemBuilder::with_id("structure.optimize-geometry", "Optimize Geometry")
            .enabled(false)
            .accelerator("CmdOrCtrl+Alt+O")
            .build(app)?;
    let auto_optimize = MenuItemBuilder::with_id("structure.auto-optimize", "Auto Optimize")
        .enabled(false)
        .build(app)?;
    let calculate_energy =
        MenuItemBuilder::with_id("structure.calculate-energy", "Calculate Energy")
            .enabled(false)
            .build(app)?;
    let configure_optimization = MenuItemBuilder::with_id(
        "structure.configure-optimization",
        "Configure Optimization…",
    )
    .enabled(false)
    .build(app)?;
    let freeze_atoms = MenuItemBuilder::with_id("structure.freeze-atoms", "Freeze Selected Atoms")
        .enabled(false)
        .build(app)?;
    let unfreeze_atoms =
        MenuItemBuilder::with_id("structure.unfreeze-atoms", "Unfreeze Selected Atoms")
            .enabled(false)
            .build(app)?;
    let calculate = SubmenuBuilder::with_id(app, "structure.calculate", "Calculate")
        .items(&[
            &calculate_energy,
            &configure_optimization,
            &PredefinedMenuItem::separator(app)?,
            &freeze_atoms,
            &unfreeze_atoms,
        ])
        .build()?;
    let structure_menu = SubmenuBuilder::with_id(app, "structure.menu", "Structure")
        .items(&[
            &open_in_molstar,
            &edit_in_ketcher,
            &edit_in_3d,
            &PredefinedMenuItem::separator(app)?,
            &build_menu,
            &PredefinedMenuItem::separator(app)?,
            &optimize_geometry,
            &auto_optimize,
            &calculate,
            &PredefinedMenuItem::separator(app)?,
            &conformers,
            &xtb,
        ])
        .build()?;

    let copy_selected = MenuItemBuilder::with_id("collection.copy-selected", "Copy Selected")
        .enabled(false)
        .build(app)?;
    let select_all = MenuItemBuilder::with_id("collection.select-all", "Select Visible Molecules")
        .enabled(false)
        .build(app)?;
    let clear_selection = MenuItemBuilder::with_id("collection.clear-selection", "Clear Selection")
        .enabled(false)
        .build(app)?;
    let calculate_descriptors =
        MenuItemBuilder::with_id("collection.calculate-descriptors", "Calculate Properties…")
            .enabled(false)
            .build(app)?;
    let add_column_formula =
        MenuItemBuilder::with_id("collection.add-column.formula", "Molecular Formula")
            .enabled(false)
            .build(app)?;
    let add_column_smiles =
        MenuItemBuilder::with_id("collection.add-column.smiles", "Canonical SMILES")
            .enabled(false)
            .build(app)?;
    let add_column_inchi = MenuItemBuilder::with_id("collection.add-column.inchi", "InChI")
        .enabled(false)
        .build(app)?;
    let add_column_inchikey =
        MenuItemBuilder::with_id("collection.add-column.inchikey", "InChI-Key")
            .enabled(false)
            .build(app)?;
    let add_column_idcode =
        MenuItemBuilder::with_id("collection.add-column.idcode", "Canonical Code")
            .enabled(false)
            .build(app)?;
    let add_column_calculated =
        MenuItemBuilder::with_id("collection.add-column.calculated", "Calculated Values…")
            .enabled(false)
            .build(app)?;
    let add_column_bins =
        MenuItemBuilder::with_id("collection.add-column.bins", "Bins From Numbers…")
            .enabled(false)
            .build(app)?;
    let add_column_row_number =
        MenuItemBuilder::with_id("collection.add-column.row-number", "Row Number")
            .enabled(false)
            .build(app)?;
    let add_column = SubmenuBuilder::with_id(app, "collection.add-column", "Add Column")
        .items(&[
            &add_column_formula,
            &add_column_smiles,
            &add_column_inchi,
            &add_column_inchikey,
            &add_column_idcode,
            &PredefinedMenuItem::separator(app)?,
            &add_column_calculated,
            &add_column_bins,
            &add_column_row_number,
        ])
        .build()?;
    let transform_largest_fragment = MenuItemBuilder::with_id(
        "collection.transform.largest-fragment",
        "Keep Largest Fragment",
    )
    .enabled(false)
    .build(app)?;
    let transform_logarithmic =
        MenuItemBuilder::with_id("collection.transform.logarithmic", "Treat Logarithmically…")
            .enabled(false)
            .build(app)?;
    let transform_value_range =
        MenuItemBuilder::with_id("collection.transform.value-range", "Set Value Range…")
            .enabled(false)
            .build(app)?;
    let transform_split_rows = MenuItemBuilder::with_id(
        "collection.transform.split-rows",
        "Split Multiple Value Rows…",
    )
    .enabled(false)
    .build(app)?;
    let transform = SubmenuBuilder::with_id(app, "collection.transform", "Transform")
        .items(&[
            &transform_largest_fragment,
            &transform_logarithmic,
            &transform_value_range,
            &transform_split_rows,
        ])
        .build()?;
    let merge_columns = MenuItemBuilder::with_id("collection.merge-columns", "Merge Columns…")
        .enabled(false)
        .build(app)?;
    let merge_rows = MenuItemBuilder::with_id("collection.merge-rows", "Merge Equivalent Rows")
        .enabled(false)
        .build(app)?;
    let pivot = MenuItemBuilder::with_id("collection.pivot", "Pivot…")
        .enabled(false)
        .build(app)?;
    let unpivot = MenuItemBuilder::with_id("collection.unpivot", "Unpivot…")
        .enabled(false)
        .build(app)?;
    let merge_by_key = MenuItemBuilder::with_id("collection.merge-by-key", "Merge File by Key…")
        .enabled(false)
        .build(app)?;
    let record_view = MenuItemBuilder::with_id("collection.record-view", "Record View")
        .enabled(false)
        .build(app)?;
    let reaction_add_smiles =
        MenuItemBuilder::with_id("collection.reaction.add-smiles", "Add Reaction SMILES")
            .enabled(false)
            .build(app)?;
    let reaction_extract_reactants =
        MenuItemBuilder::with_id("collection.reaction.extract-reactants", "Extract Reactants")
            .enabled(false)
            .build(app)?;
    let reaction_extract_catalysts =
        MenuItemBuilder::with_id("collection.reaction.extract-catalysts", "Extract Catalysts")
            .enabled(false)
            .build(app)?;
    let reaction_extract_products =
        MenuItemBuilder::with_id("collection.reaction.extract-products", "Extract Products")
            .enabled(false)
            .build(app)?;
    let reaction_extract_transformation = MenuItemBuilder::with_id(
        "collection.reaction.extract-transformation",
        "Extract Transformation",
    )
    .enabled(false)
    .build(app)?;
    let reaction_perform =
        MenuItemBuilder::with_id("collection.reaction.perform", "Perform Reaction…")
            .enabled(false)
            .build(app)?;
    let reaction_enumerate =
        MenuItemBuilder::with_id("collection.reaction.enumerate", "Enumerate Library…")
            .enabled(false)
            .build(app)?;
    let reaction = SubmenuBuilder::with_id(app, "collection.reaction", "Reaction")
        .items(&[
            &reaction_extract_reactants,
            &reaction_extract_catalysts,
            &reaction_extract_products,
            &reaction_extract_transformation,
            &PredefinedMenuItem::separator(app)?,
            &reaction_add_smiles,
            &reaction_perform,
            &PredefinedMenuItem::separator(app)?,
            &reaction_enumerate,
        ])
        .build()?;
    let delete_rows_selected =
        MenuItemBuilder::with_id("collection.delete-rows.selected", "Selected Molecules")
            .enabled(false)
            .build(app)?;
    let delete_rows_duplicates =
        MenuItemBuilder::with_id("collection.delete-rows.duplicates", "Duplicate Molecules")
            .enabled(false)
            .build(app)?;
    let delete_rows = SubmenuBuilder::with_id(app, "collection.delete-rows", "Delete Rows")
        .items(&[&delete_rows_selected, &delete_rows_duplicates])
        .build()?;
    let delete_columns = MenuItemBuilder::with_id("collection.delete-columns", "Delete Columns…")
        .enabled(false)
        .build(app)?;
    let collection_menu = SubmenuBuilder::with_id(app, "collection.menu", "Collection")
        .items(&[
            &copy_selected,
            &select_all,
            &clear_selection,
            &record_view,
            &PredefinedMenuItem::separator(app)?,
            &calculate_descriptors,
            &add_column,
            &transform,
            &merge_columns,
            &merge_rows,
            &pivot,
            &unpivot,
            &merge_by_key,
            &reaction,
            &PredefinedMenuItem::separator(app)?,
            &delete_rows,
            &delete_columns,
        ])
        .build()?;

    let analyze_chemical_space =
        MenuItemBuilder::with_id("analyze.chemical-space", "Chemical Space…")
            .enabled(false)
            .build(app)?;
    let analyze_correlation =
        MenuItemBuilder::with_id("analyze.correlation-matrix", "Show Correlation Matrix…")
            .enabled(false)
            .build(app)?;
    let analyze_chart = MenuItemBuilder::with_id("analyze.chart", "Chart Columns…")
        .enabled(false)
        .build(app)?;
    let analyze_scaffolds = MenuItemBuilder::with_id("analyze.scaffolds", "Analyse Scaffolds")
        .enabled(false)
        .build(app)?;
    let analyze_rgroups = MenuItemBuilder::with_id("analyze.rgroups", "Decompose R-Groups…")
        .enabled(false)
        .build(app)?;
    let analyze_matched_pairs = MenuItemBuilder::with_id("analyze.matched-pairs", "Matched Pairs…")
        .enabled(false)
        .build(app)?;
    let analyze_sar_table = MenuItemBuilder::with_id("analyze.sar-table", "SAR Table…")
        .enabled(false)
        .build(app)?;
    let analyze_substructure_count =
        MenuItemBuilder::with_id("analyze.substructure-count", "Substructure Count…")
            .enabled(false)
            .build(app)?;
    let analyze_find_similar =
        MenuItemBuilder::with_id("analyze.find-similar", "Find Similar In File…")
            .enabled(false)
            .build(app)?;
    let analyze_cluster = MenuItemBuilder::with_id("analyze.cluster", "Cluster Compounds…")
        .enabled(false)
        .build(app)?;
    let analyze_diverse = MenuItemBuilder::with_id("analyze.diverse", "Export Diverse Subset")
        .enabled(false)
        .build(app)?;
    let analyze_menu = SubmenuBuilder::with_id(app, "analyze.menu", "Analyze")
        .items(&[
            &analyze_chemical_space,
            &analyze_chart,
            &analyze_cluster,
            &analyze_diverse,
            &PredefinedMenuItem::separator(app)?,
            &analyze_scaffolds,
            &analyze_rgroups,
            &analyze_sar_table,
            &analyze_matched_pairs,
            &PredefinedMenuItem::separator(app)?,
            &analyze_substructure_count,
            &analyze_find_similar,
            &PredefinedMenuItem::separator(app)?,
            &analyze_correlation,
        ])
        .build()?;

    let search_chembl =
        MenuItemBuilder::with_id("database.search-chembl", "Search ChEMBL…").build(app)?;
    let chembl_actives =
        MenuItemBuilder::with_id("database.chembl-actives", "Similar From ChEMBL Actives…")
            .enabled(false)
            .build(app)?;
    let search_cod =
        MenuItemBuilder::with_id("database.search-cod", "Search Crystallography DB…").build(app)?;
    let retrieve_wikipedia = MenuItemBuilder::with_id(
        "database.retrieve-wikipedia",
        "Retrieve Wikipedia Molecules…",
    )
    .build(app)?;
    let search_building_blocks =
        MenuItemBuilder::with_id("database.search-building-blocks", "Search Building Blocks…")
            .build(app)?;
    let search_chemspace =
        MenuItemBuilder::with_id("database.search-chemspace", "Search ChemSpace…").build(app)?;
    let search_google_patents =
        MenuItemBuilder::with_id("database.search-google-patents", "Search Google Patents…")
            .build(app)?;
    let retrieve_alphafold =
        MenuItemBuilder::with_id("database.retrieve-alphafold", "AlphaFold DB by UniProt ID…")
            .build(app)?;
    let retrieve_url =
        MenuItemBuilder::with_id("database.retrieve-url", "Retrieve From URL…").build(app)?;
    let retrieve_sql =
        MenuItemBuilder::with_id("database.retrieve-sql", "Retrieve From SQL…").build(app)?;
    let database_menu = SubmenuBuilder::with_id(app, "database.menu", "Database")
        .items(&[
            &search_chembl,
            &chembl_actives,
            &search_cod,
            &search_building_blocks,
            &search_chemspace,
            &search_google_patents,
            &PredefinedMenuItem::separator(app)?,
            &retrieve_alphafold,
            &retrieve_wikipedia,
            &PredefinedMenuItem::separator(app)?,
            &retrieve_url,
            &retrieve_sql,
        ])
        .build()?;

    let previous_tab = MenuItemBuilder::with_id("window.previous-tab", "Previous Tab")
        .enabled(false)
        .accelerator(if cfg!(target_os = "macos") {
            "CmdOrCtrl+Shift+["
        } else {
            "Ctrl+Shift+Tab"
        })
        .build(app)?;
    let next_tab = MenuItemBuilder::with_id("window.next-tab", "Next Tab")
        .enabled(false)
        .accelerator(if cfg!(target_os = "macos") {
            "CmdOrCtrl+Shift+]"
        } else {
            "Ctrl+Tab"
        })
        .build(app)?;
    let window_menu = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .items(&[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &PredefinedMenuItem::separator(app)?,
            &previous_tab,
            &next_tab,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::bring_all_to_front(app, None)?,
        ])
        .build()?;

    let github = MenuItemBuilder::with_id("help.open", "Burette Help").build(app)?;
    let shortcuts = MenuItemBuilder::with_id("help.keyboard-shortcuts", "Keyboard Shortcuts")
        .accelerator("CmdOrCtrl+/")
        .build(app)?;
    let whats_new = MenuItemBuilder::with_id("help.whats-new", "What’s New").build(app)?;
    let report_issue =
        MenuItemBuilder::with_id("help.report-issue", "Report an Issue…").build(app)?;
    let runtime_doctor =
        MenuItemBuilder::with_id("help.runtime-doctor", "Run Runtime Doctor").build(app)?;
    let clear_preview_cache =
        MenuItemBuilder::with_id("maintenance.clear-preview-cache", "Clear Preview Cache")
            .build(app)?;
    #[cfg(target_os = "macos")]
    let reset_quick_look =
        MenuItemBuilder::with_id("maintenance.reset-quick-look", "Reset Quick Look").build(app)?;
    let open_logs = MenuItemBuilder::with_id("maintenance.open-logs", "Open Logs").build(app)?;
    let export_diagnostics =
        MenuItemBuilder::with_id("help.export-diagnostics", "Export Diagnostics…").build(app)?;
    let troubleshooting = SubmenuBuilder::with_id(app, "help.troubleshooting", "Troubleshooting")
        .items(&[
            &runtime_doctor,
            &PredefinedMenuItem::separator(app)?,
            &clear_preview_cache,
        ]);
    #[cfg(target_os = "macos")]
    let troubleshooting = troubleshooting.item(&reset_quick_look);
    let troubleshooting = troubleshooting
        .separator()
        .items(&[&open_logs, &export_diagnostics])
        .build()?;
    let help_menu = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "Help").items(&[
        &github,
        &shortcuts,
        &whats_new,
        &report_issue,
        &PredefinedMenuItem::separator(app)?,
        &troubleshooting,
    ]);
    #[cfg(not(target_os = "macos"))]
    let help_menu = help_menu.separator().items(&[&updates, &about]);
    let help_menu = help_menu.build()?;

    let menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let menu = menu.item(&app_menu);
    let menu = menu
        .items(&[
            &file_menu,
            &edit_menu,
            &view_menu,
            &structure_menu,
            &collection_menu,
            &analyze_menu,
            &database_menu,
            &window_menu,
            &help_menu,
        ])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}
