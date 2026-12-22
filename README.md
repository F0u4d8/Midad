# Midad (مداد)

A light, fast, open-source LaTeX editor. Rust core (Tauri), CodeMirror 6 editor, Lua plugins.

## Install (macOS)

Download `Midad_<version>_aarch64.dmg` (Apple Silicon) from [Releases](https://github.com/F0u4d8/Midad/releases), open it and drag Midad to Applications. Everything is included: the [Tectonic](https://tectonic-typesetting.github.io) TeX engine and the [texlab](https://github.com/latex-lsp/texlab) language server ship inside the app. The first build of a document downloads the LaTeX packages it uses (internet needed once).

Midad isn't notarized by Apple yet, so the first launch is blocked: open **System Settings → Privacy & Security** and click **Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/Midad.app`).

## Develop

Prerequisites: [Rust](https://rustup.rs) and Node 22.18+.

```sh
npm install
npm run fetch-tools    # once: pinned Tectonic + texlab (checksum-verified) into src-tauri/binaries/
npm run tauri dev      # run the app
npm test               # frontend checks
npx playwright-core install webkit   # once, for the UI tests
npm run build && npm run test:ui     # drives the built UI in WebKit
cd src-tauri && cargo test
npm run tauri build    # Midad.app + .dmg in src-tauri/target/release/bundle/
```

Every command is in the native menu bar (File, Edit, Build, View, Plugins). Shortcuts: `⌘⇧O` open a project folder (file tree + main document), `⌘O` open a file, `⌘S` save, `⌘B` build. Edits autosave after 1 s (you can turn that off in Settings, `⌘,`) and every save rebuilds the PDF (a running build is cancelled). If another program changed the file, Midad asks before overwriting it. Errors and warnings show as squiggles with gutter markers (`F8` next problem, `⌘⇧M` problem list). Click the status bar for the full build log. `⌘`-click in the PDF jumps to the source line; `⌘J` shows the cursor line in the PDF (SyncTeX).

Language features (texlab): completion for commands, environments, `\ref` labels and `\cite` keys; hover docs; undefined-reference warnings; `F12` go to definition, `Shift-F12` find references, `F2` rename a label or citation key across the project, `Shift-Alt-F` format (`.tex` files need `latexindent` installed; `.bib` works out of the box).

Midad reopens your last project where you left it (File → Open Recent has the others), and recovers unsaved text if it closed unexpectedly.

## Writing

- **Spelling** in English, French and Arabic uses the macOS spell checker and skips commands and math. Right-click an underlined word for suggestions, or press `⌘;` for the next one.
- **Outline:** the sidebar (`⌘⌥S`) lists the document's sections, following `\input`. `⌘⌥F` searches the PDF.
- **Citations:** `⌘⇧R` takes a DOI, adds the entry from doi.org to your `.bib` file and inserts the `\cite`.
- **Arabic:** File → New from Template has Arabic and mixed documents. `⌘⇧E` starts (and then leaves) text in the other language; `⌘⇧D` flips the direction of a line that starts with a word in the other language.
- **Export for Submission** (File menu) makes a zip with only the files the paper uses, plus the finished bibliography (`.bbl`), and lists missing images and undefined references first.

## Projects

Open a project as a folder (`⌘⇧O`), a zip such as an Overleaf download, or a single `.tex` file (`⌘O`). You can also drop any of them on the window. A zip is extracted into a new folder next to it. In a folder, the sidebar lists its LaTeX files and images (right-click to create, rename or move to the Trash; click an image to preview it), and Midad builds the main document (the one nearest the top folder: `main.tex`, else the last edited file with `\documentclass`). Editing an `\input` chapter or the `.bib` file rebuilds the main document. To pin it explicitly, start a file with `% !TEX root = ../main.tex`. Try [`examples/project`](examples/project).

BibTeX (`\bibliography{...}`) works out of the box with Tectonic; `biblatex` needs [biber](https://github.com/plk/biber) 2.17 installed.

The PDF is written next to the source. If a PDF made by another program is already there, Midad keeps it and builds into its cache folder instead (File → Show PDF in Finder).

Documents build with Tectonic, which is based on XeTeX. Like Overleaf, Midad still shows the PDF when there are errors. EPS images aren't supported: they show as a labelled box, so convert them to PDF or PNG.

With TeX Live or MacTeX installed, Settings (`⌘,`) can switch to it instead. Midad then runs `latexmk` with pdfLaTeX, or XeLaTeX/LuaLaTeX if the document needs it (`% !TEX program = xelatex` decides explicitly). `minted` also needs "Let this project run programs while building", which is off by default and set per project: only allow it for projects you trust.

The interface follows macOS light/dark mode.

## Plugins

Midad is extended with sandboxed Lua 5.4 plugins: commands in a native **Plugins** menu, completion snippets, status bar items and editor events. Word count, LaTeX snippets and Bold/Italic wrapping are themselves plugins ([`plugins/`](plugins)). See [docs/plugins.md](docs/plugins.md).

## License

MIT. `src-tauri/texmf/llncs.cls` is Springer's LNCS class, unmodified, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ([CTAN](https://ctan.org/pkg/llncs)).
