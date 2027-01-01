//! Images pasted or dropped into a paper.

use std::{
    fs,
    path::{Path, PathBuf},
};
use crate::sys;

/// Keep a pasted image's bytes in a temporary file (`ext` header) and return its path, for add_image.
#[tauri::command]
pub fn paste_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("no image data".into()) };
    let ext = request.headers().get("ext").and_then(|v| v.to_str().ok()).filter(|e| e.chars().all(|c| c.is_ascii_alphanumeric())).ok_or("unknown image type")?;
    let file = std::env::temp_dir().join(format!("midad-pasted-{}.{ext}", std::process::id())); // replaced by the next paste
    fs::write(&file, data).map_err(|e| e.to_string())?;
    Ok(sys::text(&file))
}

/// Copy an image into `dir` as `stem`, or `stem-2`... if that name is taken; returns the file name.
/// Formats TeX can't read become PNG.
#[tauri::command]
pub async fn add_image(from: String, dir: String, stem: String) -> Result<String, String> {
    let (from, dir) = (Path::new(&from), Path::new(&dir));
    if stem.is_empty() || stem.contains(['/', '\\']) {
        return Err("that name can't be used".into());
    }
    let ext = from.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let as_is = ["png", "jpg", "jpeg", "pdf"].contains(&ext.as_str());
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let to: PathBuf = (1..)
        .map(|n| dir.join(format!("{stem}{}.{}", if n == 1 { String::new() } else { format!("-{n}") }, if as_is { &ext } else { "png" })))
        .find(|p| fs::symlink_metadata(p).is_err())
        .unwrap();
    if as_is {
        fs::copy(from, &to).map_err(|e| e.to_string())?;
    } else {
        let out = to_png(from, &to).output().await.map_err(|e| e.to_string())?;
        if !to.is_file() { // sips reports success even when it skips a file
            return Err(format!("this image can't be converted to PNG. {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
    }
    Ok(to.file_name().unwrap().to_string_lossy().into_owned())
}

// ponytail: the system's own converter (GIF, TIFF, BMP, WebP; HEIC on Windows only with Microsoft's extension).
#[cfg(not(windows))]
fn to_png(from: &Path, to: &Path) -> tokio::process::Command {
    let mut c = sys::program("/usr/bin/sips");
    c.args(["-s", "format", "png"]).arg(from).arg("--out").arg(to);
    c
}

#[cfg(windows)]
fn to_png(from: &Path, to: &Path) -> tokio::process::Command {
    const SCRIPT: &str = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName PresentationCore; \
        $png = New-Object Windows.Media.Imaging.PngBitmapEncoder; \
        $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create([Uri]$env:MIDAD_FROM)); \
        $out = [IO.File]::Create($env:MIDAD_TO); $png.Save($out); $out.Close()";
    let mut c = sys::program(sys::system32("WindowsPowerShell/v1.0/powershell.exe"));
    c.args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT]).env("MIDAD_FROM", sys::native(&from.to_string_lossy())).env("MIDAD_TO", to);
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The smallest GIF: one pixel.
    const GIF: &[u8] = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;";

    #[tokio::test]
    async fn adds_images_without_replacing_any() {
        let dir = std::env::temp_dir().join(format!("midad-fig-{}", std::process::id()));
        let at = |f: &str| dir.join(f).to_string_lossy().into_owned();
        fs::create_dir_all(&dir).unwrap();
        fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/32x32.png"), at("a.PNG")).unwrap();
        fs::write(at("bad.gif"), "no").unwrap();
        let add = |from: &str| add_image(at(from), at("figures"), "شكل".into());
        assert_eq!(add("a.PNG").await.unwrap(), "شكل.png");
        assert_eq!(add("a.PNG").await.unwrap(), "شكل-2.png");
        fs::write(at("b.gif"), GIF).unwrap();
        assert_eq!(add("b.gif").await.unwrap(), "شكل-3.png");
        assert!(fs::read(at("figures/شكل-3.png")).unwrap().starts_with(b"\x89PNG"));
        assert!(add("bad.gif").await.is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
