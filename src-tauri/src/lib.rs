mod lsp;
mod synctex;

use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Instant, SystemTime},
};
use synctex::{Spot, Synctex};
use tauri::{ipc::Response, State};
use tokio::{process::Command, sync::oneshot};

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Raw bytes (the PDF) go to the frontend as an ArrayBuffer, not a JSON array.
#[tauri::command]
fn read_bytes(path: String) -> Result<Response, String> {
    fs::read(&path).map(Response::new).map_err(|e| e.to_string())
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

/// Cancels the running build when a new one starts.
#[derive(Default)]
struct Builds(Mutex<Option<oneshot::Sender<()>>>);

#[derive(Serialize)]
struct Build {
    ok: bool,
    pdf: String,
    log: String,
    ms: u128,
}

/// Compile `path` with Tectonic (PDF + SyncTeX next to the source).
/// Returns Err("cancelled") if a newer build replaced this one.
// ponytail: Tectonic from PATH only; ship it as a Tauri sidecar for release builds and add latexmk when TeX Live support lands.
#[tauri::command]
async fn build(path: String, builds: State<'_, Builds>) -> Result<Build, String> {
    let (cancel, cancelled) = oneshot::channel();
    if let Some(old) = builds.0.lock().unwrap().replace(cancel) {
        let _ = old.send(());
    }

    let start = Instant::now();
    let child = Command::new("tectonic")
        .args(["--synctex", "--chatter", "minimal"])
        .arg(&path)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true) // dropping the future on cancel kills the process
        .spawn()
        .map_err(|e| format!("could not start tectonic: {e}"))?;

    tokio::select! {
        out = child.wait_with_output() => {
            let out = out.map_err(|e| e.to_string())?;
            let log = String::from_utf8_lossy(&out.stderr).into_owned()
                + &String::from_utf8_lossy(&out.stdout);
            Ok(Build {
                ok: out.status.success(),
                pdf: Path::new(&path).with_extension("pdf").to_string_lossy().into_owned(),
                log,
                ms: start.elapsed().as_millis(),
            })
        }
        _ = cancelled => Err("cancelled".into()),
    }
}

/// Parsed SyncTeX for the last PDF, reused until the file changes (i.e. the next build).
#[derive(Default)]
struct SyncCache(Mutex<Option<(PathBuf, SystemTime, Arc<Synctex>)>>);

fn load_synctex(pdf: &str, cache: &SyncCache) -> Result<Arc<Synctex>, String> {
    let path = Path::new(pdf).with_extension("synctex.gz");
    let mtime = fs::metadata(&path).and_then(|m| m.modified()).map_err(|e| e.to_string())?;
    let mut slot = cache.0.lock().unwrap();
    if let Some((p, t, s)) = slot.as_ref() {
        if *p == path && *t == mtime {
            return Ok(s.clone());
        }
    }
    let mut text = String::new();
    flate2::read::GzDecoder::new(fs::File::open(&path).map_err(|e| e.to_string())?)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    let s = Arc::new(Synctex::parse(&text));
    *slot = Some((path, mtime, s.clone()));
    Ok(s)
}

#[derive(Serialize)]
struct Edit {
    file: String,
    line: u32,
}

/// PDF click (points, top-left origin) -> source file + line.
#[tauri::command]
fn synctex_edit(pdf: String, page: u32, x: f64, y: f64, cache: State<'_, SyncCache>) -> Result<Option<Edit>, String> {
    Ok(load_synctex(&pdf, &cache)?.edit(page, x, y).map(|(file, line)| Edit {
        file: file.canonicalize().unwrap_or(file).to_string_lossy().into_owned(),
        line,
    }))
}

/// Source line -> typeset line box in the PDF.
#[tauri::command]
fn synctex_view(pdf: String, file: String, line: u32, cache: State<'_, SyncCache>) -> Result<Option<Spot>, String> {
    Ok(load_synctex(&pdf, &cache)?.view(Path::new(&file), line))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Builds::default())
        .manage(SyncCache::default())
        .manage(lsp::Lsp::default())
        .invoke_handler(tauri::generate_handler![
            read_file,
            read_bytes,
            write_file,
            build,
            synctex_edit,
            synctex_view,
            lsp::lsp_send
        ])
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
