//! What differs between macOS and Windows: the system's own tools, and how paths are written.

use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
};
use tokio::process::Command;

/// Every program Midad starts. On Windows, without a console window flashing up.
pub fn program(p: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(p);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    c
}

// ponytail: the system's curl (part of macOS and of Windows since 2018) instead of an HTTP library.
pub fn curl() -> Command {
    program(if cfg!(windows) { system32("curl.exe") } else { "/usr/bin/curl".into() })
}

/// A program of Windows itself, never one of the same name in another folder.
pub fn system32(name: &str) -> PathBuf {
    Path::new(&std::env::var_os("SystemRoot").unwrap_or("C:\\Windows".into())).join("System32").join(name)
}

/// A path for the frontend, which expects "/" everywhere: `\\?\C:\paper\a.tex` is `C:/paper/a.tex`.
pub fn text(p: &Path) -> String {
    let s = p.to_string_lossy();
    if cfg!(windows) { forward(&s) } else { s.into_owned() }
}

fn forward(s: &str) -> String {
    match s.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!("//{share}"),
        None => s.strip_prefix(r"\\?\").unwrap_or(s).into(),
    }
    .replace('\\', "/")
}

/// The other way round, for the parts of Windows that insist on `\`.
pub fn native(path: &str) -> PathBuf {
    Path::new(path).components().collect()
}

/// Unpack `zip` into the folder `to`.
#[cfg(not(windows))]
pub async fn unpack(zip: &Path, to: &Path) -> Result<(), String> {
    // ponytail: macOS's own tool (handles Arabic names).
    let out = program("/usr/bin/ditto").args(["-x", "-k"]).arg(zip).arg(to).output().await.map_err(|e| e.to_string())?;
    match out.status.success() {
        true => Ok(()),
        false => Err(String::from_utf8_lossy(&out.stderr).trim().into()),
    }
}

/// Zip what is inside the folder `from`.
#[cfg(not(windows))]
pub async fn pack(from: &Path, zip: &Path) -> Result<(), String> {
    let out = program("/usr/bin/ditto").args(["-c", "-k", "--norsrc", "--noextattr", "--noacl"]).arg(from).arg(zip).output().await.map_err(|e| e.to_string())?;
    match out.status.success() {
        true => Ok(()),
        false => Err(String::from_utf8_lossy(&out.stderr).trim().into()),
    }
}

// Windows's own tar garbles Arabic names.
#[cfg(windows)]
pub async fn unpack(zip: &Path, to: &Path) -> Result<(), String> {
    unzip(zip, to).map_err(|e| e.to_string())
}

#[cfg(windows)]
pub async fn pack(from: &Path, zip: &Path) -> Result<(), String> {
    make_zip(from, zip).map_err(|e| e.to_string())
}

#[cfg(any(windows, test))]
fn unzip(zip: &Path, to: &Path) -> Result<(), Box<dyn std::error::Error>> {
    use std::fs;
    let mut archive = zip::ZipArchive::new(fs::File::open(zip)?)?;
    for i in 0..archive.len() {
        let mut f = archive.by_index(i)?;
        if f.is_symlink() {
            continue;
        }
        // macOS writes UTF-8 names without saying so.
        let name = match String::from_utf8(f.name_raw().to_vec()) {
            Ok(n) => n,
            Err(_) => f.name()?.into_owned(),
        };
        let parts: Vec<_> = name.split(['/', '\\']).filter(|p| !p.is_empty() && *p != ".").collect();
        if parts.contains(&"..") {
            return Err("it has files outside its own folder".into());
        }
        let path = parts.iter().fold(to.to_path_buf(), |d, p| d.join(p.replace(['<', '>', ':', '"', '|', '?', '*'], "_"))); // not allowed on Windows
        if name.ends_with(['/', '\\']) {
            fs::create_dir_all(&path)?;
        } else {
            fs::create_dir_all(path.parent().unwrap())?;
            std::io::copy(&mut f, &mut fs::File::create(&path)?)?;
        }
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn make_zip(from: &Path, zip: &Path) -> Result<(), Box<dyn std::error::Error>> {
    use std::fs;
    fn add(base: &Path, dir: &Path, out: &mut zip::ZipWriter<fs::File>) -> Result<(), Box<dyn std::error::Error>> {
        let mut entries = fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
        entries.sort_by_key(|e| e.path());
        for path in entries.iter().map(|e| e.path()) {
            if path.is_dir() {
                add(base, &path, out)?;
            } else {
                out.start_file(text(path.strip_prefix(base)?), zip::write::SimpleFileOptions::default())?;
                std::io::copy(&mut fs::File::open(&path)?, out)?;
            }
        }
        Ok(())
    }
    let mut out = zip::ZipWriter::new(fs::File::create(zip)?);
    add(from, from, &mut out)?;
    out.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write};

    #[test]
    fn writes_windows_paths_with_slashes() {
        assert_eq!(forward(r"\\?\C:\Users\محمد\my paper\a.tex"), "C:/Users/محمد/my paper/a.tex");
        assert_eq!(forward(r"C:\p/a.tex"), "C:/p/a.tex");
        assert_eq!(forward(r"\\?\UNC\server\share\a.tex"), "//server/share/a.tex");
    }

    #[test]
    fn zips_and_unzips_without_the_systems_tools() {
        let dir = std::env::temp_dir().join(format!("midad-ownzip-{}", std::process::id()));
        fs::create_dir_all(dir.join("in/فصل")).unwrap();
        fs::write(dir.join("in/فصل/ورقة.tex"), "نص").unwrap();
        fs::write(dir.join("in/main.tex"), "x").unwrap();
        make_zip(&dir.join("in"), &dir.join("a.zip")).unwrap();
        unzip(&dir.join("a.zip"), &dir.join("out")).unwrap();
        assert_eq!(fs::read_to_string(dir.join("out/فصل/ورقة.tex")).unwrap(), "نص");
        assert!(dir.join("out/main.tex").is_file());

        let mut evil = zip::ZipWriter::new(fs::File::create(dir.join("evil.zip")).unwrap());
        evil.start_file("../evil.tex", zip::write::SimpleFileOptions::default()).unwrap();
        evil.write_all(b"x").unwrap();
        evil.finish().unwrap();
        assert!(unzip(&dir.join("evil.zip"), &dir.join("out")).is_err());
        assert!(!dir.join("evil.tex").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
