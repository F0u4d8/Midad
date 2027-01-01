//! The paper as a Word document, made with Pandoc (a pinned copy downloaded on first use).

use crate::{
    github::{install, DATA_DIR},
    sys, tex,
};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

/// Pandoc's release: the program inside the zip, the zip's name and its checksum.
const URL: &str = "https://github.com/jgm/pandoc/releases/download/3.15";
#[cfg(windows)]
const PANDOC: (&str, &str, &str) = ("pandoc-3.15/pandoc.exe", "pandoc-3.15-windows-x86_64.zip", "e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247");
#[cfg(all(not(windows), target_arch = "aarch64"))]
const PANDOC: (&str, &str, &str) = ("pandoc-3.15-arm64/bin/pandoc", "pandoc-3.15-arm64-macOS.zip", "71b87dae3a842e217588afcc2a263562eed7e97c262b15793721d7a687f17903");
#[cfg(all(not(windows), not(target_arch = "aarch64")))]
const PANDOC: (&str, &str, &str) = ("pandoc-3.15-x86_64/bin/pandoc", "pandoc-3.15-x86_64-macOS.zip", "90e0c66d00fb4dd2333c11d26498f57093548a68e58a1d0f5ffe874dd8624ca8");

fn folder() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_default().join("pandoc")
}

fn program(dir: &Path) -> PathBuf {
    dir.join(PANDOC.0)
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
    let (labels, filter, docx) = (main_dir.join("midad-labels.aux"), work.join("word.lua"), work.join("paper.docx"));
    fs::write(&labels, aux).map_err(err)?;
    fs::write(&filter, include_str!("word.lua")).map_err(err)?;
    if cfg!(windows) {
        fs::write(main_dir.join("midad-pdf-to-png.ps1"), include_str!("pdf-to-png.ps1")).map_err(err)?;
    }

    let source: String = files.iter().filter(|f| is(f, "tex")).filter_map(|f| fs::read(f).ok()).map(|t| String::from_utf8_lossy(&t).into_owned() + "\n").collect();
    // The journal's own style, if its .csl file is beside the paper; else the closest to the paper's.
    let own = fs::read_dir(tex.parent().unwrap_or(Path::new("."))).ok().and_then(|d| d.flatten().map(|e| e.path()).find(|f| is(f, "csl")));
    let style = own.or(match style(&source) {
        Some(text) => {
            let f = work.join("style.csl");
            fs::write(&f, text).map_err(err)?;
            Some(f)
        }
        None => None,
    });

    let out = sys::program(pandoc)
        .args(["-f", "latex", "-t", "docx+native_numbering", "--number-sections"])
        .arg("--resource-path").arg(std::env::join_paths(dirs).map_err(|e| e.to_string())?)
        .arg("--lua-filter").arg(&filter)
        .arg("--citeproc") // after the filter, which names the reference list
        .args(style.iter().flat_map(|f| [std::ffi::OsStr::new("--csl"), f.as_os_str()]))
        .arg("-o").arg(&docx)
        .arg(&paper.main)
        .current_dir(main_dir)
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

/// The citation style (CSL) closest to the paper's BibTeX or biblatex style; None: (Author Year), Pandoc's own.
fn style(tex: &str) -> Option<String> {
    let code: String = tex.lines().map(|l| l.split('%').next().unwrap_or("")).collect::<Vec<_>>().join("\n");
    let after = |s: &str| code.split_once(s).map(|(_, rest)| rest);
    let options = |package: &str| {
        let before = code.split_once(&format!("{{{package}}}"))?.0;
        Some(before.rsplit_once("\\usepackage").map_or("", |(_, o)| o).to_lowercase())
    };
    let name = match (after("\\bibliographystyle{"), options("biblatex")) {
        (Some(rest), _) => rest.split('}').next()?.trim().to_lowercase(),
        (_, Some(o)) => o.split("style=").nth(1).map_or("numeric", |s| s.split([',', ']']).next().unwrap_or("")).trim().to_string(),
        _ => return None,
    };
    let numbers = options("natbib").is_some_and(|o| o.contains("numbers") || o.contains("super")) || code.contains("\\setcitestyle{numbers");
    let is = |names: &[&str]| names.iter().any(|n| name.starts_with(n));
    let ieee = include_str!("../csl/ieee.csl");
    if is(&["apa"]) {
        Some(include_str!("../csl/apa.csl").into())
    } else if is(&["nature", "naturemag"]) {
        Some(include_str!("../csl/nature.csl").into())
    } else if is(&["ieee", "unsrt", "elsarticle-num", "vancouver", "phys"]) && (name != "unsrtnat" || numbers) || name.starts_with("numeric") && code.contains("sorting=none") {
        Some(ieee.into()) // numbered in the order they are cited
    } else if is(&["plain", "abbrv", "alpha", "acm", "siam", "splncs", "numeric", "amsplain"]) && (!name.ends_with("nat") || numbers) {
        // Numbered in alphabetical order, as in the PDF.
        let at = ieee.find("<bibliography").and_then(|b| ieee[b..].find('>').map(|e| b + e + 1))?;
        Some(format!("{}<sort><key variable=\"author\"/><key variable=\"issued\"/><key variable=\"title\"/></sort>{}", &ieee[..at], &ieee[at..]))
    } else {
        None
    }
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

    #[test]
    fn finds_the_citation_style() {
        let kind = |tex: &str| style(tex).map(|s| (s.contains("<title>IEEE"), s.contains("<bibliography entry-spacing=\"0\" second-field-align=\"flush\"><sort>")));
        assert_eq!(kind("\\bibliographystyle{IEEEtran}"), Some((true, false)));
        assert_eq!(kind("% \\bibliographystyle{IEEEtran}\n\\bibliographystyle{plain}"), Some((true, true)));
        assert_eq!(kind("\\bibliographystyle{plainnat}"), None);
        assert_eq!(kind("\\usepackage[numbers]{natbib}\\bibliographystyle{plainnat}"), Some((true, true)));
        assert_eq!(kind("\\usepackage[backend=biber,style=authoryear]{biblatex}"), None);
        assert_eq!(kind("\\usepackage{biblatex}"), Some((true, true)));
        assert_eq!(kind("\\usepackage[style=numeric-comp,sorting=none]{biblatex}"), Some((true, false)));
        assert!(style("\\bibliographystyle{apalike}").unwrap().contains("American Psychological"));
        assert_eq!(kind("no bibliography"), None);
    }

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
        let text = run(sys::program(&pandoc).args(["-f", "docx", "-t", "plain", "--wrap=none"]).arg(&docx)).await.unwrap().replace('\u{a0}', " ");
        assert!(text.contains("See [1], Figure 1, Equation (2) and 2."), "{text:?}");
        assert!(text.lines().any(|l| l.trim_end().ends_with("(2)")), "{text:?}");
        assert!(text.contains("References") && text.contains("Efficient cats"), "{text:?}");
        let part = |name: &str| std::io::read_to_string(zip::ZipArchive::new(fs::File::open(&docx).unwrap()).unwrap().by_name(name).unwrap()).unwrap();
        let has_png = zip::ZipArchive::new(fs::File::open(&docx).unwrap()).unwrap().file_names().any(|f| f.unwrap().ends_with(".png"));
        assert!(has_png);
        let xml = part("word/document.xml");
        assert!(xml.contains("Cap"), "{xml}");

        write("ar.tex", "\\documentclass{article}\\usepackage{polyglossia}\\setmainlanguage{arabic}\\newfontfamily\\arabicfont[Script=Arabic]{Amiri}\\begin{document}مرحبا\\end{document}");
        convert(&pandoc, &p.join("ar.tex"), Some(&p), &docx, false, false, &top.join("cache")).await.unwrap();
        let xml = part("word/document.xml");
        assert!(xml.contains("<w:bidi"), "{xml}");
        fs::remove_dir_all(&top).unwrap();
    }
}
