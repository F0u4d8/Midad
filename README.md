# Midad (مداد)

A light, fast, open-source LaTeX editor for macOS and Windows. Rust core (Tauri), CodeMirror 6 editor, Lua plugins.

![Midad with a paper open: the activity bar, project files and outline on the left, tabs with the LaTeX source in the middle, the finished PDF on the right](docs/screenshot.png)

## Install

Everything is included: the [Tectonic](https://tectonic-typesetting.github.io) TeX engine and the [texlab](https://github.com/latex-lsp/texlab) language server ship inside the app. The first build of a document downloads the LaTeX packages it uses (internet needed once).

**macOS** (Apple Silicon): download `Midad_<version>_aarch64.dmg` from [Releases](https://github.com/F0u4d8/Midad/releases), open it and drag Midad to Applications. Midad isn't notarized by Apple yet, so the first launch is blocked: open **System Settings → Privacy & Security** and click **Open Anyway** (or run `xattr -dr com.apple.quarantine /Applications/Midad.app`).

**Windows** (64-bit, from 0.5.0): download `Midad_<version>_x64-setup.exe` from [Releases](https://github.com/F0u4d8/Midad/releases) and run it. The installer isn't signed yet, so Windows may say "Windows protected your PC": click **More info**, then **Run anyway**. Spell checking and Show Changes for Reviewers aren't available on Windows yet.

This page gives the Mac shortcuts. On Windows, `⌘` is `Ctrl`, `⇧` is `Shift` and `⌥` is `Alt`.

## Develop

Prerequisites: [Rust](https://rustup.rs) and Node 22.18+.

```sh
npm install
npm run fetch-tools    # once: pinned Tectonic + texlab (checksum-verified) into src-tauri/binaries/
npm run tauri dev      # run the app
npm test               # frontend checks
npx playwright-core install webkit   # once, for the UI tests
npm run build && npm run test:ui     # drives the built UI in WebKit (Edge on Windows)
cd src-tauri && cargo test
npm run tauri build    # Midad.app + .dmg (on Windows, the setup .exe) in src-tauri/target/release/bundle/
```

The window is laid out like VS Code's: an activity bar (Explorer, Search, Review, GitHub), tabs, a panel with the problems and the build output, and a status bar. Every command is in the native menu bar and in the command palette (`F1`). Shortcuts: `⌘⇧O` open a project folder (file tree + main document), `⌘O` open a file, `⌘P` go to a file of the project, `⌘S` save, `⌘B` build (or the **Build** button above the PDF). Edits autosave after 1 s (you can turn that off in Settings, `⌘,`) and every save rebuilds the PDF (a running build is cancelled). If another program changed the file, Midad asks before overwriting it. Errors and warnings show as squiggles with gutter markers (`F8` next problem, `⌘⇧M` problems of the whole paper). Click the status bar (or `⌘⌥L`) for the full build log. Drag the bars between the panels to resize them (double-click a bar to reset it); the PDF grows to fit. The equation you are typing shows above it. Double-click a word in the PDF to select it in the source (`⌘`-click goes to the line); `⌘J` shows the cursor line in the PDF (SyncTeX).

Language features (texlab): completion for commands, environments, `\ref` labels and `\cite` keys; hover docs; undefined-reference warnings; `F12` go to definition, `Shift-F12` find references, `F2` rename a label or citation key across the project, `⌘⇧F` format (`.tex` files need `latexindent` installed; `.bib` works out of the box).

Midad reopens your last project where you left it (File → Open Recent has the others), and recovers unsaved text if it closed unexpectedly.

## Writing

- **Spelling** (macOS only for now) in English, French and Arabic uses the macOS spell checker and skips commands and math. Right-click an underlined word for suggestions, or press `⌘;` for the next one.
- **Outline:** the Explorer (`⌘⌥S` shows or hides the sidebar) lists the document's sections, following `\input`.
- **Search:** the Search view looks through every file of the project; `⌘⌥F` searches the PDF.
- **Citations:** `⌘⇧R` takes a title, an author or a DOI. It searches your [Zotero](https://www.zotero.org) library, [OpenAlex](https://openalex.org) and [Crossref](https://www.crossref.org), adds the entry from doi.org to your `.bib` file and inserts the `\cite`.
- **Zotero:** keep it open, and once turn on *Settings → Advanced → Allow other applications on this computer to communicate with Zotero*. Your own papers are then listed first, including those without a DOI. Your notes, tags and abstracts aren't copied to the `.bib` file.
- **PDFs of papers:** drop one on the window and choose Cite. Midad finds its DOI on the first page, or lets you search by its title. The PDF itself isn't copied into your project.
- **Figures:** paste a screenshot or drop an image. Midad copies it to `figures/` next to the main document and writes the figure with a caption and label. GIF, TIFF, HEIC and WebP become PNG.
- **Tables:** cells copied from Excel, Google Sheets or a web page paste as a LaTeX table.
- **Templates:** File → New from Template has IEEE, Springer LNCS, Elsevier and thesis documents. New documents close the open project; to add a file to it, use the `+` in the sidebar.
- **Arabic:** there are Arabic, mixed and Arabic/French thesis templates. `⌘⇧E` starts (and then leaves) text in the other language; `⌘⇧D` flips the direction of a line that starts with a word in the other language.
- **Check Paper** (Review menu) lists what to fix before submitting: errors, undefined references, TODOs, figures and tables the text never mentions, labels used twice, and cited `.bib` entries with missing fields. Choose one to go there.
- **Show Changes for Reviewers** (Review menu, macOS only for now) makes a PDF that marks added and removed text since an earlier version: a commit of the paper's Git repository (each Sync with GitHub makes one), or an older `.tex` file. It uses [latexdiff](https://ctan.org/pkg/latexdiff), which Midad offers to download (0.3 MB) if you don't have it.
- **Export for Submission** (File menu) makes a zip with only the files the paper uses, plus the finished bibliography (`.bbl`), and shows the same list of problems first.
- **Export as PDF** and **Export as Word** (File menu) save the paper where you choose. Word export uses [Pandoc](https://pandoc.org), which Midad offers to download (about 45 MB, checksum-verified) the first time. It keeps sections, equations (editable in Word), tables, figures, cross-references and citations, but uses Word's own layout rather than the journal's. Citations follow the paper's style (IEEE numbers, APA, Nature or author–year); for a journal's exact style, put its [`.csl` file](https://www.zotero.org/styles) beside the paper. TikZ drawings are left out.

## Reviewing

These are in the **Review** menu.

- **Add Note** (`⌘⌥M`) leaves a note for co-authors above the cursor's line. Notes are LaTeX comments, so they never show in the PDF and travel with the paper. The sidebar lists them; right-click one to reply or resolve it. If you submit the LaTeX source, resolve them first: Check Paper lists any that are left.
- **Check References Online** asks Crossref and arXiv about the references you cite: retracted papers, preprints that have since been published, missing DOIs and duplicates. Only titles, first authors and identifiers of those references are sent.
- **Journal Limits** sets the most pages, words and abstract words, and double-blind review. **Check Paper** then compares the paper with them.
- **Respond to Reviewers** turns the pasted comments into `response.tex`, with an answer to fill in for each. Select changed text in the paper and choose **Quote in Response** to put it under the right answer with its section and page.

## GitHub

Open the paper's folder, then use the **GitHub** menu. GitHub support is optional: the first time you use it, Midad offers to download the [GitHub CLI](https://cli.github.com) (about 15 MB, checksum-verified), unless you already have it. Then it asks you to connect, with a code to enter on github.com. The GitHub CLI keeps your sign-in in the macOS keychain or Windows Credential Manager. Git itself comes from Apple's command line developer tools, which macOS offers to install if they're missing; on Windows, install it from [git-scm.com](https://git-scm.com).

- **Publish to GitHub** lists the files it will upload, then creates a private or public repository on your account.
- **Sync** (`⌘⇧P`) saves, downloads what your co-authors changed, combines it with your changes and uploads the result. If you both changed the same lines, Midad asks whose to keep; the other version stays in the history.
- **Invite a Collaborator** lets someone edit the paper by their GitHub username. They accept GitHub's invitation, then use **Open from GitHub**.

Built PDFs and LaTeX's temporary files aren't uploaded. Any other new file in the folder is, at the next sync. A folder that is already a Git repository keeps its history and its `origin`.

## Projects

Open a project as a folder (`⌘⇧O`), a zip such as an Overleaf download, or a single `.tex` file (`⌘O`). You can also drop any of them on the window. A zip is extracted into a new folder next to it (without its `.git` folder, whose settings could run programs). In a folder, the sidebar lists its LaTeX files and images (right-click to create, rename or move to the Trash or Recycle Bin; click an image to preview it), and Midad builds the main document (the one nearest the top folder: `main.tex`, else the last edited file with `\documentclass`). Editing an `\input` chapter or the `.bib` file rebuilds the main document. To pin it explicitly, start a file with `% !TEX root = ../main.tex`. Try [`examples/project`](examples/project).

BibTeX (`\bibliography{...}`) works out of the box with Tectonic; `biblatex` needs [biber](https://github.com/plk/biber) 2.17 installed.

The PDF is written next to the source. If a PDF made by another program is already there, Midad keeps it and builds into its cache folder instead (File → Show PDF in Finder).

Documents build with Tectonic, which is based on XeTeX. Like Overleaf, Midad still shows the PDF when there are errors. EPS images aren't supported: they show as a labelled box, so convert them to PDF or PNG.

With TeX Live or MacTeX installed, Settings (`⌘,`) can switch to it instead. Midad then runs `latexmk` with pdfLaTeX, or XeLaTeX/LuaLaTeX if the document needs it (`% !TEX program = xelatex` decides explicitly). `minted` also needs "Let this project run programs while building", which is off by default and set per project: only allow it for projects you trust.

The interface follows the system's light/dark mode.

## Plugins

Midad is extended with sandboxed Lua 5.4 plugins: commands in a native **Plugins** menu, completion snippets, status bar items and editor events. Word count, LaTeX snippets and Bold/Italic wrapping are themselves plugins ([`plugins/`](plugins)). See [docs/plugins.md](docs/plugins.md).

## License

MIT. `src-tauri/texmf/llncs.cls` is Springer's LNCS class, unmodified, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) ([CTAN](https://ctan.org/pkg/llncs)).
