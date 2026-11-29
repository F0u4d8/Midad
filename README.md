# Midad (مداد)

A light, fast, open-source LaTeX editor. Rust core (Tauri), CodeMirror 6 editor, Lua plugins (planned).

## Develop

Prerequisites: [Rust](https://rustup.rs), Node 20+, and for compiling documents [Tectonic](https://tectonic-typesetting.github.io) or TeX Live.

```sh
npm install
npm run tauri dev      # run the app
npm test               # frontend checks
cd src-tauri && cargo test
```

Shortcuts: `⌘O` open, `⌘S` save, `⌘B` build. Edits autosave after 1 s and every save rebuilds the PDF (a running build is cancelled). Errors and warnings show as squiggles with gutter markers (`F8` next problem, `⌘⇧M` problem list). Click the status bar for the full build log.

## License

MIT
