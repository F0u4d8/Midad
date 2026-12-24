//! The paper as a Word document, made with Pandoc (a pinned copy downloaded on first use).

use crate::{
    github::{install, DATA_DIR},
    tex,
};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tokio::process::Command;

/// Pandoc's release: its folder name in the zip, the zip's name and its checksum.
const URL: &str = "https://github.com/jgm/pandoc/releases/download/3.15";
#[cfg(target_arch = "aarch64")]
const PANDOC: (&str, &str, &str) = ("pandoc-3.15-arm64", "pandoc-3.15-arm64-macOS.zip", "71b87dae3a842e217588afcc2a263562eed7e97c262b15793721d7a687f17903");
#[cfg(not(target_arch = "aarch64"))]
const PANDOC: (&str, &str, &str) = ("pandoc-3.15-x86_64", "pandoc-3.15-x86_64-macOS.zip", "90e0c66d00fb4dd2333c11d26498f57093548a68e58a1d0f5ffe874dd8624ca8");

fn folder() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_default().join("pandoc")
}

fn program(dir: &Path) -> PathBuf {
    dir.join(PANDOC.0).join("bin/pandoc")
}

#[tauri::command]
pub fn pandoc_ready() -> bool {
    program(&folder()).is_file()
}

#[tauri::command]
pub async fn pandoc_install() -> Result<(), String> {
    install(&format!("{URL}/{}", PANDOC.1), PANDOC.2, &folder()).await
}

/// Write `path` as a Word document to `target`; returns what couldn't be converted (empty: nothing).
#[tauri::command]
pub async fn export_word(path: String, project: Option<String>, target: String, texlive: bool, trusted: bool, app: AppHandle) -> Result<String, String> {
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("word");
    convert(&program(&folder()), Path::new(&path), project.as_deref().map(Path::new), Path::new(&target), texlive, trusted, &cache).await
}

async fn convert(pandoc: &Path, tex: &Path, project: Option<&Path>, target: &Path, texlive: bool, trusted: bool, cache: &Path) -> Result<String, String> {
    let err = |e: std::io::Error| e.to_string();
    // Building first gives a copy of the files the paper uses, and the numbers TeX gave its equations.
    let paper = tex::export(tex, project, texlive, trusted, cache).await?;
    let work = cache.join("export");
    let mut files = Vec::new();
    walk(&work.join("stage"), &mut files);
    let is = |f: &Path, ext: &str| f.extension().is_some_and(|e| e == ext);
    let mut notes: Vec<String> = paper.outside.iter().map(|f| format!("Left out, because it is outside the project folder: {f}")).collect();
    if files.iter().any(|f| is(f, "tex") && fs::read(f).is_ok_and(|t| String::from_utf8_lossy(&t).contains("\\begin{tikzpicture}"))) {
        notes.push("Left out: TikZ drawings, which Word can't show".into());
    }
    // Every folder with a used file, so \graphicspath images are found.
    let main_dir = paper.main.parent().ok_or("not a file")?;
    let mut dirs = vec![main_dir];
    for d in files.iter().filter_map(|f| f.parent()) {
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    let mut built = Vec::new();
    walk(&work.join("out"), &mut built);
    let aux: String = built.iter().filter(|f| is(f, "aux")).filter_map(|f| fs::read(f).ok()).map(|t| String::from_utf8_lossy(&t).into_owned()).collect();
    let (labels, filter, docx) = (work.join("labels.aux"), work.join("word.lua"), work.join("paper.docx"));
    fs::write(&labels, aux).map_err(err)?;
    fs::write(&filter, include_str!("word.lua")).map_err(err)?;

    let out = Command::new(pandoc)
        .args(["-f", "latex", "-t", "docx+native_numbering", "--number-sections"])
        .arg("--resource-path").arg(std::env::join_paths(dirs).map_err(|e| e.to_string())?)
        .arg("--lua-filter").arg(&filter)
        .arg("--citeproc") // after the filter, which names the reference list
        .arg("-o").arg(&docx)
        .arg(&paper.main)
        .current_dir(main_dir)
        .env("MIDAD_LABELS", &labels)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output().await.map_err(|e| format!("could not start Pandoc: {e}"))?;
    let log = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !out.status.success() {
        return Err(format!("Pandoc couldn't convert the paper. {log}"));
    }
    fs::copy(&docx, target).map_err(err)?;
    if !log.is_empty() {
        notes.push(log);
    }
    Ok(notes.join("\n"))
}

fn walk(dir: &Path, files: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        match e.path() {
            p if p.is_dir() => walk(&p, files),
            p => files.push(p),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::run;

    #[tokio::test]
    #[ignore = "downloads 46 MB; run after changing PANDOC or word.lua: cargo test -- --ignored"]
    async fn exports_a_paper_to_word() {
        let top = std::env::temp_dir().join(format!("midad-word-{}", std::process::id()));
        let p = top.join("my paper");
        fs::create_dir_all(p.join("figs")).unwrap();
        install(&format!("{URL}/{}", PANDOC.1), PANDOC.2, &top.join("pandoc")).await.unwrap();
        let pandoc = program(&top.join("pandoc"));
        let write = |f: &str, t: &str| fs::write(p.join(f), t).unwrap();

        // A vector figure, made by TeX itself.
        write("plot.tex", "\\documentclass{article}\\begin{document}Plot\\end{document}");
        let fig = tex::export(&p.join("plot.tex"), None, false, false, &top.join("fig")).await.unwrap();
        assert!(fig.main.is_file());
        fs::copy(top.join("fig/export/out/plot.pdf"), p.join("figs/plot.pdf")).unwrap();

        write("refs.bib", "@article{k, title={Efficient Cats}, author={Knuth, Donald}, journal={J}, year=2020}");
        write("one.tex", "\\section{One}\nSee \\cite{k}, Figure~\\ref{f}, Equation~\\eqref{e} and~\\ref{e}.");
        write("main.tex", "\\documentclass{article}\\usepackage{graphicx,amsmath}\\graphicspath{{figs/}}\\begin{document}\\input{one}\n\\begin{equation}x\\end{equation}\n\\begin{equation}\\label{e}y\\end{equation}\n\\begin{figure}\\includegraphics{plot}\\caption{Cap}\\label{f}\\end{figure}\n\\bibliographystyle{plain}\\bibliography{refs}\\end{document}");
        let docx = top.join("out.docx");
        let notes = convert(&pandoc, &p.join("main.tex"), Some(&p), &docx, false, false, &top.join("cache")).await.unwrap();
        assert_eq!(notes, "");
        let text = run(Command::new(&pandoc).args(["-f", "docx", "-t", "plain", "--wrap=none"]).arg(&docx)).await.unwrap().replace('\u{a0}', " ");
        assert!(text.contains("See (Knuth 2020), Figure 1, Equation (2) and 2."), "{text:?}");
        assert!(text.lines().any(|l| l.trim_end().ends_with("(2)")), "{text:?}");
        assert!(text.contains("References") && text.contains("Efficient Cats"), "{text:?}");
        let list = run(Command::new("/usr/bin/unzip").arg("-Z1").arg(&docx)).await.unwrap();
        assert!(list.contains(".png"), "{list}");
        let xml = run(Command::new("/usr/bin/unzip").arg("-p").arg(&docx).arg("word/document.xml")).await.unwrap();
        assert!(xml.contains("Cap"), "{xml}");

        write("ar.tex", "\\documentclass{article}\\usepackage{polyglossia}\\setmainlanguage{arabic}\\newfontfamily\\arabicfont[Script=Arabic]{Geeza Pro}\\begin{document}مرحبا\\end{document}");
        convert(&pandoc, &p.join("ar.tex"), Some(&p), &docx, false, false, &top.join("cache")).await.unwrap();
        let xml = run(Command::new("/usr/bin/unzip").arg("-p").arg(&docx).arg("word/document.xml")).await.unwrap();
        assert!(xml.contains("<w:bidi"), "{xml}");
        fs::remove_dir_all(&top).unwrap();
    }
}
