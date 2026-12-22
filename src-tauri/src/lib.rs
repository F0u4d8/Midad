mod lsp;
mod menu;
mod plugins;
mod synctex;

use serde::Serialize;
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Instant, SystemTime},
};
use synctex::{Spot, Synctex};
use tauri::{
    ipc::Response,
    Emitter, Manager, State,
};
use tokio::{process::Command, sync::oneshot};

#[derive(Serialize)]
struct Source {
    text: Option<String>, // None: not UTF-8 (the frontend asks which encoding to convert from)
    stamp: String,        // identifies this exact content, see write_file
}

fn stamp(data: &[u8]) -> String {
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    format!("{:x}", h.finish())
}

#[tauri::command]
fn read_file(path: String) -> Result<Source, String> {
    let data = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Source { stamp: stamp(&data), text: String::from_utf8(data).ok() })
}

/// Raw bytes (the PDF) go to the frontend as an ArrayBuffer, not a JSON array.
#[tauri::command]
fn read_bytes(path: String) -> Result<Response, String> {
    fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// Save and return the new stamp. With `expected` (the stamp from the last read or write),
/// fails with "conflict" if another program changed the file since.
#[tauri::command]
fn write_file(path: String, contents: String, expected: Option<String>) -> Result<String, String> {
    if let (Some(want), Ok(now)) = (expected, fs::read(&path)) {
        if stamp(&now) != want {
            return Err("conflict".into());
        }
    }
    atomic_write(Path::new(&path), contents.as_bytes()).map_err(|e| e.to_string())?;
    Ok(stamp(contents.as_bytes()))
}

/// Write to a sibling temp file, fsync, then rename over the target.
/// A crash mid-save leaves either the old file or the new one, never half of each.
/// Symlinks are followed and the file keeps its permissions.
fn atomic_write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let real = path.canonicalize();
    let path = real.as_deref().unwrap_or(path); // new file: nothing to resolve
    let perms = fs::metadata(path).ok().map(|m| m.permissions());
    if perms.as_ref().is_some_and(|p| p.readonly()) {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "file is read-only"));
    }
    let mut name = path.file_name().ok_or(std::io::ErrorKind::InvalidInput)?.to_os_string();
    name.push(".midad~");
    let tmp = path.with_file_name(name);
    let mut f = fs::File::create(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    if let Some(p) = perms {
        fs::set_permissions(&tmp, p)?;
    }
    fs::rename(&tmp, path)
}

#[derive(Serialize)]
struct Project {
    files: Vec<String>,   // relative paths, sorted
    root: Option<String>, // main document, see find_root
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
    let root = find_root(dir, &files);
    Ok(Project { files, root })
}

/// The document to build: the one closest to the top folder; there, main.tex wins,
/// then the one edited last (templates and old drafts often sit next to the real paper).
fn find_root(dir: &Path, files: &[String]) -> Option<String> {
    files
        .iter()
        .filter(|f| f.ends_with(".tex"))
        .filter(|f| {
            fs::read(dir.join(f)).is_ok_and(|t| {
                String::from_utf8_lossy(&t).lines().any(|l| l.split('%').next().unwrap_or("").contains("\\documentclass"))
            })
        })
        .min_by_key(|f| {
            let edited = fs::metadata(dir.join(f)).and_then(|m| m.modified()).ok();
            (f.matches('/').count(), !(*f == "main.tex" || f.ends_with("/main.tex")), std::cmp::Reverse(edited))
        })
        .cloned()
}

/// Extract a zipped project next to the zip, like Finder does, and return the new folder.
/// Never touches an existing folder: "paper", then "paper 2", ...
#[tauri::command]
async fn unzip(path: String) -> Result<String, String> {
    let zip = Path::new(&path);
    let parent = zip.parent().ok_or("not a file")?;
    let name = zip.file_stem().ok_or("not a file")?.to_string_lossy().into_owned();
    let tmp = parent.join(format!(".{name}.midad-tmp"));
    fs::create_dir(&tmp).map_err(|e| format!("can't extract into {}: {e}", parent.display()))?;
    let result = extract(zip, &tmp, parent, &name).await;
    let _ = fs::remove_dir_all(&tmp); // ours: create_dir fails if it already existed
    result.map(|p| p.to_string_lossy().into_owned())
}

async fn extract(zip: &Path, tmp: &Path, parent: &Path, name: &str) -> Result<PathBuf, String> {
    // ponytail: macOS's own extractor (handles Arabic names); Midad only ships for macOS so far.
    let out = Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(zip).arg(tmp).output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("not a readable zip file: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let _ = fs::remove_dir_all(tmp.join("__MACOSX"));
    drop_links(tmp).map_err(|e| e.to_string())?;
    let entries: Vec<_> = fs::read_dir(tmp).map_err(|e| e.to_string())?.flatten().filter(|e| e.file_name() != ".DS_Store").collect();
    // A zip holding one folder becomes that folder, not a folder in a folder.
    let from = match entries.as_slice() {
        [] => return Err("the zip file is empty".into()),
        [one] if one.path().is_dir() => one.path(),
        _ => tmp.to_path_buf(),
    };
    let dest = (1..)
        .map(|n| parent.join(if n == 1 { name.to_string() } else { format!("{name} {n}") }))
        .find(|d| fs::symlink_metadata(d).is_err())
        .unwrap();
    fs::rename(&from, &dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

/// Links in a zip could point Midad at files outside the project, so they are dropped.
fn drop_links(dir: &Path) -> std::io::Result<()> {
    for e in fs::read_dir(dir)?.flatten() {
        let kind = e.file_type()?;
        if kind.is_symlink() {
            fs::remove_file(e.path())?;
        } else if kind.is_dir() {
            drop_links(&e.path())?;
        }
    }
    Ok(())
}

/// Files handed to Midad by Finder or the command line, until the frontend asks for them.
#[derive(Default)]
struct Opened(Mutex<Option<String>>);

#[tauri::command]
fn take_opened(opened: State<'_, Opened>) -> Option<String> {
    opened.0.lock().unwrap().take()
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
            let _ = collect(base, &path, out); // an unreadable subfolder doesn't hide the rest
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

/// A bundled helper with a usable PATH, so it finds its own helpers (biber, latexindent)
/// even when Midad was opened from Finder.
pub fn command(name: &str) -> Command {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs = std::env::split_paths(&path)
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/Library/TeX/texbin"].map(PathBuf::from));
    let mut c = Command::new(tool(name));
    if let Ok(p) = std::env::join_paths(dirs) {
        c.env("PATH", p);
    }
    c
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

/// Files that make Tectonic accept what Overleaf accepts, see each file's header.
const TEXMF: &[(&str, &str)] = &[
    ("graphics.cfg", include_str!("../texmf/graphics.cfg")),
    ("llncs.cls", include_str!("../texmf/llncs.cls")), // Tectonic's copy predates `credits`
    // Times, Helvetica, Courier, Palatino, New Century Schoolbook, Bookman (IEEEtran needs these)
    ("tuptm.fd", include_str!("../texmf/tuptm.fd")),
    ("tuphv.fd", include_str!("../texmf/tuphv.fd")),
    ("tupcr.fd", include_str!("../texmf/tupcr.fd")),
    ("tuppl.fd", include_str!("../texmf/tuppl.fd")),
    ("tupnc.fd", include_str!("../texmf/tupnc.fd")),
    ("tupbk.fd", include_str!("../texmf/tupbk.fd")),
];

fn write_texmf(cache: &Path) -> std::io::Result<PathBuf> {
    let dir = cache.join("texmf");
    fs::create_dir_all(&dir)?;
    for (name, text) in TEXMF {
        let file = dir.join(name);
        if fs::read(&file).ok().as_deref() != Some(text.as_bytes()) {
            atomic_write(&file, text.as_bytes())?;
        }
    }
    Ok(dir)
}

/// Where the PDF goes: next to the source, unless a PDF from another program is already there
/// (say, the one you submitted). That one is kept and Midad's goes to its cache folder.
// ponytail: "ours" = has a .synctex.gz beside it; other tools can write one too.
fn output_dir(tex: &Path, cache: &Path) -> std::io::Result<PathBuf> {
    if !tex.with_extension("pdf").exists() || tex.with_extension("synctex.gz").exists() {
        return Ok(tex.parent().unwrap_or(Path::new(".")).to_path_buf());
    }
    let dir = cache.join("build").join(stamp(tex.as_os_str().as_encoded_bytes()));
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Compile `path` with Tectonic (PDF + SyncTeX, see output_dir). Like Overleaf, TeX errors
/// are reported but don't stop the PDF.
/// Returns Err("cancelled") if a newer build replaced this one.
// ponytail: Tectonic only; add latexmk when TeX Live support lands.
#[tauri::command]
async fn build(path: String, app: tauri::AppHandle, builds: State<'_, Builds>) -> Result<Build, String> {
    let (cancel, cancelled) = oneshot::channel();
    if let Some(old) = builds.0.lock().unwrap().replace(cancel) {
        let _ = old.send(());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let texmf = write_texmf(&cache).map_err(|e| e.to_string())?;
    let out_dir = output_dir(Path::new(&path), &cache).map_err(|e| e.to_string())?;

    let start = Instant::now();
    let child = command("tectonic")
        .args(["--synctex", "--chatter", "minimal", "--print"]) // --print: undefined \ref/\cite warnings
        .args(["-Z", "continue-on-errors", "-Z"])
        .arg(format!("search-path={}", texmf.display()))
        .arg("--outdir")
        .arg(&out_dir)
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
                pdf: out_dir.join(Path::new(&path).file_name().unwrap_or_default()).with_extension("pdf").to_string_lossy().into_owned(),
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Builds::default())
        .manage(SyncCache::default())
        .manage(Opened(Mutex::new(
            std::env::args_os().nth(1).and_then(|a| Path::new(&a).canonicalize().ok()).map(|p| p.to_string_lossy().into_owned()),
        )))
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
            menu::build(app.handle(), &plugins.commands())?;
            app.manage(plugins);
            Ok(())
        })
        .on_menu_event(|app, e| menu::on_event(app, e.id().as_ref()))
        .invoke_handler(tauri::generate_handler![
            read_file,
            open_project,
            unzip,
            take_opened,
            read_bytes,
            write_file,
            build,
            synctex_edit,
            synctex_view,
            lsp::lsp_send,
            plugin_info,
            plugin_emit,
            plugin_run,
            menu::show_pdf
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // Finder: "Open With", double-click, or a drop on the Dock icon.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                if let Some(p) = urls.iter().find_map(|u| u.to_file_path().ok()) {
                    *app.state::<Opened>().0.lock().unwrap() = Some(p.to_string_lossy().into_owned());
                    let _ = app.emit("opened", ());
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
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
    fn root_is_the_top_main_or_the_last_edited() {
        let dir = std::env::temp_dir().join(format!("midad-root-{}", std::process::id()));
        fs::create_dir_all(dir.join("old")).unwrap();
        let write = |f: &str, text: &str, age: u64| {
            fs::write(dir.join(f), text).unwrap();
            let t = SystemTime::now() - std::time::Duration::from_secs(age);
            fs::File::options().write(true).open(dir.join(f)).unwrap().set_modified(t).unwrap();
        };
        let root = || open_project(dir.to_string_lossy().into()).unwrap().root;
        write("part.tex", "% \\documentclass{article}", 0);
        assert_eq!(root(), None);
        write("old/main.tex", "\\documentclass{article}", 0);
        assert_eq!(root().as_deref(), Some("old/main.tex"));
        write("A template.tex", "\\documentclass{article}", 900);
        write("paper.tex", "\n  \\documentclass{article}", 60);
        assert_eq!(root().as_deref(), Some("paper.tex"));
        write("main.tex", "\\documentclass{article}", 9000);
        assert_eq!(root().as_deref(), Some("main.tex"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn foreign_pdf_is_not_overwritten() {
        let dir = std::env::temp_dir().join(format!("midad-out-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (tex, cache) = (dir.join("main.tex"), dir.join("cache"));
        assert_eq!(output_dir(&tex, &cache).unwrap(), dir); // nothing there yet
        fs::write(dir.join("main.pdf"), "submitted").unwrap();
        assert!(output_dir(&tex, &cache).unwrap().starts_with(&cache));
        fs::write(dir.join("main.synctex.gz"), "").unwrap(); // Midad's own output
        assert_eq!(output_dir(&tex, &cache).unwrap(), dir);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn unzips_like_finder() {
        let dir = std::env::temp_dir().join(format!("midad-zip-{}", std::process::id()));
        fs::create_dir_all(dir.join("src/ورقة")).unwrap();
        fs::write(dir.join("src/ورقة/main.tex"), "x").unwrap();
        std::os::unix::fs::symlink("/etc/hosts", dir.join("src/ورقة/link.tex")).unwrap();
        let zip = |from: &str, keep: bool, to: &str| {
            let mut c = std::process::Command::new("/usr/bin/ditto");
            c.args(["-c", "-k"]).args(keep.then_some("--keepParent")).arg(dir.join(from)).arg(dir.join(to));
            assert!(c.status().unwrap().success());
            dir.join(to).to_string_lossy().into_owned()
        };
        let nested = zip("src/ورقة", true, "paper.zip"); // one folder inside
        let flat = zip("src/ورقة", false, "flat.zip"); // files at the top, like Overleaf
        assert_eq!(unzip(nested.clone()).await.unwrap(), dir.join("paper").to_string_lossy());
        assert!(dir.join("paper/main.tex").is_file());
        assert!(fs::symlink_metadata(dir.join("paper/link.tex")).is_err());
        assert_eq!(unzip(nested).await.unwrap(), dir.join("paper 2").to_string_lossy());
        assert_eq!(unzip(flat).await.unwrap(), dir.join("flat").to_string_lossy());
        assert!(dir.join("flat/main.tex").is_file());
        fs::write(dir.join("bad.zip"), "nope").unwrap();
        assert!(unzip(dir.join("bad.zip").to_string_lossy().into()).await.is_err());
        assert!(!dir.join(".bad.midad-tmp").exists() && !dir.join("bad").exists());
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

    #[test]
    fn write_file_refuses_to_overwrite_outside_changes() {
        let dir = std::env::temp_dir().join(format!("midad-conflict-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("doc.tex").to_string_lossy().into_owned();
        let save = |text: &str, expected: Option<String>| write_file(path.clone(), text.into(), expected);

        let first = save("one", None).unwrap();
        assert_eq!(read_file(path.clone()).unwrap().stamp, first);
        fs::write(&path, "from git").unwrap();
        assert_eq!(save("two", Some(first.clone())), Err("conflict".into()));
        assert_eq!(fs::read_to_string(&path).unwrap(), "from git");
        save("two", None).unwrap(); // the user chose to overwrite
        fs::remove_file(&path).unwrap();
        save("three", Some(first)).unwrap(); // deleted outside: saving brings it back

        fs::write(&path, b"caf\xe9").unwrap();
        assert!(read_file(path.clone()).unwrap().text.is_none());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn saving_keeps_permissions_and_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("midad-perm-{}", std::process::id()));
        fs::create_dir_all(dir.join("locked")).unwrap();
        let (file, link) = (dir.join("a.tex"), dir.join("link.tex"));
        fs::write(&file, "old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&file, &link).unwrap();

        atomic_write(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);

        fs::set_permissions(&file, fs::Permissions::from_mode(0o400)).unwrap();
        assert!(atomic_write(&file, b"x").is_err());

        fs::set_permissions(dir.join("locked"), fs::Permissions::from_mode(0)).unwrap();
        let files = open_project(dir.to_string_lossy().into()).unwrap().files;
        fs::set_permissions(dir.join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(files, ["a.tex", "link.tex"]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
