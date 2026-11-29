# Midad (مداد)

A light, fast, open-source LaTeX editor. Rust core (Tauri), CodeMirror 6 editor, Lua plugins (planned).

## Develop

Prerequisites: [Rust](https://rustup.rs), Node 20+, and for compiling documents [Tectonic](https://tectonic-typesetting.github.io) or TeX Live.

```sh
npm install
npm run tauri dev      # run the app
node src/bidi.test.ts  # frontend check
cd src-tauri && cargo test
```

Shortcuts: `⌘O` open, `⌘S` save, `⌘B` build. Edits autosave after 1 s and every save rebuilds the PDF (a running build is cancelled). Click the status bar to see the build log.

## License

MIT
