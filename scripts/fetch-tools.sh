#!/bin/sh
# Download the pinned Tectonic and texlab builds that ship inside Midad (Tauri sidecars)
# into src-tauri/binaries/<name>-<target-triple>. Checksums are pinned: a changed download fails.
set -eu
# On Windows, run this in Git Bash.

TECTONIC=0.17.0
TEXLAB=5.26.0

triple=$(rustc -vV | sed -n 's/^host: //p')
case "$triple" in
  aarch64-apple-darwin)
    tectonic_sha=a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667
    texlab_sha=af7972ffd230711ba04ada9b69cc32ce9111d9196ba69538062872faefdbee56
    texlab_arch=aarch64-macos ;;
  x86_64-apple-darwin)
    tectonic_sha=7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80
    texlab_sha=6091611f756b28e1a57612b130c196df4b0bb6e22dde5cf5d890578513397daf
    texlab_arch=x86_64-macos ;;
  x86_64-pc-windows-msvc)
    tectonic_sha=f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f
    texlab_sha=cb028d44c3d2b85d36a2ed52d41a0ff43a341b1f04c500c56c4524c4eb72b316
    texlab_arch=x86_64-windows ;;
  *) echo "fetch-tools: no pinned builds for $triple yet (add them here)" >&2; exit 1 ;;
esac

case "$triple" in
  *windows*) exe=.exe zip=zip ;;
  *) exe= zip=tar.gz ;;
esac

if command -v sha256sum >/dev/null; then sha256=sha256sum; else sha256="shasum -a 256"; fi

dir="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/binaries"
mkdir -p "$dir"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() { # <name> <url> <sha256>
  out="$dir/$1-$triple$exe"
  if [ -x "$out" ] && [ "$(cat "$out.sha256" 2>/dev/null)" = "$3" ]; then
    echo "$1: up to date"; return
  fi
  echo "$1: downloading $2"
  curl -fsSL --retry 3 "$2" -o "$tmp/$1.$zip"
  echo "$3  $tmp/$1.$zip" | $sha256 -c - >/dev/null || { echo "$1: checksum mismatch, refusing" >&2; exit 1; }
  case "$zip" in
    zip) (cd "$tmp" && "$SYSTEMROOT/System32/tar.exe" -xf "$1.zip" "$1$exe") ;; # Windows's tar reads zip files
    *) tar -xzf "$tmp/$1.$zip" -C "$tmp" "$1" ;;
  esac
  mv "$tmp/$1$exe" "$out"
  chmod +x "$out"
  echo "$3" > "$out.sha256"
}

fetch tectonic "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40$TECTONIC/tectonic-$TECTONIC-$triple.$zip" "$tectonic_sha"
fetch texlab "https://github.com/latex-lsp/texlab/releases/download/v$TEXLAB/texlab-$texlab_arch.$zip" "$texlab_sha"
