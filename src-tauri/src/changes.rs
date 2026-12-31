//! A PDF that marks what changed since an earlier version of the paper, made with latexdiff
//! (the user's own, or a pinned copy downloaded on first use).
// ponytail: hidden on Windows, which has no Perl (see menu.rs); ship latexdiff's compiled .exe if people ask.

use crate::{
    github::{download, git, run, DATA_DIR},
    path_dirs, sys,
    tex::{self, Job},
};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

// latexdiff 1.4.0
const URL: &str = "https://raw.githubusercontent.com/ftilmann/latexdiff/57d0ec532c41eb73645804d7f67667336da8bd01/latexdiff";
const SHA: &str = "bbf7567f48ae6d52887ebce0a390eac0718508b5e1e3ee158bffd4280dca8723";

/// Underlining breaks the joined letters of Arabic, so there changes are only coloured. bidi wants
/// `color` loaded before it; latexdiff's own definitions give way to these (\providecommand).
const RTL: &str = r"\RequirePackage{color}\providecommand{\DIFadd}[1]{{\protect\color{blue}#1}}\providecommand{\DIFdel}[1]{{\protect\color{red}\footnotesize #1}}\providecommand{\DIFaddFL}[1]{\DIFadd{#1}}\providecommand{\DIFdelFL}[1]{\DIFdel{#1}}";

fn own() -> Option<PathBuf> {
    path_dirs().into_iter().map(|d| d.join("latexdiff")).find(|p| p.is_file())
}

fn downloaded() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_default().join("latexdiff-1.4.0")
}

#[tauri::command]
pub fn latexdiff_ready() -> bool {
    own().is_some() || downloaded().is_file()
}

#[tauri::command]
pub async fn latexdiff_install() -> Result<(), String> {
    download(URL, SHA, &downloaded()).await
}

#[derive(Serialize)]
pub struct Version {
    id: String,
    time: i64, // seconds
    author: String,
    subject: String,
}

/// Saved versions of the paper, newest first; none if the folder isn't in a Git repository.
#[tauri::command]
pub async fn paper_versions(dir: String) -> Result<Vec<Version>, String> {
    let dir = Path::new(&dir);
    // Without this check a Mac without git would offer to install it.
    if !dir.ancestors().any(|d| d.join(".git").exists()) {
        return Ok(Vec::new());
    }
    if run(git(dir).args(["rev-parse", "-q", "--verify", "HEAD"])).await.is_err() {
        return Ok(Vec::new()); // nothing committed yet
    }
    let log = run(git(dir).args(["log", "-n", "200", "--format=%H%x00%ct%x00%an%x00%s", "--", "."])).await?;
    Ok(log
        .lines()
        .filter_map(|l| {
            let mut f = l.split('\0');
            Some(Version { id: f.next()?.into(), time: f.next()?.parse().ok()?, author: f.next()?.into(), subject: f.next()?.into() })
        })
        .collect())
}

#[derive(Serialize, Debug)]
pub struct Changes {
    ok: bool,
    same: bool, // nothing changed: no PDF
    log: String,
}

/// Write a PDF of `path` to `target` that marks the changes since `version` (a commit) or `old` (a .tex file).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn build_changes(path: String, project: Option<String>, version: Option<String>, old: Option<String>, target: String, texlive: bool, trusted: bool, app: AppHandle) -> Result<Changes, String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("changes");
    let script = own().unwrap_or_else(downloaded);
    let since = match (&version, &old) {
        (Some(v), _) => Since::Commit(v),
        (_, Some(f)) => Since::File(Path::new(f)),
        _ => return Err("no earlier version chosen".into()),
    };
    changes(&script, Path::new(&path), project.as_deref().map(Path::new), since, Path::new(&target), texlive, trusted, &cache).await
}

enum Since<'a> {
    Commit(&'a str),
    File(&'a Path),
}

#[allow(clippy::too_many_arguments)]
async fn changes(script: &Path, tex: &Path, project: Option<&Path>, since: Since<'_>, target: &Path, texlive: bool, trusted: bool, cache: &Path) -> Result<Changes, String> {
    let err = |e: std::io::Error| e.to_string();
    // A copy of what the paper uses now, where the marked-up version can be built.
    let now = tex::export(tex, project, texlive, trusted, cache).await?;
    let no_bbl = !tex.with_extension("bbl").exists();
    if no_bbl {
        let _ = fs::remove_file(now.main.with_extension("bbl")); // made by export; or the whole bibliography would look new
    }
    let before = match since {
        Since::File(f) => f.to_path_buf(),
        Since::Commit(id) => {
            if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err("not a version".into());
            }
            let dir = project.filter(|p| tex.starts_with(p)).or(tex.parent()).ok_or("not a file")?;
            let (tar, out) = (cache.join("old.tar"), cache.join("old"));
            let _ = fs::remove_dir_all(&out);
            fs::create_dir_all(&out).map_err(err)?;
            run(git(dir).args(["archive", "--format=tar", "-o"]).arg(&tar).arg(id)).await?;
            run(sys::program("/usr/bin/tar").arg("-xf").arg(&tar).arg("-C").arg(&out)).await?;
            let _ = fs::remove_file(&tar);
            let main = out.join(tex.strip_prefix(dir).map_err(|e| e.to_string())?);
            if no_bbl {
                let _ = fs::remove_file(main.with_extension("bbl"));
            }
            main
        }
    };
    if !before.is_file() {
        return Err(format!("that version has no {}. Compare with an older .tex file instead", tex.file_name().unwrap_or_default().to_string_lossy()));
    }
    let rtl = ["polyglossia", "bidi", "arabxetex", "babel}[arabic", "arabic]{babel}"].iter().any(|p| fs::read(&now.main).is_ok_and(|t| String::from_utf8_lossy(&t).contains(p)));
    let mut c = sys::program("/usr/bin/perl"); // part of macOS
    if let Ok(p) = std::env::join_paths(path_dirs()) {
        c.env("PATH", p);
    }
    c.arg(script).args(["--flatten", "--encoding=utf8"]).args(rtl.then_some("--type=CFONT")).arg(&before).arg(&now.main);
    let marked = run(&mut c).await.map_err(|e| format!("latexdiff couldn't compare the two versions. {e}"))?;
    let body = marked.split_once("\\begin{document}").map_or(marked.as_str(), |(_, b)| b);
    if !body.contains("\\DIFaddbegin") && !body.contains("\\DIFdelbegin") {
        return Ok(Changes { ok: true, same: true, log: String::new() });
    }
    let file = now.main.with_file_name(format!("{}-changes.tex", now.main.file_stem().unwrap_or_default().to_string_lossy()));
    fs::write(&file, if rtl { format!("{RTL}\n{marked}") } else { marked }).map_err(err)?;
    let out = cache.join("pdf");
    fs::create_dir_all(&out).map_err(err)?;
    let (_keep, never) = oneshot::channel();
    let b = tex::compile(Job { tex: &file, out: &out, aux: &out, deps: None, texlive, trusted }, cache, never).await?;
    if b.ok {
        fs::copy(&b.pdf, target).map_err(err)?;
    }
    Ok(Changes { ok: b.ok, same: false, log: b.log })
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    /// With the real latexdiff (downloaded) and Tectonic.
    #[tokio::test]
    async fn marks_changes_since_a_commit_or_a_file() {
        let top = std::env::temp_dir().join(format!("midad-changes-{}", std::process::id()));
        let p = top.join("my paper");
        fs::create_dir_all(p.join("src/ch")).unwrap();
        let write = |f: &str, t: &str| fs::write(p.join(f), t).unwrap();
        let script = top.join("latexdiff");
        download(URL, SHA, &script).await.unwrap();

        let doc = |t: &str| format!("\\documentclass{{article}}\\begin{{document}}\n{t} \\cite{{k}}\n\\input{{ch/one}}\n\\bibliographystyle{{plain}}\\bibliography{{refs}}\n\\end{{document}}\n");
        write("src/main.tex", &doc("Old words here."));
        write("src/ch/one.tex", "Chapter before.\n");
        write("src/refs.bib", "@book{k,title={T},author={A B},publisher={P},year=2000}");
        assert!(paper_versions(p.to_string_lossy().into()).await.unwrap().is_empty());
        run(git(&p).args(["init", "-q", "-b", "main"])).await.unwrap();
        run(git(&p).args(["add", "-A"])).await.unwrap();
        run(git(&p).args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "First: ورقة"])).await.unwrap();
        let v = paper_versions(p.to_string_lossy().into()).await.unwrap();
        assert_eq!((v.len(), v[0].subject.as_str(), v[0].author.as_str()), (1, "First: ورقة", "T"));

        let (tex, target, cache) = (p.join("src/main.tex"), top.join("out.pdf"), top.join("cache"));
        let go = |since| changes(&script, &tex, Some(&p), since, &target, false, false, &cache);
        assert!(go(Since::Commit(&v[0].id)).await.unwrap().same);
        assert!(!target.exists());
        write("src/main.tex", &doc("New words here."));
        write("src/ch/one.tex", "Chapter after.\n");
        let r = go(Since::Commit(&v[0].id)).await.unwrap();
        assert!(r.ok && !r.same, "{}", r.log);
        assert!(fs::read(&target).unwrap().starts_with(b"%PDF"));
        let marked = fs::read_to_string(cache.join("export/stage/main-changes.tex")).unwrap();
        for part in ["\\DIFdel{Old", "\\DIFadd{New", "\\DIFdel{before", "\\DIFadd{after", "\\bibliography{refs}"] {
            assert!(marked.contains(part), "{part}\n{marked}");
        }
        assert!(!p.join("src/main-changes.tex").exists() && !p.join("src/main.pdf").exists());
        assert!(go(Since::Commit("--output=x")).await.is_err());

        let arabic = |t: &str| format!("\\documentclass{{article}}\\usepackage{{polyglossia}}\\setmainlanguage{{arabic}}\\newfontfamily\\arabicfont[Script=Arabic]{{Amiri}}\\begin{{document}}\n{t}\n\\end{{document}}\n");
        fs::write(top.join("v1.tex"), arabic("هذا النص القديم للورقة")).unwrap();
        write("src/main.tex", &arabic("هذا النص الجديد للورقة"));
        let r = go(Since::File(&top.join("v1.tex"))).await.unwrap();
        assert!(r.ok && !r.log.contains("error:"), "{}", r.log);
        fs::remove_dir_all(&top).unwrap();
    }
}
