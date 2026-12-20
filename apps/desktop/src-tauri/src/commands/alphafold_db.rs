use super::database::http::{fetch_text, DatabaseRequest};
use serde_json::Value;
use std::fs;
use tauri::{Manager, Runtime};

#[tauri::command(async)]
pub(crate) fn fetch_alphafold_structure<R: Runtime>(
    app: tauri::AppHandle<R>,
    accession: String,
    fragment: u32,
) -> Result<String, String> {
    if !matches!(accession.len(), 6 | 10)
        || !accession
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        || fragment == 0
    {
        return Err("Invalid AlphaFold DB accession or fragment".into());
    }
    let host = "https://alphafold.ebi.ac.uk";
    let model = format!("AF-{accession}-F{fragment}");
    let metadata = fetch_text(
        &DatabaseRequest::get(format!("{host}/api/prediction/{accession}")).with_max_bytes(2097152),
    )?;
    let records: Vec<Value> =
        serde_json::from_str(&metadata).map_err(|_| "Invalid AlphaFold DB metadata")?;
    let version = records
        .iter()
        .find(|entry| entry["modelEntityId"].as_str() == Some(model.as_str()))
        .and_then(|entry| entry["latestVersion"].as_u64())
        .ok_or_else(|| format!("No AlphaFold DB prediction found for {model}"))?;
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("AlphaFold DB");
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let destination = root.join(format!("{model}-v{version}"));
    let filename = format!("{model}-model_v{version}.cif");
    let path = destination.join(&filename);
    let staging = root.join(format!(".{}", uuid::Uuid::new_v4()));
    let complete = |dir: &std::path::Path| {
        ["confidence", "predicted_aligned_error"]
            .iter()
            .all(|kind| {
                dir.join(format!("{model}-{kind}_v{version}.json"))
                    .is_file()
            })
    };
    if !path.is_file() || !complete(&destination) {
        fs::create_dir(&staging).map_err(|e| e.to_string())?;
        let result = (|| -> Result<(), String> {
            let cif = fetch_text(&DatabaseRequest::get(format!("{host}/files/{filename}")))?;
            if !cif.contains("_atom_site.") {
                return Err("Invalid AlphaFold DB structure".into());
            }
            fs::write(staging.join(&filename), cif).map_err(|e| e.to_string())?;
            for kind in ["confidence", "predicted_aligned_error"] {
                let name = format!("{model}-{kind}_v{version}.json");
                if let Ok(text) = fetch_text(&DatabaseRequest::get(format!("{host}/files/{name}")))
                {
                    if serde_json::from_str::<serde::de::IgnoredAny>(&text).is_ok() {
                        fs::write(staging.join(name), text).map_err(|e| e.to_string())?;
                    }
                }
            }
            if path.is_file() {
                for kind in ["confidence", "predicted_aligned_error"] {
                    let name = format!("{model}-{kind}_v{version}.json");
                    if !destination.join(&name).exists() && staging.join(&name).is_file() {
                        fs::rename(staging.join(&name), destination.join(name))
                            .map_err(|e| e.to_string())?;
                    }
                }
            } else {
                fs::rename(&staging, &destination).map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        let _ = fs::remove_dir_all(&staging);
        result?;
    }
    Ok(path.to_string_lossy().into_owned())
}
