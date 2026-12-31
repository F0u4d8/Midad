//! Running TeX: the bundled Tectonic, or latexmk from an installed TeX Live.

use crate::{atomic_write, path_dirs, stamp};
use serde::Serialize;
use std::{
    fs,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::{Instant, SystemTime},
};
use tauri::{Manager, State};
use tokio::{process::Command, sync::oneshot};

/// Cancels the running build when a new one starts.
#[derive(Default)]
pub struct Builds(Mutex<Option<oneshot::Sender<()>>>);

#[derive(Serialize)]
pub struct Build {
    pub ok: bool,
    pub pdf: String,
    pub log: String,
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

#[tauri::command]
pub fn has_texlive() -> bool {
    path_dirs().iter().any(|d| d.join("latexmk").is_file())
}

/// latexmk's option for the TeX program a document needs: `% !TEX program = ...` wins.
fn program(tex: &str) -> &'static str {
    let magic = tex.lines().take(20).find_map(|l| {
        let l = l.trim_start_matches(['%', ' ']).strip_prefix("!TEX ")?;
        let (key, value) = l.split_once('=')?;
        matches!(key.trim(), "program" | "TS-program").then(|| value.trim().to_lowercase())
    });
    let code: String = tex.lines().map(|l| l.split('%').next().unwrap_or("")).collect::<Vec<_>>().join("\n");
    let uses = |names: &[&str]| names.iter().any(|n| code.contains(n));
    match magic.as_deref() {
        Some("xelatex") => "-pdfxe",
        Some("lualatex") => "-pdflua",
        Some("pdflatex") => "-pdf",
        _ if uses(&["{luacode}", "{luatexja", "\\directlua"]) => "-pdflua",
        _ if uses(&["fontspec", "polyglossia", "unicode-math", "{xe", "arabxetex", "\\setmainfont"]) => "-pdfxe",
        _ => "-pdf",
    }
}

pub struct Job<'a> {
    pub tex: &'a Path,
    pub out: &'a Path,
    pub aux: &'a Path,
    pub deps: Option<&'a Path>, // write the list of used files here
    pub texlive: bool,
    pub trusted: bool, // may run programs (\write18, latexmkrc)
}

/// Compile. TeX errors are reported in the log but don't stop the PDF, like on Overleaf.
/// Err("cancelled") once `cancelled` fires.
pub async fn compile(job: Job<'_>, cache: &Path, cancelled: oneshot::Receiver<()>) -> Result<Build, String> {
    let name = job.tex.file_name().ok_or("not a file")?;
    let pdf = job.out.join(name).with_extension("pdf");
    let mut c;
    if job.texlive {
        fs::create_dir_all(job.aux).map_err(|e| e.to_string())?;
        let source = fs::read(job.tex).map_err(|e| e.to_string())?;
        c = crate::command("latexmk");
        c.args(["-g", "-f", "-synctex=1", "-interaction=nonstopmode", "-file-line-error"])
            .arg(program(&String::from_utf8_lossy(&source)))
            .arg(if job.trusted { "-shell-escape" } else { "-norc" }) // a latexmkrc is a program too
            .arg(format!("-auxdir={}", job.aux.display()))
            .arg(format!("-outdir={}", job.out.display()));
        if let Some(d) = job.deps {
            c.arg(format!("-deps-out={}", d.display()));
        }
        c.arg(name).current_dir(job.tex.parent().unwrap_or(Path::new("."))).env("max_print_line", "10000");
        #[cfg(unix)]
        c.process_group(0); // so cancelling reaches the TeX that latexmk started
    } else {
        let texmf = write_texmf(cache).map_err(|e| e.to_string())?;
        c = crate::command("tectonic");
        c.args(["--synctex", "--chatter", "minimal", "--print"]) // --print: undefined \ref/\cite warnings
            .args(["-Z", "continue-on-errors", "-Z"])
            .arg(format!("search-path={}", texmf.display()));
        if let Some(d) = job.deps {
            c.arg("--keep-intermediates").arg("--makefile-rules").arg(d);
        }
        c.arg("--outdir").arg(job.out).arg(job.tex);
    }
    let (start, started) = (Instant::now(), SystemTime::now());
    let child = c
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true) // dropping the future on cancel kills the process
        .spawn()
        .map_err(|e| match job.texlive {
            true => format!("could not start latexmk (is TeX Live installed?): {e}"),
            false => format!("could not start tectonic: {e}"),
        })?;
    let pid = child.id();
    tokio::select! {
        out = child.wait_with_output() => {
            let out = out.map_err(|e| e.to_string())?;
            let log = String::from_utf8_lossy(&out.stderr).into_owned() + &String::from_utf8_lossy(&out.stdout);
            // latexmk reports failure after any TeX error, even when it made the PDF.
            let fresh = || fs::metadata(&pdf).and_then(|m| m.modified()).is_ok_and(|t| t + std::time::Duration::from_secs(1) >= started);
            Ok(Build {
                ok: out.status.success() || (job.texlive && fresh()),
                pdf: pdf.to_string_lossy().into_owned(),
                log,
                ms: start.elapsed().as_millis(),
            })
        }
        _ = cancelled => {
            if let (true, Some(pid)) = (job.texlive, pid) {
                let _ = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{pid}")]).status().await;
            }
            Err("cancelled".into())
        }
    }
}

/// Build the PDF (see output_dir for where it goes), replacing a build still running.
#[tauri::command]
pub async fn build(path: String, texlive: bool, trusted: bool, app: tauri::AppHandle, builds: State<'_, Builds>) -> Result<Build, String> {
    let (cancel, cancelled) = oneshot::channel();
    if let Some(old) = builds.0.lock().unwrap().replace(cancel) {
        let _ = old.send(());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let tex = Path::new(&path);
    let out = output_dir(tex, &cache).map_err(|e| e.to_string())?;
    let aux = cache.join("aux").join(stamp(path.as_bytes()));
    compile(Job { tex, out: &out, aux: &aux, deps: None, texlive, trusted }, &cache, cancelled).await
}

#[derive(Serialize)]
pub struct Export {
    ok: bool,
    pdf: String,
    log: String,
    files: Vec<String>,   // copied, relative to the zip's top
    pub outside: Vec<String>, // used, but outside the project folder: not copied
    #[serde(skip)]
    pub main: PathBuf, // the copied main document
}

/// Copy exactly the files the document uses into a staging folder. `finish_export` zips it.
#[tauri::command]
pub async fn prepare_export(path: String, project: Option<String>, texlive: bool, trusted: bool, app: tauri::AppHandle) -> Result<Export, String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    export(Path::new(&path), project.as_deref().map(Path::new), texlive, trusted, &cache).await
}

pub async fn export(tex: &Path, project: Option<&Path>, texlive: bool, trusted: bool, cache: &Path) -> Result<Export, String> {
    let err = |e: std::io::Error| e.to_string();
    let work = cache.join("export"); // Midad's own folder, emptied each time
    if work.exists() {
        fs::remove_dir_all(&work).map_err(err)?;
    }
    let (out, stage, rules) = (work.join("out"), work.join("stage"), work.join("deps.mk"));
    fs::create_dir_all(&out).map_err(err)?;
    fs::create_dir_all(&stage).map_err(err)?;
    let (_keep, never) = oneshot::channel();
    let b = compile(Job { tex, out: &out, aux: &out, deps: Some(&rules), texlive, trusted }, cache, never).await?;

    let dir = tex.parent().ok_or("not a file")?;
    let mut used = vec![tex.to_path_buf()];
    for d in parse_deps(&fs::read_to_string(&rules).unwrap_or_default()) {
        // Tectonic names project files as if they were in the output folder.
        let rel = Path::new(&d).strip_prefix(&out).unwrap_or(Path::new(&d)).to_path_buf();
        let file = normalize(&dir.join(rel));
        if file.is_file() && !file.starts_with(&work) && !used.contains(&file) {
            used.push(file);
        }
    }
    // The zip's top folder is the document's, unless it uses files from elsewhere in the project.
    let base = match project {
        Some(p) if dir.starts_with(p) && used.iter().any(|f| !f.starts_with(dir) && f.starts_with(p)) => p,
        _ => dir,
    };
    let (mut files, mut outside) = (Vec::new(), Vec::new());
    let system = ["/Library/TeX", "/usr/local/texlive", "/System", "/Library/Fonts"];
    for f in &used {
        if let Ok(rel) = f.strip_prefix(base) {
            let to = stage.join(rel);
            fs::create_dir_all(to.parent().unwrap()).map_err(err)?;
            fs::copy(f, &to).map_err(err)?;
            files.push(rel.to_string_lossy().into_owned());
        } else if f.extension().is_none_or(|e| e != "cnf") && !system.iter().any(|s| f.starts_with(s)) && !f.components().any(|c| c.as_os_str() == "texmf-dist" || c.as_os_str() == "texmf-var") {
            outside.push(f.to_string_lossy().into_owned());
        }
    }
    // arXiv and many journals want the finished bibliography, not just the .bib file.
    let bbl = tex.with_extension("bbl");
    let made = out.join(bbl.file_name().unwrap());
    let to = stage.join(bbl.strip_prefix(base).map_err(|e| e.to_string())?);
    if !to.exists() && fs::metadata(&made).is_ok_and(|m| m.len() > 0) {
        fs::copy(&made, &to).map_err(err)?;
        files.push(to.strip_prefix(&stage).unwrap().to_string_lossy().into_owned());
    }
    files.sort();
    let main = stage.join(tex.strip_prefix(base).map_err(|e| e.to_string())?);
    Ok(Export { ok: b.ok, pdf: b.pdf, log: b.log, files, outside, main })
}

/// File -> Export as PDF: a copy of the built PDF where the user wants it.
#[tauri::command]
pub fn copy_pdf(from: String, to: String) -> Result<(), String> {
    let same = fs::canonicalize(&to).is_ok_and(|t| fs::canonicalize(&from).is_ok_and(|f| f == t));
    if same {
        return Ok(()); // copying a file onto itself would empty it
    }
    fs::copy(&from, &to).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn finish_export(target: String, app: tauri::AppHandle) -> Result<(), String> {
    let work = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("export");
    zip_stage(&work, Path::new(&target)).await
}

async fn zip_stage(work: &Path, target: &Path) -> Result<(), String> {
    let zip = work.join("out.zip");
    // ponytail: macOS's own zip tool, like `unzip` in lib.rs.
    let out = Command::new("/usr/bin/ditto").args(["-c", "-k", "--norsrc", "--noextattr", "--noacl"])
        .arg(work.join("stage")).arg(&zip).output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().into());
    }
    fs::copy(&zip, target).map(|_| ()).map_err(|e| e.to_string())
}

/// Prerequisites of a makefile rule: `a.pdf : x.tex \<newline> my\ file.png`.
fn parse_deps(rules: &str) -> Vec<String> {
    let rules: String = rules.lines().filter(|l| !l.starts_with('#')).collect::<Vec<_>>().join("\n").replace("\\\n", " \n ");
    let Some((_, deps)) = rules.split_once(" :").or_else(|| rules.split_once(':')) else { return Vec::new() };
    deps.replace("\\ ", "\0").split_whitespace().map(|d| d.replace('\0', " ")).collect()
}

/// Resolve `.` and `..` by name only, so links inside the project still count as inside.
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => drop(out.pop()),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn exporting_a_pdf_onto_itself_keeps_it() {
        let dir = std::env::temp_dir().join(format!("midad-copy-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let at = |f: &str| dir.join(f).to_string_lossy().into_owned();
        fs::write(at("a.pdf"), "pdf").unwrap();
        copy_pdf(at("a.pdf"), at("a.pdf")).unwrap();
        copy_pdf(at("a.pdf"), at("b.pdf")).unwrap();
        assert_eq!((fs::read(at("a.pdf")).unwrap(), fs::read(at("b.pdf")).unwrap()), (b"pdf".to_vec(), b"pdf".to_vec()));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn picks_the_program() {
        assert_eq!(program("\\documentclass{article}\n% \\usepackage{fontspec}"), "-pdf");
        assert_eq!(program("\\usepackage{polyglossia}"), "-pdfxe");
        assert_eq!(program("% !TEX program = lualatex\n\\usepackage{fontspec}"), "-pdflua");
        assert_eq!(program("%!TEX TS-program = pdflatex\n"), "-pdf");
    }

    #[test]
    fn reads_dependency_rules() {
        assert_eq!(parse_deps("out/a.pdf out/a.aux : a.tex \\\n  out/my\\ fig.png \\\n  ../b.tex\n"), ["a.tex", "out/my fig.png", "../b.tex"]);
        assert_eq!(parse_deps("#===\n/x/a.pdf :\\\n    a.tex\\\n    refs.bib\n#===End"), ["a.tex", "refs.bib"]);
        assert_eq!(normalize(Path::new("/p/paper/../figs/./a.png")), Path::new("/p/figs/a.png"));
    }

    /// Exports a small project with the real engine; `texlive` needs latexmk on the PATH.
    async fn export_project(texlive: bool) {
        let dir = std::env::temp_dir().join(format!("midad-export-{texlive}-{}", std::process::id()));
        let project = dir.join("my paper");
        let write = |f: &str, text: &str| {
            let p = project.join(f);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        };
        write("src/main.tex", "\\documentclass{article}\\usepackage{my}\\begin{document}\\input{ch/one}\\input{../shared/note}\\input{../../secret}\\nosuch\n\\cite{k}\\cite{gone}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}");
        write("src/my.sty", "\\ProvidesPackage{my}");
        write("src/ch/one.tex", "one");
        write("src/ch/unused.tex", "unused");
        write("src/refs.bib", "@book{k,title={T},author={A B},publisher={P},year=2000}");
        write("shared/note.tex", "note");
        write("../secret.tex", "outside");
        let cache = dir.join("cache");
        let e = export(&project.join("src/main.tex"), Some(&project), texlive, false, &cache).await.unwrap();
        assert!(e.ok, "{}", e.log);
        assert!(e.log.contains("main.tex:1: Undefined control sequence") && e.log.contains("`gone'"), "{}", e.log);
        assert_eq!(e.files, ["shared/note.tex", "src/ch/one.tex", "src/main.bbl", "src/main.tex", "src/my.sty", "src/refs.bib"], "{}", fs::read_to_string(cache.join("export/deps.mk")).unwrap());
        assert_eq!(e.outside, [dir.join("secret.tex").to_string_lossy()]);
        zip_stage(&cache.join("export"), &dir.join("out.zip")).await.unwrap();
        let list = std::process::Command::new("/usr/bin/unzip").arg("-Z1").arg(dir.join("out.zip")).output().unwrap();
        let list = String::from_utf8_lossy(&list.stdout).into_owned();
        assert!(list.contains("src/ch/one.tex") && !list.contains("unused") && !list.contains("__MACOSX"), "{list}");

        if texlive {
            // A normal build keeps the source folder clean, and cancelling stops TeX itself.
            let (src, aux) = (project.join("src"), dir.join("aux"));
            let tex = src.join("main.tex");
            let job = || Job { tex: &tex, out: &src, aux: &aux, deps: None, texlive, trusted: false };
            let (_keep, never) = oneshot::channel();
            assert!(compile(job(), &cache, never).await.unwrap().ok);
            let mut left: Vec<_> = fs::read_dir(&src).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
            left.sort();
            assert_eq!(left, ["ch", "main.pdf", "main.synctex.gz", "main.tex", "my.sty", "refs.bib"]);
            write("src/main.tex", "\\documentclass{article}\\begin{document}\\immediate\\write18{touch pwned}\\def\\x{\\x}\\x\\end{document}");
            let (cancel, cancelled) = oneshot::channel();
            let (r, _) = tokio::join!(compile(job(), &cache, cancelled), async {
                tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                cancel.send(()).unwrap();
            });
            assert_eq!(r.err().unwrap(), "cancelled");
            let ps = std::process::Command::new("/bin/ps").args(["-axo", "command"]).output().unwrap();
            assert!(!String::from_utf8_lossy(&ps.stdout).contains(&*aux.to_string_lossy()));
            assert!(!src.join("pwned").exists());
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn exports_only_the_files_used() {
        export_project(false).await;
    }

    #[tokio::test]
    async fn builds_and_exports_with_texlive() {
        match has_texlive() {
            true => export_project(true).await,
            false => eprintln!("skipped: no TeX Live installed"),
        }
    }
}
