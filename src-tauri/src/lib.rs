use std::{fs, io::Write, path::Path};

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_file(path: String, contents: String) -> Result<(), String> {
    atomic_write(Path::new(&path), contents.as_bytes()).map_err(|e| e.to_string())
}

/// Write to a sibling temp file, fsync, then rename over the target.
/// A crash mid-save leaves either the old file or the new one, never half of each.
// ponytail: rename resets file permissions to defaults; copy them over if anyone edits read-only/shared files.
fn atomic_write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut name = path.file_name().ok_or(std::io::ErrorKind::InvalidInput)?.to_os_string();
    name.push(".midad~");
    let tmp = path.with_file_name(name);
    let mut f = fs::File::create(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    fs::rename(&tmp, path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_file, write_file])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_and_cleans_up() {
        let dir = std::env::temp_dir().join(format!("midad-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("doc.tex");

        atomic_write(&file, "old".as_bytes()).unwrap();
        atomic_write(&file, "جديد new".as_bytes()).unwrap();

        assert_eq!(fs::read_to_string(&file).unwrap(), "جديد new");
        assert!(!dir.join("doc.tex.midad~").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
