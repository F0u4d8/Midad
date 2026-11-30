mod lsp;
mod plugins;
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
use tauri::{
    ipc::Response,
    menu::{Menu, MenuItem, Submenu},
    AppHandle, Emitter, Manager, State,
};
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

#[derive(Serialize)]
struct Project {
    files: Vec<String>,   // relative paths, sorted
    root: Option<String>, // main document: main.tex, else the first file with \documentclass
}

const PROJECT_EXTS: &[&str] = &["tex", "bib", "sty", "cls"];
// ponytail: cap for accidental huge folders (e.g. opening $HOME); raise if real projects hit it.
const MAX_FILES: usize = 2000;

#[tauri::command]
fn open_project(dir: String) -> Result<Project, String> {
    let dir = Path::new(&dir);
    let mut files = Vec::new();
    collect(dir, dir, &mut files).map_err(|e| e.to_string())?;
    files.sort();
    let root = files
        .iter()
        .find(|f| *f == "main.tex")
        .or_else(|| {
            files.iter().filter(|f| f.ends_with(".tex")).find(|f| {
                fs::read_to_string(dir.join(f)).is_ok_and(|t| t.contains("\\documentclass"))
            })
        })
        .cloned();
    Ok(Project { files, root })
}

/// LaTeX sources under `dir`, skipping hidden folders (.git, ...).
fn collect(base: &Path, dir: &Path, out: &mut Vec<String>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)?.flatten() {
        if out.len() >= MAX_FILES {
            break;
        }
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect(base, &path, out)?;
        } else if path.extension().is_some_and(|e| PROJECT_EXTS.iter().any(|x| e == *x)) {
            out.push(path.strip_prefix(base).unwrap().to_string_lossy().into_owned());
        }
    }
    Ok(())
}

/// Path to a bundled helper program (Tectonic, texlab).
/// Order: the copy shipped next to the executable (Midad.app/Contents/MacOS, or target/<profile> in dev),
/// then common install folders (apps opened from Finder don't get the shell's PATH), then PATH.
pub fn tool(name: &str) -> PathBuf {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let beside = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join(&file)));
    beside
        .into_iter()
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(|d| Path::new(d).join(&file)))
        .find(|p| p.is_file())
        .unwrap_or_else(|| file.into())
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
// ponytail: Tectonic only; add latexmk when TeX Live support lands.
#[tauri::command]
async fn build(path: String, builds: State<'_, Builds>) -> Result<Build, String> {
    let (cancel, cancelled) = oneshot::channel();
    if let Some(old) = builds.0.lock().unwrap().replace(cancel) {
        let _ = old.send(());
    }

    let start = Instant::now();
    let child = Command::new(tool("tectonic"))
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

#[tauri::command]
fn plugin_info(plugins: State<'_, plugins::Plugins>) -> plugins::Info {
    plugins.info()
}

/// Async so a slow plugin (max 1 s) never blocks the UI thread.
#[tauri::command]
async fn plugin_emit(event: String, data: serde_json::Value, plugins: State<'_, plugins::Plugins>) -> Result<Vec<String>, String> {
    plugins.emit(&event, data)
}

#[tauri::command]
async fn plugin_run(name: String, ctx: serde_json::Value, plugins: State<'_, plugins::Plugins>) -> Result<Option<String>, String> {
    plugins.run(&name, ctx)
}

/// Native menu: the platform default (Edit menu keeps copy/paste working) + a Plugins menu.
fn plugin_menu(app: &AppHandle, commands: &[plugins::Command]) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    if !commands.is_empty() {
        let sub = Submenu::new(app, "Plugins", true)?;
        for c in commands {
            let id = format!("plugin:{}", c.name);
            // a malformed shortcut from a plugin drops the shortcut, not the menu item
            let item = MenuItem::with_id(app, &id, &c.name, true, c.key.as_deref())
                .or_else(|_| MenuItem::with_id(app, &id, &c.name, true, None::<&str>))?;
            sub.append(&item)?;
        }
        menu.append(&sub)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Builds::default())
        .manage(SyncCache::default())
        .manage(lsp::Lsp::default())
        .setup(|app| {
            // User plugins: ~/Library/Application Support/org.midad.app/{init.lua,plugins/}
            let dir = app.path().app_config_dir().ok();
            if let Some(d) = &dir {
                let _ = fs::create_dir_all(d.join("plugins")); // so users can find where to put them
            }
            let handle = app.handle().clone();
            let plugins = plugins::Plugins::load(dir.as_deref(), Box::new(move |ev, v| {
                let _ = handle.emit(ev, v);
            }));
            plugin_menu(app.handle(), &plugins.commands())?;
            app.manage(plugins);
            Ok(())
        })
        .on_menu_event(|app, e| {
            if let Some(name) = e.id().as_ref().strip_prefix("plugin:") {
                let _ = app.emit("plugin:command", name);
            }
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            open_project,
            read_bytes,
            write_file,
            build,
            synctex_edit,
            synctex_view,
            lsp::lsp_send,
            plugin_info,
            plugin_emit,
            plugin_run
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_lists_sources_and_finds_root() {
        let dir = std::env::temp_dir().join(format!("midad-proj-{}", std::process::id()));
        fs::create_dir_all(dir.join("chapters")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join("paper.tex"), "\\documentclass{article}").unwrap();
        fs::write(dir.join("chapters/one.tex"), "text").unwrap();
        fs::write(dir.join("refs.bib"), "@book{x}").unwrap();
        fs::write(dir.join("fig.png"), "").unwrap();
        fs::write(dir.join(".git/x.tex"), "").unwrap();

        let p = open_project(dir.to_string_lossy().into()).unwrap();
        assert_eq!(p.files, ["chapters/one.tex", "paper.tex", "refs.bib"]);
        assert_eq!(p.root.as_deref(), Some("paper.tex"));
        fs::remove_dir_all(&dir).unwrap();
    }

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
