// Runs the built frontend (dist/) in the engine Midad uses, WebKit on macOS and Edge on Windows, with the Rust side
// replaced by a small stand-in that works on real files in a temporary folder.
// texlab and Tectonic are the real bundled programs.
import assert from "node:assert";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright-core";

const REPO = path.resolve(import.meta.dirname, "..");
export const WINDOWS = process.platform === "win32";
const TRIPLE = WINDOWS ? "x86_64-pc-windows-msvc.exe" : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`;
export const tool = (name) => path.join(REPO, `src-tauri/binaries/${name}-${TRIPLE}`);
/** Midad's own paths have "/" everywhere; the system's dialogs give "\\" on Windows. */
const slashes = (p) => (WINDOWS ? p.replaceAll("\\", "/") : p);
const native = (p) => (WINDOWS && p ? path.win32.normalize(p) : p);
const TAR = `${process.env.SystemRoot}\\System32\\tar.exe`;
export const zip = (from, to) => (WINDOWS ? execFileSync(TAR, ["-a", "-cf", to, "-C", from, "."]) : execFileSync("/usr/bin/ditto", ["-c", "-k", from, to]));
const KEYS = !WINDOWS ? {} : {
  "Meta+ArrowLeft": "Home", "Meta+ArrowRight": "End", "Meta+Shift+ArrowRight": "Shift+End", "Meta+ArrowUp": "Control+Home", "Meta+ArrowDown": "Control+End",
};
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml" };
const stamp = (data) => createHash("md5").update(data).digest("hex");
const isSource = (f) => /\.(tex|bib|sty|cls)$/.test(f);
const isListed = (f) => isSource(f) || /\.(png|eps)$/.test(f);

let server, browser, url;

export async function start() {
  assert(fs.existsSync(path.join(REPO, "dist/index.html")), "run `npm run build` first");
  server = http.createServer((req, res) => {
    const file = path.join(REPO, "dist", req.url === "/" ? "index.html" : decodeURIComponent(req.url));
    fs.readFile(file, (err, data) => {
      res.writeHead(err ? 404 : 200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      res.end(data);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${server.address().port}/`;
  browser = await (WINDOWS ? chromium.launch({ channel: "msedge" }) : webkit.launch());
}

export async function stop() {
  await browser?.close();
  server?.close();
}

/** Check until it holds; fails with the last value after `ms`. */
export async function until(what, check, ms = 10_000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; ) {
    last = await check();
    if (last === true) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.fail(`${what} (last: ${JSON.stringify(last)})`);
}

/**
 * Open Midad in a new window. `files` ({name: text or Buffer}) go to a temporary folder.
 * Real Tectonic builds only with `tex: true`; otherwise builds do nothing, which is faster.
 */
export async function launch(t, files = {}, { tex = false, opened = null } = {}) {
  const dir = slashes(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "midad-ui-"))));
  const at = (name) => path.posix.join(dir, name);
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), data);
  };
  for (const [name, data] of Object.entries(files)) write(name, data);

  const app = {
    dir, at, write,
    read: (name) => fs.readFileSync(at(name), "utf8"),
    picks: [], // answers for file dialogs
    answers: [], // buttons for message dialogs; Cancel when empty
    asked: [], // titles of the message dialogs shown
    builds: [],
    emitted: [], // plugin events
    engines: [], // {texlive, trusted} of each build
    draft: null,
    recent: [],
    started: false,
    misspelled: ["sentense", "corecte", "كلمةة"],
    learned: [],
    bibtex: "", // what doi.org answers
    github: { ready: true, user: "me", files: ["main.tex"], sync: [], calls: [] }, // sync: answers of github_sync, or functions giving one
    zotero: null, // its answer (a list), null if closed, or "blocked"
    crossref: null, // its answer to a search; null: no internet
    records: [], // Crossref's records of known DOIs
    arxiv: "<feed></feed>",
    papers: [], // what OpenAlex finds
    latexdiff: false,
    pandoc: false,
    words: [], // arguments of export_word
    wordNotes: "", // its answer
    versions: [],
    changes: [], // arguments of build_changes
    exported: null, // result of prepare_export
    diskFull: false,
    slowRead: 0,
    closed: false,
    errors: [],
    opened: opened && at(opened),
  };
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = (app.page = await context.newPage());
  const press = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = (key, options) => press(KEYS[key] ?? key, options);
  page.on("pageerror", (e) => app.errors.push(e.message));

  let texlab;
  const commands = {
    async read_file({ path: p }) {
      const data = fs.readFileSync(p);
      if (app.slowRead) await new Promise((done) => setTimeout(done, app.slowRead));
      let text = null;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
      } catch {} // not UTF-8
      return { text, stamp: stamp(data) };
    },
    read_bytes: ({ path: p }) => ({ base64: fs.readFileSync(p).toString("base64") }),
    write_file({ path: p, contents, expected }) {
      if (app.diskFull) throw "disk full";
      if (expected && fs.existsSync(p) && stamp(fs.readFileSync(p)) !== expected) throw "conflict";
      fs.writeFileSync(p, contents);
      return stamp(contents);
    },
    // Root detection has its own Rust test; this only needs the simple cases.
    open_project({ dir: d }) {
      const found = fs.readdirSync(d, { recursive: true }).map(slashes).filter(isListed).sort();
      return { files: found, root: found.find((f) => f === "main.tex") ?? null };
    },
    unzip({ path: p }) {
      const out = p.replace(/\.zip$/, "");
      try {
        if (WINDOWS) (fs.mkdirSync(out), execFileSync(TAR, ["-xf", p, "-C", out], { stdio: "ignore" }));
        else execFileSync("/usr/bin/ditto", ["-x", "-k", p, out], { stdio: "ignore" });
      } catch {
        throw "not a readable zip file";
      }
      return out;
    },
    build({ path: p, texlive, trusted }) {
      app.builds.push(slashes(path.relative(dir, p)));
      app.engines.push({ texlive, trusted });
      const pdf = p.replace(/tex$/, "pdf");
      if (!tex) return { ok: false, pdf, log: "", ms: 0 };
      const args = ["--synctex", "--chatter", "minimal", "--print", "-Z", "continue-on-errors",
        "-Z", `search-path=${REPO}/src-tauri/texmf`, p];
      return new Promise((done) => execFile(tool("tectonic"), args, (err, out, log) => done({ ok: !err, pdf, log: log + out, ms: 0 })));
    },
    lsp_send({ message }) {
      if (!texlab) {
        const child = (texlab = spawn(tool("texlab"), [], { stdio: ["pipe", "pipe", "ignore"] }));
        child.stdin.on("error", () => {}); // it was killed
        child.on("exit", () => {
          if (texlab !== child) return;
          texlab = null;
          app.fire("lsp-exit").catch(() => {}); // window closed
        });
        let buf = Buffer.alloc(0);
        texlab.stdout.on("data", (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          for (;;) {
            const head = buf.indexOf("\r\n\r\n");
            if (head < 0) return;
            const end = head + 4 + Number(/Content-Length: (\d+)/.exec(buf.subarray(0, head))[1]);
            if (buf.length < end) return;
            app.fire("lsp", buf.subarray(head + 4, end).toString()).catch(() => {}); // window closed
            buf = buf.subarray(end);
          }
        });
      }
      texlab.stdin.write(`Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`);
    },
    take_opened() {
      const p = app.opened;
      app.opened = null;
      return p;
    },
    plugin_info: () => ({
      errors: [],
      snippets: [
        { trigger: "sec", body: "\\section{${1:title}}\n${2}" },
        { trigger: "item", body: "\\begin{itemize}\n\t\\item ${1}\n\\end{itemize}" },
        { trigger: "frac", body: "\\frac{${1}}{${2}}" },
      ],
    }),
    menu_key: ({ id }) => app.fire("menu", id),
    plugin_emit: (args) => (app.emitted.push(args), []),
    create_file({ path: p }) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, "", { flag: "wx" });
    },
    rename_path: ({ from, to }) => fs.renameSync(from, to),
    trash: ({ path: p }) => fs.renameSync(p, at(`trashed-${path.basename(p)}`)),
    read_draft() {
      app.started = true;
      return app.draft;
    },
    write_draft({ draft }) {
      app.draft = draft;
    },
    set_recent({ paths }) {
      app.recent = paths;
    },
    has_texlive: () => true,
    spell_check: ({ words, langs }) => words.filter((w) => app.misspelled.includes(w) && !app.learned.includes(w) && (w === "كلمةة") === langs.includes("ar")),
    spell_guesses: ({ word }) => (word === "sentense" ? ["sentence"] : []),
    spell_learn: ({ word }) => app.learned.push(word),
    fetch_bibtex({ doi }) {
      app.doi = doi;
      if (!app.bibtex) throw "doi.org doesn't know this DOI";
      return app.bibtex;
    },
    github_ready: () => app.github.ready,
    github_install() {
      if (app.github.offline) throw "no internet connection";
      app.github.ready = true;
    },
    github_user: () => app.github.user,
    github_login: () => new Promise((done, fail) => {
      app.github.accept = () => (app.github.user = "me", done());
      app.github.cancel = () => fail("cancelled");
      app.fire("github-code", "ABCD-1234");
    }),
    github_cancel_login: () => app.github.cancel?.(),
    github_logout: () => (app.github.user = null),
    github_preview: () => app.github.files,
    github_publish: (args) => (app.github.calls.push(args), `me/${args.name}`),
    github_sync({ keep }) {
      app.github.calls.push({ keep });
      const r = app.github.sync.shift();
      if (typeof r === "string") throw r;
      return typeof r === "function" ? r() : r;
    },
    github_invite: ({ user }) => (app.github.calls.push({ user }), "me/p"),
    github_clone({ repo, parent }) {
      app.github.calls.push({ repo });
      fs.cpSync(at("p"), path.join(parent, "cloned"), { recursive: true });
      return path.join(parent, "cloned");
    },
    github_open: ({ dir: d }) => (app.github.calls.push({ open: d }), null),
    search_zotero() {
      if (app.zotero === "blocked") throw "blocked";
      return app.zotero && JSON.stringify(app.zotero);
    },
    search_papers({ query, crossref }) {
      if (crossref && app.crossref) return JSON.stringify({ message: { items: app.crossref } });
      app.searched = query;
      if (crossref) throw "no internet connection"; // one service down is fine
      return JSON.stringify({ results: app.papers });
    },
    lookup_dois: ({ dois }) => ((app.lookedUp = dois), JSON.stringify({ message: { items: app.records } })),
    lookup_arxiv: () => app.arxiv,
    paste_image({ base64, ext }) {
      fs.writeFileSync(at(`pasted.${ext}`), Buffer.from(base64, "base64"));
      return at(`pasted.${ext}`);
    },
    add_image({ from, dir: d, stem }) { // naming has its own Rust test
      fs.mkdirSync(d, { recursive: true });
      fs.copyFileSync(from, path.join(d, `${stem}.png`));
      return `${stem}.png`;
    },
    latexdiff_ready: () => app.latexdiff,
    latexdiff_install() {
      app.latexdiff = true;
    },
    pandoc_ready: () => app.pandoc,
    pandoc_install() {
      app.pandoc = true;
    },
    export_word(args) {
      app.words.push(args);
      return app.wordNotes;
    },
    copy_pdf: ({ from, to }) => fs.copyFileSync(from, to),
    synctex_view: () => app.spot,
    synctex_edit(args) { // the reader has its own Rust tests
      app.synced = args;
      return app.source;
    },
    paper_versions: () => app.versions,
    build_changes(args) {
      app.changes.push(args);
      return { ok: true, same: false, log: "" };
    },
    prepare_export: () => app.exported,
    finish_export({ target }) {
      fs.writeFileSync(target, "zip");
    },
    "plugin:dialog|open": () => native(app.picks.shift()) ?? null,
    "plugin:dialog|save": () => native(app.picks.shift()) ?? null,
    "plugin:dialog|message"({ title, message }) {
      app.asked.push(title);
      app.lastMessage = message;
      return app.answers.shift() ?? "Cancel";
    },
    "plugin:window|destroy"() {
      app.closed = true;
    },
  };
  await page.exposeFunction("backend", async (name, args) => {
    try {
      return { value: (await commands[name]?.(args)) ?? null };
    } catch (e) {
      return { error: String(e) };
    }
  });
  await page.addInitScript(() => {
    const callbacks = {}, listeners = {};
    let next = 1;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      transformCallback: (fn) => ((callbacks[next] = fn), next++),
      unregisterCallback() {},
      async invoke(name, args = {}, options) {
        if (args instanceof Uint8Array) args = { base64: btoa(String.fromCharCode(...args)), ...options.headers }; // raw bytes
        if (name === "plugin:event|listen") {
          (listeners[args.event] ??= []).push(args.handler);
          return args.handler;
        }
        if (name === "plugin:menu|new") {
          window.contextItems = args.options.items;
          return [1, "menu"];
        }
        const { value, error } = await window.backend(name, args);
        if (error !== undefined) throw error;
        return value?.base64 ? Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)).buffer : value;
      },
    };
    window.fire = (event, payload) => (listeners[event] ?? []).forEach((id) => callbacks[id]({ event, id, payload }));
    window.listening = (event) => !!listeners[event];
    window.choose = (text) => {
      const item = window.contextItems.find((i) => i.text === text);
      window.contextItems = null;
      callbacks[item.handler.id]({ index: 0, message: "" });
    };
  });

  Object.assign(app, {
    fire: (event, payload = null) => page.evaluate(([e, p]) => window.fire(e, p), [event, payload]),
    menu: (id) => app.fire("menu", id),
    close: () => app.fire("tauri://close-requested"),
    drop: (name) => app.fire("tauri://drag-drop", { paths: [native(at(name))], position: { x: 1, y: 1 } }),
    text: () => page.$$eval(".cm-line", (lines) => lines.map((l) => l.textContent).join("\n")),
    /** The open file (its path above the editor) and the status bar's message. */
    status: () => page.evaluate(() => `${document.querySelector("#crumbs").title} ${document.querySelector("#status").textContent}`),
    /** Texts of the native context menu that opened; then pick one with choose(). */
    async contextMenu() {
      await until("context menu", () => page.evaluate(() => !!window.contextItems));
      return page.evaluate(() => window.contextItems.map((i) => i.text));
    },
    choose: (text) => page.evaluate((t) => window.choose(t), text),
    /** Paste text, HTML and files ([{name, type, base64}]) into the editor. */
    paste: ({ text = "", html = "", files = [] }) => page.evaluate(([text, html, files]) => {
      const data = new DataTransfer();
      if (text) data.setData("text/plain", text);
      if (html) data.setData("text/html", html);
      for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, [text, html, files]),
    /** Fill in the one-line question dialog. */
    async answer(text) {
      await page.fill("dialog[open] input[name=text]", text);
      await page.keyboard.press("Enter");
    },
    /** Start Midad again with the same settings, as after quitting or a crash. */
    async restart() {
      app.started = false;
      texlab?.kill();
      texlab = null;
      await page.reload();
      await ready();
    },
    crashTexlab: () => texlab.kill("SIGKILL"),
    popup: () => page.$$eval(".cm-tooltip-autocomplete li .cm-completionLabel", (l) => l.map((x) => x.textContent)),
    async type(text) {
      await page.focus(".cm-content");
      await page.keyboard.type(text, { delay: 15 });
    },
    async typeAtEnd(text) {
      await page.focus(".cm-content");
      await page.keyboard.press("Meta+ArrowDown");
      await app.type(text);
    },
    /** Put the cursor inside the first occurrence of `word`. */
    async cursorIn(word) {
      await page.evaluate((w) => {
        const content = document.querySelector(".cm-content");
        const walk = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        for (let n; (n = walk.nextNode()); ) {
          const i = n.data.indexOf(w);
          if (i < 0) continue;
          content.focus();
          return getSelection().collapse(n, i + 1);
        }
        throw new Error(`"${w}" is not in the editor`);
      }, word);
      await page.waitForTimeout(100); // CodeMirror reads the selection asynchronously
    },
    shows: (what) => until(`status shows ${what}`, async () => (await app.status()).includes(what) || (await app.status()),
      tex ? 240_000 : undefined), // Tectonic's first run downloads packages
    async open(name) {
      app.picks.push(at(name));
      await app.menu(isSource(name) || name.endsWith(".zip") ? "open" : "open-folder");
      if (isSource(name)) await app.shows(at(name));
    },
    async click(name) {
      await page.click(`#files button[data-path="${name}"]`);
    },
  });
  t.after(async () => {
    await context.close();
    texlab?.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); // the mkdtemp folder made above
    assert.deepEqual(app.errors, [], "uncaught errors in the page");
  });
  await page.goto(url);
  await ready();
  return app;

  async function ready() {
    await until("Midad has started", async () => app.started && (await page.evaluate(() => window.listening("opened") && window.listening("menu"))));
  }
}
