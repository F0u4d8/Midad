mod changes;
mod figures;
mod github;
mod lsp;
mod mac;
mod menu;
mod plugins;
mod synctex;
mod sys;
mod tex;
mod word;

use serde::Serialize;
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};
use synctex::{Spot, Synctex};
use tauri::{
    ipc::Response,
    Emitter, Manager, State,
};
use tokio::process::Command;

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

const PROJECT_EXTS: &[&str] = &["tex", "bib", "sty", "cls", "bst", "png", "jpg", "jpeg", "gif", "svg", "eps", "pdf"];
// ponytail: cap for accidental huge folders (e.g. opening $HOME); raise if real projects hit it.
const MAX_FILES: usize = 2000;

#[tauri::command]
fn open_project(dir: String) -> Result<Project, String> {
    let dir = &Path::new(&dir).join(""); // on Windows "E:" alone isn't the drive's top folder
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
    result.map(|p| sys::text(&p))
}

async fn extract(zip: &Path, tmp: &Path, parent: &Path, name: &str) -> Result<PathBuf, String> {
    sys::unpack(zip, tmp).await.map_err(|e| format!("not a readable zip file: {e}"))?;
    let _ = fs::remove_dir_all(tmp.join("__MACOSX"));
    drop_links(tmp).map_err(|e| e.to_string())?;
    let entries: Vec<_> = fs::read_dir(tmp).map_err(|e| e.to_string())?.flatten().filter(|e| e.file_name() != ".DS_Store").collect();
    // A zip holding one folder becomes that folder, not a folder in a folder.
    let from = match entries.as_slice() {
        [] => return Err("the zip file is empty".into()),
        [one] if one.path().is_dir() => one.path(),
        _ => tmp.to_path_buf(),
    };
    let dest = free_name(parent, name);
    fs::rename(&from, &dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

/// A path in `parent` that isn't taken: "paper", then "paper 2", ...
fn free_name(parent: &Path, name: &str) -> PathBuf {
    (1..)
        .map(|n| parent.join(if n == 1 { name.to_string() } else { format!("{name} {n}") }))
        .find(|d| fs::symlink_metadata(d).is_err())
        .unwrap()
}

/// Links in a zip could point Midad at files outside the project, so they are dropped.
/// So is a .git folder: its settings can make git run any program.
fn drop_links(dir: &Path) -> std::io::Result<()> {
    for e in fs::read_dir(dir)?.flatten() {
        let kind = e.file_type()?;
        if kind.is_symlink() {
            fs::remove_file(e.path())?;
        } else if e.file_name().eq_ignore_ascii_case(".git") {
            if kind.is_dir() { fs::remove_dir_all(e.path())? } else { fs::remove_file(e.path())? }
        } else if kind.is_dir() {
            drop_links(&e.path())?;
        }
    }
    Ok(())
}

/// Text that isn't in a file yet (untitled, autosave off, failed save), kept in case Midad dies.
/// None removes it.
#[tauri::command]
fn write_draft(draft: Option<String>, app: tauri::AppHandle) -> Result<(), String> {
    let file = draft_file(&app)?;
    match draft {
        Some(d) => atomic_write(&file, d.as_bytes()).map_err(|e| e.to_string()),
        None if file.exists() => fs::remove_file(file).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
fn read_draft(app: tauri::AppHandle) -> Option<String> {
    fs::read_to_string(draft_file(&app).ok()?).ok()
}

fn draft_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("draft.json"))
}

/// New empty file, with any missing folders. Never replaces one.
#[tauri::command]
fn create_file(path: String) -> Result<(), String> {
    let path = Path::new(&path);
    fs::create_dir_all(path.parent().ok_or("not a file name")?).map_err(|e| e.to_string())?;
    match fs::File::create_new(path) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err("a file with that name already exists".into()),
        r => r.map(|_| ()).map_err(|e| e.to_string()),
    }
}

/// Rename a file or folder. Never replaces another one.
#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    // The same file under both names: only upper/lower case differs.
    #[cfg(unix)]
    let same = {
        use std::os::unix::fs::MetadataExt;
        let id = |p: &str| fs::symlink_metadata(p).ok().map(|m| (m.dev(), m.ino()));
        id(&to) == id(&from)
    };
    #[cfg(windows)]
    let same = to.to_lowercase() == from.to_lowercase();
    if fs::symlink_metadata(&to).is_ok() && !same {
        return Err("a file with that name already exists".into());
    }
    fs::rename(from, to).map_err(|e| e.to_string())
}

/// BibTeX entry for a DOI, from doi.org.
#[tauri::command]
async fn fetch_bibtex(doi: String) -> Result<String, String> {
    let out = sys::curl()
        .args(["-sSLfg", "--proto", "=https", "--max-time", "20", "--max-filesize", "1000000"])
        .args(["-H", "Accept: application/x-bibtex", "--"])
        .arg(format!("https://doi.org/{}", encode(&doi, "/")))
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    Err(curl_error("doi.org", out.status.code(), &String::from_utf8_lossy(&out.stderr)))
}

/// Papers matching a title or author, as the service's own JSON. Crossref misses arXiv papers and
/// OpenAlex doesn't match author names, so the frontend asks both.
#[tauri::command]
async fn search_papers(query: String, crossref: bool) -> Result<String, String> {
    let (name, url, param) = match crossref {
        true => ("Crossref", "https://api.crossref.org/works?rows=8&select=DOI,title,author,issued,container-title,type", "query.bibliographic"),
        false => ("OpenAlex", "https://api.openalex.org/works?per-page=8&select=doi,display_name,publication_year,authorships,primary_location", "search"),
    };
    ask(name, url, &format!("{param}={query}")).await
}

/// Crossref's records of these DOIs, with retractions (from Retraction Watch) and published versions.
#[tauri::command]
async fn lookup_dois(dois: Vec<String>) -> Result<String, String> {
    let filter = dois.iter().map(|d| format!("doi:{d}")).collect::<Vec<_>>().join(",");
    ask("Crossref", "https://api.crossref.org/works?rows=100&select=DOI,title,updated-by,relation", &format!("filter={filter}")).await
}

/// arXiv's records of these papers (an Atom feed); authors add the DOI once a paper is published.
#[tauri::command]
async fn lookup_arxiv(ids: Vec<String>) -> Result<String, String> {
    ask("arXiv", "https://export.arxiv.org/api/query?max_results=100", &format!("id_list={}", ids.join(","))).await
}

/// GET `url` with one more parameter (`name=value`, encoded here).
async fn ask(name: &str, url: &str, param: &str) -> Result<String, String> {
    let (key, value) = param.split_once('=').unwrap_or((param, ""));
    let out = sys::curl()
        .args(["-sSLfg", "--proto", "=https", "--max-time", "20", "--max-filesize", "5000000"])
        .arg(format!("{url}&{key}={}", encode(value, "")))
        .output()
        .await
        .map_err(|e| e.to_string())?;
    match out.status.success() {
        true => Ok(String::from_utf8_lossy(&out.stdout).into_owned()),
        false => Err(curl_error(name, out.status.code(), &String::from_utf8_lossy(&out.stderr))),
    }
}

/// Items of the user's Zotero library matching a title, author or year, as Zotero's JSON with a
/// BibTeX entry each. None if Zotero isn't running; "blocked" if its settings don't allow this.
// ponytail: "My Library" only; ask /groups too if people want their group libraries.
#[tauri::command]
async fn search_zotero(query: String) -> Result<Option<String>, String> {
    zotero(&query, 23119).await
}

async fn zotero(query: &str, port: u16) -> Result<Option<String>, String> {
    let out = sys::curl()
        // It answers in milliseconds, but never answers a request that came while it was starting: ask again.
        .args(["-sSfg", "--noproxy", "*", "--proto", "=http", "--max-time", "4", "--retry", "1"])
        .arg(format!("http://127.0.0.1:{port}/api/users/0/items/top?limit=10&include=data,bibtex&q={}", encode(query, "")))
        .output()
        .await
        .map_err(|e| e.to_string())?;
    match out.status.code() {
        Some(0) => Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned())),
        Some(7) => Ok(None),
        code => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            Err(if stderr.contains("error: 403") { "blocked".into() } else { curl_error("Zotero", code, &stderr) })
        }
    }
}

fn curl_error(site: &str, code: Option<i32>, stderr: &str) -> String {
    match code {
        _ if stderr.contains("error: 404") => format!("{site} doesn't know this DOI"), // exit code 22 or 56
        Some(6 | 7) => "no internet connection".into(),
        Some(28) => format!("{site} took too long to answer"),
        _ => stderr.trim().into(),
    }
}

/// Percent-encode for a URL, except the characters in `keep`. (Windows's curl can't: it garbles Arabic arguments.)
fn encode(text: &str, keep: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'-' | b'_' | b'~' => out.push(b as char),
            _ if keep.as_bytes().contains(&b) => out.push(b as char),
            _ => out += &format!("%{b:02X}"),
        }
    }
    out
}

/// Files handed to Midad by Finder or the command line, until the frontend asks for them.
#[derive(Default)]
struct Opened(Mutex<Option<String>>);

#[tauri::command]
fn take_opened(opened: State<'_, Opened>) -> Option<String> {
    opened.0.lock().unwrap().take()
}

/// LaTeX sources and images under `dir`, skipping hidden folders (.git, ...).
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
        } else if path.extension().is_some_and(|e| PROJECT_EXTS.iter().any(|x| e.eq_ignore_ascii_case(x)))
            && !(path.extension().is_some_and(|e| e == "pdf") && path.with_extension("tex").exists()) // a built document
        {
            out.push(sys::text(path.strip_prefix(base).unwrap()));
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
    #[cfg(test)] // tests run from another folder: use the fetched binaries
    let beside = beside.filter(|p| p.is_file()).or_else(|| {
        let dir = fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/binaries")).ok()?;
        dir.flatten().map(|e| e.path()).find(|p| {
            p.extension().is_none_or(|e| e != "sha256") && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(&format!("{name}-{}", std::env::consts::ARCH)))
        })
    });
    beside
        .into_iter()
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(|d| Path::new(d).join(&file)))
        .find(|p| p.is_file())
        .unwrap_or_else(|| file.into())
}

pub fn path_dirs() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/Library/TeX/texbin"].map(PathBuf::from))
        .collect()
}

/// A bundled helper with a usable PATH, so it finds its own helpers (biber, latexindent)
/// even when Midad was opened from Finder.
pub fn command(name: &str) -> Command {
    let mut c = sys::program(tool(name));
    if let Ok(p) = std::env::join_paths(path_dirs()) {
        c.env("PATH", p);
    }
    c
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
        file: sys::text(&file.canonicalize().unwrap_or(file)),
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
    let builder = tauri::Builder::default();
    // Windows starts Midad again for every file opened from File Explorer: hand the file to the open window.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        if let Some(p) = args.get(1).and_then(|a| Path::new(&cwd).join(a).canonicalize().ok()) {
            *app.state::<Opened>().0.lock().unwrap() = Some(sys::text(&p));
            let _ = app.emit("opened", ());
        }
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(tex::Builds::default())
        .manage(SyncCache::default())
        .manage(Opened(Mutex::new(
            std::env::args_os().nth(1).and_then(|a| Path::new(&a).canonicalize().ok()).map(|p| sys::text(&p)),
        )))
        .manage(lsp::Lsp::default())
        .manage(github::Login::default())
        .setup(|app| {
            if let Ok(d) = app.path().app_data_dir() {
                let _ = github::DATA_DIR.set(d);
            }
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
            write_draft,
            read_draft,
            create_file,
            rename_path,
            fetch_bibtex,
            search_papers,
            search_zotero,
            lookup_dois,
            lookup_arxiv,
            figures::paste_image,
            figures::add_image,
            changes::latexdiff_ready,
            changes::latexdiff_install,
            changes::paper_versions,
            changes::build_changes,
            github::github_ready,
            github::github_install,
            github::github_user,
            github::github_login,
            github::github_cancel_login,
            github::github_logout,
            github::github_preview,
            github::github_publish,
            github::github_sync,
            github::github_invite,
            github::github_clone,
            github::github_open,
            mac::trash,
            mac::spell_check,
            mac::spell_guesses,
            mac::spell_learn,
            tex::build,
            tex::has_texlive,
            tex::prepare_export,
            tex::finish_export,
            tex::copy_pdf,
            word::pandoc_ready,
            word::pandoc_install,
            word::export_word,
            menu::set_recent,
            menu::menu_key,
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
        for f in ["fig.PNG", "paper.pdf", "notes.txt"] {
            fs::write(dir.join(f), "").unwrap();
        }
        fs::write(dir.join(".git/x.tex"), "").unwrap();

        let p = open_project(dir.to_string_lossy().into()).unwrap();
        assert_eq!(p.files, ["chapters/one.tex", "fig.PNG", "paper.tex", "refs.bib"]);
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

    #[tokio::test]
    async fn unzips_like_finder() {
        let dir = std::env::temp_dir().join(format!("midad-zip-{}", std::process::id()));
        fs::create_dir_all(dir.join("src/ورقة")).unwrap();
        fs::write(dir.join("src/ورقة/main.tex"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", dir.join("src/ورقة/link.tex")).unwrap();
        fs::create_dir_all(dir.join("src/ورقة/.git")).unwrap();
        fs::write(dir.join("src/ورقة/.git/config"), "[core]\nfsmonitor = evil").unwrap();
        let zip = async |from: &str, to: &str| {
            sys::pack(&dir.join(from), &dir.join(to)).await.unwrap();
            sys::text(&dir.join(to))
        };
        let nested = zip("src", "paper.zip").await; // one folder inside
        let flat = zip("src/ورقة", "flat.zip").await; // files at the top, like Overleaf
        assert_eq!(unzip(nested.clone()).await.unwrap(), sys::text(&dir.join("paper")));
        assert!(dir.join("paper/main.tex").is_file());
        assert!(fs::symlink_metadata(dir.join("paper/link.tex")).is_err());
        assert!(!dir.join("paper/.git").exists());
        assert_eq!(unzip(nested).await.unwrap(), sys::text(&dir.join("paper 2")));
        assert_eq!(unzip(flat).await.unwrap(), sys::text(&dir.join("flat")));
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

    #[test]
    fn creating_and_renaming_never_replace() {
        let dir = std::env::temp_dir().join(format!("midad-files-{}", std::process::id()));
        let at = |f: &str| dir.join(f).to_string_lossy().into_owned();
        create_file(at("new/a.tex")).unwrap();
        fs::write(at("new/a.tex"), "text").unwrap();
        create_file(at("b.tex")).unwrap();
        assert!(create_file(at("new/a.tex")).is_err());
        assert!(rename_path(at("b.tex"), at("new/a.tex")).is_err());
        assert_eq!(fs::read_to_string(at("new/a.tex")).unwrap(), "text");
        rename_path(at("new"), at("chapters")).unwrap();
        rename_path(at("b.tex"), at("B.tex")).unwrap(); // only the case changes
        assert!(open_project(at("")).unwrap().files.contains(&"B.tex".to_string()));
        assert_eq!(fs::read_to_string(at("chapters/a.tex")).unwrap(), "text");
        fs::remove_dir_all(&dir).unwrap();
        assert!(curl_error("doi.org", Some(56), "curl: (56) The requested URL returned error: 404").contains("doesn't know"));
        assert_eq!(encode("10.1/a<b>(c);d", "/"), "10.1/a%3Cb%3E%28c%29%3Bd");
    }

    #[tokio::test]
    async fn zotero_closed_or_blocked() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let answer = std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let mut buf = [0; 4096];
            let n = s.read(&mut buf).unwrap();
            s.write_all(b"HTTP/1.0 403 Forbidden\r\n\r\nLocal API is not enabled").unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        assert_eq!(zotero("a&b محمد", port).await, Err("blocked".into()));
        assert!(answer.join().unwrap().starts_with("GET /api/users/0/items/top?limit=10&include=data,bibtex&q=a%26b"));
        assert_eq!(zotero("x", port).await, Ok(None)); // nothing listens there any more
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
