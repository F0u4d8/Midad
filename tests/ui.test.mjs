// Run: npm run build && npm run test:ui   (on macOS needs `npx playwright-core install webkit` once; on Windows it uses Edge)
import assert from "node:assert";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import { after, before, describe, test } from "node:test";
import { launch, start, stop, tool, until, WINDOWS, zip } from "./app.mjs";

before(start);
after(stop);

const DOC = "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n";
const PROJECT = {
  "p/main.tex": "\\documentclass{article}\n\\begin{document}\n\\section{A}\\label{sec:intro}\n\\input{chapters/one}\n\\end{document}\n",
  "p/chapters/one.tex": "% !TEX root = ../main.tex\nSee Section~\\ref{sec:intro}.\n",
  "p/refs.bib": "@book{knuth84,\n  title = {The TeXbook}\n}\n",
};
const openProject = async (app) => {
  await app.open("p");
  await app.shows("p/main.tex");
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const AUTOSAVE = 1300; // main.ts saves after 1 s

describe("Midad UI", { concurrency: 4 }, () => {
  test("untitled text is never dropped silently", async (t) => {
    const app = await launch(t);
    await app.type("essay");
    await app.menu("new");
    await until("asked", () => app.asked.length === 1);
    assert.equal(await app.text(), "essay");
    await app.close();
    await until("asked again", () => app.asked.length === 2);
    assert(!app.closed);

    app.answers.push("Save As…");
    app.picks.push(app.at("essay.tex"));
    await app.menu("new");
    await until("new document", async () => (await app.text()) === "");
    assert.equal(app.read("essay.tex"), "essay");

    await app.type("junk");
    app.answers.push("Don't Save");
    await app.close();
    await until("closed", () => app.closed);
  });

  test("a failed save blocks switching and closing", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    app.diskFull = true;
    await app.typeAtEnd("PRECIOUS");
    await app.click("refs.bib");
    await until("asked", () => app.asked.length === 1);
    await app.close();
    await until("asked again", () => app.asked.length === 2);
    assert(!app.closed);
    assert.match(await app.text(), /PRECIOUS/);
    app.diskFull = false;
    await app.click("refs.bib");
    await app.shows("p/refs.bib");
    assert.match(app.read("p/main.tex"), /PRECIOUS/);
  });

  test("changes made by other programs are not overwritten", async (t) => {
    const app = await launch(t, { "a.tex": DOC });
    await app.open("a.tex");
    app.write("a.tex", DOC + "% GIT1\n");
    await app.typeAtEnd("mine1");
    await until("asked", () => app.asked.length === 1);
    await wait(AUTOSAVE);
    assert.equal(app.asked.length, 1);
    assert.match(app.read("a.tex"), /GIT1/);

    app.answers.push("Keep My Version");
    await app.menu("save");
    await until("mine saved", () => app.read("a.tex").includes("mine1"));

    app.write("a.tex", DOC + "% GIT2\n");
    app.answers.push("Reload");
    await app.typeAtEnd("mine2");
    await until("reloaded", async () => (await app.text()).includes("GIT2"));
    assert.doesNotMatch(await app.text(), /mine2/);

    app.write("a.tex", DOC + "% GIT3\n");
    await app.fire("tauri://focus");
    await until("reloaded on focus", async () => (await app.text()).includes("GIT3"));
    const asked = app.asked.length;
    await app.typeAtEnd("mine3");
    await until("saved", () => app.read("a.tex").includes("mine3"));
    assert.equal(app.asked.length, asked);
  });

  test("typing while another file loads is saved to the right file", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    app.slowRead = 600;
    await app.click("refs.bib");
    await app.type("LATE");
    await app.shows("p/refs.bib");
    assert.match(app.read("p/main.tex"), /LATE/);
    assert.doesNotMatch(app.read("p/refs.bib"), /LATE/);

    await app.click("main.tex");
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await wait(800); // the slower first click must not win afterwards
    assert.match(await app.status(), /one\.tex/);

    app.slowRead = 0;
    await app.click("main.tex");
    await app.shows("p/main.tex");
    await app.menu("undo");
    await until("undo works after switching files", async () => !(await app.text()).includes("LATE"));
  });

  test("line endings and old encodings", async (t) => {
    const app = await launch(t, {
      "windows.tex": DOC.replace(/\n/g, "\r\n"),
      "arabic.tex": Buffer.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]), // مرحبا in Windows-1256
    });
    await app.open("windows.tex");
    await app.typeAtEnd("x");
    await until("saved", () => app.read("windows.tex").endsWith("\r\nx"));
    assert.doesNotMatch(app.read("windows.tex"), /[^\r]\n/);
    app.answers.push("Arabic (Windows-1256)");
    await app.open("arabic.tex");
    assert.equal(await app.text(), "مرحبا");
  });

  test("opens a zip, a folder and a file handed over by Finder", async (t) => {
    const app = await launch(t, { "launch.tex": DOC, "src/main.tex": DOC, "other/chap.tex": "text\n", "bad.zip": "no" }, { opened: "launch.tex" });
    await app.shows("launch.tex");
    zip(app.at("src"), app.at("paper.zip"));
    await app.drop("paper.zip");
    await app.shows("paper/main.tex");
    await app.drop("bad.zip");
    await app.shows("Couldn't open bad.zip");

    app.opened = app.at("other") + "/"; // as macOS gives folders
    await app.fire("opened");
    await app.page.waitForSelector('#files button[data-path="chap.tex"]');
    assert.match(await app.page.textContent("#files"), /^other/);
    await app.click("chap.tex");
    await app.shows(app.at("other/chap.tex")); // not other//chap.tex
    await until("builds this project, not the previous one", () => app.builds.at(-1) === "other/chap.tex" || app.builds.at(-1));

    await app.menu("new");
    await app.type("new");
    app.picks.push(app.at("other/new.tex"));
    await app.menu("save");
    await app.shows("other/new.tex");
  });

  test("a new document leaves the old project behind; the Build button builds it", async (t) => {
    const app = await launch(t, { "p/main.tex": DOC, "empty/refs.bib": "" }, { tex: true });
    const pages = () => app.page.$$eval("#pdf .page", (p) => p.length);
    const build = () => app.page.click("#build");
    await openProject(app);
    await app.shows("Built in");
    await until("old PDF", async () => (await pages()) > 0);

    for (const item of ["new", "template-article"]) {
      await app.menu(item);
      await until("no old PDF", async () => (await pages()) === 0);
      assert.equal(await app.page.locator("#files button, #tabs .tab").count(), 1, "no old files, one new tab");
      assert(await app.page.isVisible("#no-folder"));
      assert(await app.page.isVisible("#no-pdf"));
      assert.doesNotMatch(await app.status(), /Built|main\.tex/);
    }
    assert(app.emitted.some((e) => e.event === "open" && !e.data.path && e.data.text === ""), "plugins count the new text");
    const before = app.builds.length;
    app.picks.push(app.at("fresh.tex")); // an untitled document: Build asks where to save it
    await build();
    await app.shows("fresh.tex");
    await app.shows("Built in");
    assert.deepEqual([...new Set(app.builds.slice(before))], ["fresh.tex"]);
    await until("new PDF", async () => (await pages()) > 0);
    assert(!(await app.page.isVisible("#no-pdf")));

    const again = app.builds.length;
    await build();
    await until("built again", () => app.builds.length === again + 1);

    app.picks.push(app.at("empty")); // a folder without a main document
    await app.menu("open-folder");
    await app.page.waitForSelector('#files button[data-path="refs.bib"]');
    await until("no PDF of the other paper", async () => (await pages()) === 0);
    assert(await app.page.isVisible("#side"));

    // New while the old paper is still building: its PDF must not appear afterwards.
    app.picks.push(app.at("p"));
    await app.menu("open-folder");
    await app.shows("Building");
    await app.menu("new");
    await wait(4000);
    assert.equal(await pages(), 0);
    assert.doesNotMatch(await app.status(), /Buil/);
  });

  test("snippets complete words, not commands or prose", async (t) => {
    const app = await launch(t);
    const typed = async (text) => {
      app.answers.push("Don't Save");
      await app.menu("new");
      await until("empty", async () => (await app.text()) === "");
      app.answers.length = 0;
      await app.type(text);
    };
    await typed("sec");
    await until("popup", async () => (await app.popup()).join() === "sec");
    await wait(100); // CodeMirror ignores Enter for 75 ms after the popup opens
    await app.page.keyboard.press("Enter");
    await until("snippet inserted", async () => (await app.text()).startsWith("\\section{title}"));
    for (const text of ["\\item", "\\frac", "the item"]) {
      await typed(text);
      await wait(400);
      assert.deepEqual(await app.popup(), [], text);
      await app.page.keyboard.press("Enter");
      assert.equal(await app.text(), text + "\n");
    }
  });

  test("texlab: completion, rename across files, go to definition", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await until("rename finds the label", async () => {
      await app.cursorIn("sec:intro");
      await app.menu("rename");
      await wait(300);
      return !!(await app.page.$(".cm-lsp-rename-panel input"));
    });
    const input = app.page.locator(".cm-lsp-rename-panel input");
    assert.equal(await input.inputValue(), "sec:intro");
    await input.fill("sec:start");
    await input.press("Enter");
    await until("renamed in both files", () =>
      app.read("p/chapters/one.tex").includes("\\ref{sec:start}") && app.read("p/main.tex").includes("\\label{sec:start}"));

    await app.typeAtEnd("\\ref{sec");
    await until("label completion", async () => (await app.popup()).includes("sec:start") || (await app.popup()));
    await app.page.keyboard.press("Escape");

    await app.cursorIn("sec:start");
    await app.menu("definition");
    await app.shows("p/main.tex");

    await app.cursorIn("section"); // where Go to Definition leaves the cursor
    await app.menu("rename");
    await app.shows("Put the cursor on a label");
    assert.equal(await app.page.$(".cm-lsp-rename-panel"), null);

    await app.typeAtEnd("$\\sqrt{x}$");
    await app.page.hover(".cm-line >> text=sqrt");
    await until("symbol image", () => app.page.$eval(".cm-lsp-hover-tooltip img", (i) => i.naturalWidth > 0).catch(() => "no image"));
  });

  test("a dialog takes typing with the cursor at the end of a wrapped line", async (t) => {
    const app = await launch(t, { "a.tex": DOC.replace("Hello", "Hello ".repeat(60)) });
    await app.open("a.tex");
    await app.cursorIn("Hello");
    await app.page.keyboard.press("Meta+ArrowRight");
    await app.menu("add-doi");
    await wait(500); // the caret moved a moment after the dialog opened
    await app.page.keyboard.type("abc");
    assert.equal(await app.page.inputValue("dialog[open] input"), "abc");
    await app.page.keyboard.press("Escape");

    await app.cursorIn("Hello");
    await app.page.keyboard.press("Meta+ArrowRight");
    await app.menu("find");
    await wait(500);
    await app.page.keyboard.type("abc");
    assert.equal(await app.page.inputValue(".cm-search [name=search]"), "abc");
  });

  test("texlab's error goes away once the text is corrected", async (t) => {
    const app = await launch(t, { "a.tex": DOC.replace("Hello", "\\section{A}\\label{sec:start}") });
    await app.open("a.tex");
    const errors = () => app.page.$$eval(".cm-lintRange-error", (e) => e.map((x) => x.textContent));
    await app.typeAtEnd("\\ref{sec:st");
    await until("marked", async () => (await errors()).includes("sec:st") || (await errors()));
    await app.page.keyboard.press("Escape"); // no completion: it would send the text itself
    await app.page.keyboard.type("art");
    await app.page.keyboard.press("Escape");
    await until("not marked", async () => (await errors()).length === 0 || (await errors()), 5000);

    app.crashTexlab(); // typed while it is away: it gets the text when it is back
    await app.page.keyboard.press("Meta+ArrowRight");
    await app.page.keyboard.type("\\ref{nope}");
    await until("marked again", async () => (await errors()).includes("nope") || (await errors()), 30_000);
  });

  test("texlab comes back after a crash, with the open file", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await app.typeAtEnd("\\label{sec:unsaved}\\ref{sec");
    await until("completion", async () => (await app.popup()).includes("sec:unsaved") || (await app.popup()));
    await app.page.keyboard.press("Escape");
    app.crashTexlab();
    await until("definition works again", async () => {
      await app.cursorIn("sec:intro");
      await app.menu("definition");
      await wait(500);
      return (await app.status()).includes("p/main.tex");
    }, 30_000); // it waits up to 10 s before restarting
  });

  test("macOS doesn't correct what is typed in Replace and Rename", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    const plain = (selector) => app.page.$eval(selector, (i) => {
      i.focus();
      return [i.spellcheck, i.getAttribute("autocorrect"), i.getAttribute("autocapitalize")];
    });
    await app.menu("find");
    assert.deepEqual(await plain(".cm-search [name=replace]"), [false, "off", "off"]);
    await until("rename asks", async () => {
      await app.cursorIn("sec:intro");
      await app.menu("rename");
      await wait(300);
      return !!(await app.page.$(".cm-lsp-rename-panel input"));
    });
    assert.deepEqual(await plain(".cm-lsp-rename-panel input"), [false, "off", "off"]);
  });

  test("builds, shows the PDF and reports problems", async (t) => {
    const app = await launch(t, {
      "good.tex": DOC,
      "bad.tex": DOC.replace("Hello", "\\oops Hello \\ref{nope}"),
      "eps.tex": DOC.replace("\n", "\n\\usepackage{graphicx}\n").replace("Hello", "\\includegraphics{a.eps}\\includegraphics{gone.png}"),
      "a.eps": "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\nshowpage\n",
      "ieee.tex": DOC.replace("{article}", "[conference]{IEEEtran}").replace("Hello", "Hello \\textbf{bold} \\textsc{Caps}"),
    }, { tex: true });
    const pages = () => app.page.$$eval("#pdf .page canvas", (c) => c.length);
    await app.open("good.tex");
    await app.shows("Built in");
    await until("page drawn", async () => (await pages()) === 1);

    await app.open("bad.tex");
    await app.shows("Built with 1 error: bad.tex:3: Undefined control sequence \\oops");
    await app.shows("Undefined: \\ref{nope}");
    await until("error underlined", async () => (await app.page.$$eval(".cm-lintRange-error", (e) => e.map((x) => x.textContent))).includes("\\oops"));
    await until("page still drawn despite the error", async () => (await pages()) === 1);
    await app.menu("preview");
    await app.menu("log");
    assert(await app.page.isVisible("#log"));
    await app.menu("preview");
    await app.menu("log");

    await app.open("eps.tex");
    await app.shows("Built with 2 errors");
    const log = await app.page.textContent("#log");
    assert.match(log, /EPS images are not supported/);
    assert.match(log, /gone\.png: image file not found/);

    await app.open("ieee.tex");
    await app.shows("Built in");
    assert.doesNotMatch(await app.page.textContent("#log"), /Font shape .* undefined/);
  }, { timeout: 900_000 });

  test("marks an error in the file opened from the Problems list", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/chapters/one.tex": "One.\n\nThe \\oops here.\n" }, { tex: true });
    const marked = () => app.page.$$eval(".cm-lintRange-error", (e) => e.map((x) => x.textContent));
    await openProject(app);
    await app.shows("Built with 1 error");
    const builds = app.builds.length;
    await app.page.click("#counts");
    await app.page.click("#problems button.error");
    await app.shows("one.tex");
    await until("cursor on the error", async () => /^Ln 3,/.test(await app.page.textContent("#cursor")));
    await until("marked", async () => (await marked()).join() === "\\oops" || (await marked()));
    assert.equal(app.builds.length, builds, "without building again");
    await app.click("main.tex");
    await app.shows("p/main.tex");
    assert.deepEqual(await marked(), [], "not in another file");
  }, { timeout: 300_000 });

  test("an editor width from before 0.4.0 is not used", async (t) => {
    const app = await launch(t, { "a.tex": DOC });
    await app.page.evaluate(() => localStorage.setItem("width-editor", "0.25")); // was a share of the whole window
    await app.restart();
    const [editor, preview] = await app.page.evaluate(() => ["#editor", "#preview"].map((s) => document.querySelector(s).getBoundingClientRect().width));
    assert(editor > 0.8 * preview, `${editor} beside ${preview}`);
  });

  test("dragging the bars resizes the panels and the PDF", async (t) => {
    const app = await launch(t, { "p/main.tex": DOC }, { tex: true });
    await openProject(app);
    await app.shows("Built in");
    const width = (s) => app.page.$eval(s, (e) => e.getBoundingClientRect().width);
    const drag = async (label, by) => {
      const b = await (await app.page.$(`.split[aria-label="${label}"]`)).boundingBox();
      await app.page.mouse.move(b.x, 300);
      await app.page.mouse.down();
      await app.page.mouse.move(b.x + by / 2, 300);
      await app.page.mouse.move(b.x + by, 300);
      await app.page.mouse.up();
    };
    await until("page drawn", async () => !!(await app.page.$("#pdf .page canvas")));
    const [editor, page] = [await width("#editor"), await width("#pdf .page")];
    await drag("Editor width", -250);
    assert(Math.abs((await width("#editor")) - editor + 250) < 3);
    await until("bigger page", async () => (await width("#pdf .page")) > page + 200 || (await width("#pdf .page")));
    const side = await width("#side");
    await drag("Sidebar width", 60);
    assert(Math.abs((await width("#side")) - side - 60) < 3);
    await drag("Editor width", 2000);
    assert((await width("#preview")) >= 199, "the PDF never disappears");
    await drag("Editor width", -300);
    const kept = await width("#editor");
    await app.restart();
    assert(Math.abs((await width("#editor")) - kept) < 3);
    await app.page.dblclick('.split[aria-label="Editor width"]', { position: { x: 0, y: 300 } });
    await until("reset", async () => Math.abs((await width("#editor")) - editor) < 40 || (await width("#editor")));
    await app.menu("preview");
    await until("editor fills the window", async () => (await width("#editor")) > 850);
  });

  test("tabs, views, search, palette and problems", async (t) => {
    const app = await launch(t, PROJECT);
    const { page } = app;
    const tabs = () => page.$$eval(".tab > [data-ext]", (b) => b.map((x) => x.textContent).join());
    const active = () => page.textContent("#tabs .active > [data-ext]");
    await openProject(app);
    await app.click("chapters/one.tex");
    await app.shows("one.tex");
    await app.click("refs.bib");
    await app.shows("refs.bib");
    assert.equal(await tabs(), "main.tex,one.tex,refs.bib");
    assert.equal(await page.textContent("#language"), "BibTeX");
    await page.click('[aria-label="Close refs.bib"]');
    await until("previous tab", async () => (await active()) === "one.tex");
    await app.typeAtEnd("more");
    await page.click('[aria-label="Close one.tex"]'); // closing saves
    await until("last tab", async () => (await tabs()) === "main.tex");
    assert.match(app.read("p/chapters/one.tex"), /more/);

    await page.click('[aria-label="Search"]');
    await page.fill("#search", "TEXBOOK");
    await page.click("#found button");
    await app.shows("refs.bib");
    await until("at the match", async () => /^Ln 2,/.test(await page.textContent("#cursor")));
    await page.click('[aria-label="Search"]');
    assert(!(await page.isVisible("#side")), "a second click hides the sidebar");
    await page.click('[aria-label="Explorer"]');
    assert(await page.isVisible("#files"));

    await app.menu("go-to-file");
    await page.keyboard.type("chap one");
    await page.keyboard.press("Enter");
    await app.shows("one.tex");
    await app.menu("palette");
    await page.keyboard.type("show problems");
    await page.keyboard.press("Enter");
    await until("panel", () => page.isVisible("#problems"));
    await page.click('[data-panel="log"]');
    assert((await page.isVisible("#log")) && !(await page.isVisible("#problems")));
    await page.click("#close-panel");
    assert(!(await page.isVisible("#panel")));
  });

  test("math stays left to right in Arabic lines", async (t) => {
    const app = await launch(t, { "ar.tex": "نص عربي مع معادلة $E = mc^2$ في السطر\n" });
    await app.open("ar.tex");
    const x = await app.page.evaluate(() => {
      const walk = document.createTreeWalker(document.querySelector(".cm-line[dir=rtl]"), NodeFilter.SHOW_TEXT);
      const at = [];
      for (let n; (n = walk.nextNode()); ) {
        for (let i = 0; i < n.data.length; i++) {
          if (n.data[i] !== "$") continue;
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          at.push(r.getBoundingClientRect().x);
        }
      }
      return at;
    });
    assert(x.length === 2 && x[1] - x[0] > 50, `$ signs at ${x}`);
  });

  test("reopens the last project, file and line; keeps recent files", async (t) => {
    const app = await launch(t, { ...PROJECT, "a.tex": DOC });
    await app.open("a.tex");
    await openProject(app);
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await app.cursorIn("Section");
    await until("session stored", () => app.page.evaluate(() => JSON.parse(localStorage.session ?? "{}").line === 2));
    await app.restart();
    await app.shows("p/chapters/one.tex");
    await app.type("X");
    await until("cursor back on its line", () => /^XSee/m.test(app.read("p/chapters/one.tex")));
    assert.equal(app.builds.at(-1), "p/main.tex");
    assert.deepEqual(app.recent, [app.at("p"), app.at("a.tex")]);

    fs.renameSync(app.at("a.tex"), app.at("moved.tex"));
    await app.fire("recent", app.at("a.tex"));
    await until("missing file leaves the list", () => app.recent.length === 1);

    app.opened = app.at("moved.tex"); // opened from Finder: that wins over the last project
    await app.restart();
    await app.shows("moved.tex");
    assert(!(await app.page.isVisible("#files")));
  });

  test("recovers unsaved text after a crash", async (t) => {
    const app = await launch(t, { "a.tex": DOC });
    await app.type("precious draft");
    await until("draft kept", () => app.draft?.includes("precious draft"));
    await app.restart();
    await until("recovered", async () => (await app.text()) === "precious draft");
    app.answers.push("Save As…");
    app.picks.push(app.at("draft.tex"));
    await app.menu("new");
    await until("draft removed once saved", () => app.draft === null);
    assert.equal(app.read("draft.tex"), "precious draft");

    app.draft = JSON.stringify({ path: app.at("a.tex"), text: "mine", stamp: "older" }); // the file changed since
    app.answers.push("Cancel");
    await app.restart();
    await until("asks before overwriting", () => app.asked.at(-1) === "File changed on disk");
    assert.equal(await app.text(), "mine");
    assert.equal(app.read("a.tex"), DOC);
  });

  test("settings: font size, autosave off, TeX Live", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.menu("settings");
    await app.page.fill("input[name=fontSize]", "20");
    await app.page.uncheck("input[name=autosave]");
    assert(await app.page.isDisabled("input[name=trusted]"));
    assert(!(await app.page.isVisible("#no-texlive")));
    await app.page.check("input[name=texlive]");
    await app.page.check("input[name=trusted]");
    await app.page.click("#settings footer button");
    assert.equal(await app.page.$eval(".cm-scroller", (e) => getComputedStyle(e).fontSize), "20px");
    await until("rebuilt with the new engine", () => app.engines.at(-1).texlive && app.engines.at(-1).trusted);

    await app.typeAtEnd("LATER");
    await wait(AUTOSAVE);
    assert.doesNotMatch(app.read("p/main.tex"), /LATER/);
    assert.match(app.draft, /LATER/);
    await app.click("refs.bib");
    await until("asked", () => app.asked.length === 1);
    assert.match(await app.text(), /LATER/);
    await app.menu("save");
    await until("saved", () => app.read("p/main.tex").includes("LATER"));
    await until("draft gone", () => app.draft === null);

    await app.typeAtEnd("DROPPED");
    app.answers.push("Don't Save");
    await app.click("refs.bib");
    await app.shows("p/refs.bib");
    await app.click("main.tex");
    await app.shows("p/main.tex");
    assert.doesNotMatch(await app.text(), /DROPPED/);
    await app.restart();
    assert.equal(await app.page.$eval(".cm-scroller", (e) => getComputedStyle(e).fontSize), "20px");
  });

  test("spelling: underlines, corrects and learns", { skip: WINDOWS && "not on Windows yet" }, async (t) => {
    const app = await launch(t, { "a.tex": DOC.replace("Hello", "A sentense with \\label{sentense} and كلمةة and corecte.") });
    const marked = () => app.page.$$eval(".cm-misspelled", (e) => e.map((x) => x.textContent).join());
    await app.open("a.tex");
    await until("underlined", async () => (await marked()) === "sentense,كلمةة,corecte" || (await marked()));
    await app.page.click(".cm-misspelled", { button: "right" });
    assert.deepEqual(await app.contextMenu(), ["sentence", "Add “sentense” to macOS Dictionary"]);
    await app.choose("sentence");
    await until("corrected", async () => (await app.text()).includes("A sentence with \\label{sentense}"));
    await app.menu("spelling");
    assert.equal((await app.contextMenu())[0], "No suggestions");
    await app.choose("Add “كلمةة” to macOS Dictionary");
    await until("learned", async () => (await marked()) === "corecte" || (await marked()));
    assert.deepEqual(app.learned, ["كلمةة"]);
    await app.menu("settings");
    await app.page.uncheck("input[name=spell-en]");
    await app.page.uncheck("input[name=spell-fr]");
    await until("off", async () => (await marked()) === "" || (await marked()));
  });

  test("Windows: menu shortcuts reach the menu, browser shortcuts do nothing", { skip: !WINDOWS }, async (t) => {
    const app = await launch(t, { "a.tex": DOC });
    await app.open("a.tex");
    const side = () => app.page.$eval("#side", (e) => e.hidden);
    await app.page.focus(".cm-content");
    await app.page.keyboard.press("Control+Alt+s");
    await until("hidden", side);
    await app.page.keyboard.press("F5");
    await wait(300);
    assert.equal(await side(), true, "reloaded");
    const builds = app.builds.length;
    await app.page.keyboard.press("Control+b");
    await until("built", () => app.builds.length === builds + 1);
    await app.page.keyboard.press("Control+p");
    await until("Go to File", () => app.page.$eval("#palette", (d) => d.open));
  });

  test("outline follows \\input and jumps to sections", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/chapters/one.tex": "text\n\n\\subsection{Deep}\n" });
    await openProject(app);
    const headings = () => app.page.$$eval("#outline button", (b) => b.map((x) => x.textContent).join());
    await until("outline", async () => (await headings()) === "A,Deep" || (await headings()));
    await app.page.click("#outline button:nth-of-type(2)");
    await app.shows("p/chapters/one.tex");
    await app.type("% here\n");
    assert.match(await app.text(), /^text\n\n% here\n\\subsection/);
    await app.typeAtEnd("\\section{New}");
    await until("updates while typing", async () => (await headings()) === "A,Deep,New" || (await headings()));
  });

  test("sidebar: create, rename, trash and preview", async (t) => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const app = await launch(t, { ...PROJECT, "p/fig.png": png, "p/old.eps": "x" });
    const item = (name) => `#files [data-path="${name}"]`;
    await openProject(app);

    await app.page.click("#files h2 button");
    await app.answer("chapters/two");
    await app.shows("p/chapters/two.tex");
    await app.type("two");
    await app.page.click(item("chapters"), { button: "right" });
    await app.contextMenu();
    await app.choose("Rename…");
    await app.answer("parts");
    await app.shows("p/parts/two.tex");
    assert.equal(app.read("p/parts/two.tex"), "two");
    assert(!fs.existsSync(app.at("p/chapters")));
    await app.type("more ");
    await until("saves under the new name", async () => app.read("p/parts/two.tex").includes("more") ||
      { disk: app.read("p/parts/two.tex"), editor: await app.text(), status: await app.status(), asked: app.asked });

    await app.page.click(item("parts/two.tex"), { button: "right" });
    await app.contextMenu();
    const move = WINDOWS ? "Move to Recycle Bin" : "Move to Trash";
    app.answers.push(move);
    await app.choose(move);
    await app.shows("p/main.tex");
    await wait(AUTOSAVE);
    assert(!fs.existsSync(app.at("p/parts/two.tex")) && fs.existsSync(app.at("trashed-two.tex")));
    assert.equal(await app.page.$(item("parts/two.tex")), null);

    await app.click("fig.png");
    await until("image shown", () => app.page.$eval("dialog.image img", (i) => i.naturalWidth === 1).catch(() => false));
    await app.page.keyboard.press("Escape");
    await app.click("old.eps");
    await app.shows("EPS images can't be previewed");
    assert.match(await app.status(), /p\/main\.tex/);
  });

  test("adds a citation from a DOI", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/main.tex": DOC.replace("Hello", "Hello \\cite{knuth84}\n\\bibliography{refs}") });
    await openProject(app);
    const add = async (doi) => {
      await app.menu("add-doi");
      await app.answer(doi);
    };
    await add("nothing like this");
    await app.shows("No paper found");
    assert.equal(app.searched, "nothing like this");
    await app.cursorIn("knuth84");
    await app.page.keyboard.press("Alt+ArrowRight");
    app.bibtex = "@article{Doe_2021, title={Cats}, DOI={10.1234/x}, year={2021} }";
    await add("https://doi.org/10.1234/x");
    await until("cited", async () => (await app.text()).includes("\\cite{knuth84,Doe_2021}") || (await app.text()));
    assert.match(app.read("p/refs.bib"), /knuth84[^]*@article\{Doe_2021,\n  title = \{Cats\},\n  doi = \{10\.1234\/x\}/);
    await add("10.1234/x");
    await app.shows("Already had Doe_2021");
    assert.equal(app.read("p/refs.bib").match(/Doe_2021/g).length, 1);
    app.papers = [
      { doi: "https://doi.org/10.1234/other", display_name: "Dogs" },
      { doi: "https://doi.org/10.1234/x", display_name: "Cats", publication_year: 2021, authorships: [{ author: { display_name: "Jane Doe" } }] },
    ];
    await add("cats doe");
    await app.page.click('dialog.pick button:has-text("Jane Doe · 2021")');
    await app.shows("Already had Doe_2021");
    app.bibtex = "";
    await add("10.1234/unknown");
    await app.shows("doi.org doesn't know this DOI");
  });

  test("cites from Zotero and from dropped PDFs", async (t) => {
    const app = await launch(t, { ...PROJECT, "paper.tex": "\\documentclass{article}\\title{A Long Study of Efficient Cats}\\author{J. Doe}\\begin{document}\\maketitle\nSee 10.1234/cited and 10.1234/own here.\n\\end{document}", "figure.png": "x" });
    await promisify(execFile)(tool("tectonic"), ["--chatter", "minimal", app.at("paper.tex")]);
    await openProject(app);
    app.zotero = [{ meta: { parsedDate: "1984" }, data: { title: "The TeXbook", creators: [{ firstName: "Donald", lastName: "Knuth" }] },
      bibtex: "\n@book{knuth_texbook_1984,\n\ttitle = {The {TeXbook}},\n\tannote = {private},\n\tyear = {1984},\n}\n" }];
    await app.menu("add-doi");
    await app.answer("texbook");
    await app.page.click('dialog.pick button:has-text("In your Zotero library")');
    await app.shows("Added knuth_texbook_1984 in refs.bib");
    assert.match(app.read("p/refs.bib"), /@book\{knuth_texbook_1984,\n  title = \{The \{TeXbook\}\},\n  year = \{1984\}\n\}/);
    assert.equal(app.doi, undefined);

    // The first DOI on the page is a cited paper's: its title isn't the PDF's.
    app.zotero = "blocked";
    app.answers.push("Cite");
    Object.defineProperty(app, "bibtex", { get: () => `@article{K, title={${app.doi === "10.1234/own" ? "A Long Study of {Efficient} Cats" : "Something Else"}}, DOI={${app.doi}}, year={2020}}` });
    await app.drop("paper.pdf");
    await app.shows("Added K in refs.bib");
    assert.equal(app.doi, "10.1234/own");
    assert.doesNotMatch(app.read("p/refs.bib"), /cited/);

    // No DOI fits: the title is searched for, and Zotero's setting is explained.
    Object.defineProperty(app, "bibtex", { value: "@article{Z, title={Other}, year={2021}}" });
    app.papers = [{ doi: "https://doi.org/10.1234/z", display_name: "Other" }];
    app.answers.push("Cite");
    await app.drop("paper.pdf");
    await app.page.waitForSelector("dialog[open] input[name=text]");
    assert.equal(await app.page.inputValue("dialog[open] input[name=text]"), "A Long Study of Efficient Cats");
    await app.page.keyboard.press("Enter");
    await app.page.waitForSelector('dialog.pick button:has-text("Allow other applications")');
    await app.page.click('dialog.pick button:has-text("Other")');
    await app.shows("Added Z in refs.bib");

    app.answers.push("Insert as Figure");
    await app.drop("paper.pdf");
    await app.shows("Added figures/paper.png"); // the stand-in names every image .png
  });

  test("export warns about problems first", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    app.exported = { ok: true, log: "error: main.tex:3: gone.png: image file not found.\n", files: ["main.tex"], outside: ["/x/shared.sty"] };
    await app.menu("export");
    await app.shows("Export cancelled");
    assert.match(app.lastMessage, /gone\.png[^]*outside the project folder: \/x\/shared\.sty/);
    app.exported = { ok: true, log: "", files: ["main.tex", "refs.bib"], outside: [] };
    app.picks.push(app.at("out.zip"));
    await app.menu("export");
    await app.shows("Exported 2 files to out.zip");
    assert.equal(app.asked.length, 1);
    assert(fs.existsSync(app.at("out.zip")));
  });

  test("exports to PDF and Word", async (t) => {
    const app = await launch(t, { ...PROJECT, "good.tex": DOC }, { tex: true });
    await app.open("good.tex");
    app.picks.push(app.at("copy.pdf"));
    await app.menu("export-pdf");
    await app.shows("Exported copy.pdf");
    assert.match(app.read("copy.pdf"), /^%PDF/);

    await app.menu("export-word");
    await until("asked before downloading", () => app.asked.at(-1) === "Set Up Word Export");
    assert(!app.pandoc);
    app.answers.push("Download");
    app.picks.push(app.at("out.docx"));
    // Asked again until the export before has ended, but not after: "Still exporting" would hide "Exported".
    await until("exported", async () => (app.answers.length && (await app.menu("export-word")), app.words.length === 1));
    await app.shows("Exported out.docx");
    assert.equal(app.words[0].path, app.at("good.tex"));
    app.wordNotes = "Left out: a drawing";
    app.picks.push(app.at("out.docx"));
    await until("exported again", async () => (app.picks.length && (await app.menu("export-word")), app.words.length === 2));
    await app.shows("some things couldn't be converted");
    assert.equal(await app.page.textContent("#log"), "Left out: a drawing");
  });

  test("double-click a word in the PDF selects it in the source", async (t) => {
    const app = await launch(t, { "p/main.tex": DOC.replace("Hello", "\\input{part}"), "p/part.tex": "The cat sat, then the cat ran away.\n" }, { tex: true });
    await openProject(app);
    await app.shows("Built in");
    app.source = { file: app.at("p/part.tex"), line: 1 };
    let spot;
    await until("text drawn", async () => !!(spot = await app.page.evaluate(() => {
      const walk = document.createTreeWalker(document.querySelector("#pdf .textLayer") ?? document.createElement("p"), NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode()); ) {
        const i = n.data.indexOf("cat ran");
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 3);
        const b = r.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      }
      return null;
    })));
    await app.page.mouse.dblclick(spot.x, spot.y);
    await app.shows("p/part.tex");
    await until("the second cat is selected", () => app.page.evaluate(() => {
      const s = getSelection();
      const line = s.anchorNode?.parentElement?.closest(".cm-line");
      return !!line && s.toString() === "cat" && s.getRangeAt(0).startOffset > 10;
    }));
  });

  test("Show Cursor in PDF marks the place", async (t) => {
    const app = await launch(t, { "p/main.tex": DOC }, { tex: true });
    await openProject(app);
    await app.shows("Built in");
    await until("page drawn", async () => (await app.page.$$("#pdf .page canvas")).length === 1);
    app.spot = { page: 1, x: 100, y: 200, w: 300, h: 20 };
    await app.menu("sync-pdf");
    const flash = await app.page.waitForSelector(".sync-flash", { state: "attached", timeout: 5000 });
    const [x, y, w, h] = await flash.evaluate((f) => [f.style.left, f.style.top, f.style.width, f.style.height].map(parseFloat));
    const scale = w / 300;
    assert(scale > 0.2);
    for (const [got, want] of [[x, 100], [y, 200], [h, 20]]) assert(Math.abs(got / scale - want) < 0.5, `${got / scale} is not ${want}`);
    assert.doesNotMatch(await app.status(), /Sync failed/);
  }, { timeout: 300_000 });

  test("pasted cells become a table, images become figures", async (t) => {
    const png = fs.readFileSync(new URL("../src-tauri/icons/32x32.png", import.meta.url));
    const app = await launch(t, { ...PROJECT, "My plot.png": png });
    await openProject(app);
    await app.cursorIn("chapters/one");
    await app.page.keyboard.press("Meta+ArrowRight");
    await app.paste({ text: "x\ty\n1\t2\n", html: "<table><tr><td>x" });
    await until("table", async () => (await app.text()).includes("\\begin{tabular}{rr}") || (await app.text()));
    assert.match(await app.text(), /x & y \\\\/);
    await app.page.keyboard.type("Results");
    await app.page.keyboard.press("Tab");
    await app.page.keyboard.type("res");
    await until("fields filled", async () => /\\caption\{Results\}\s+\\label\{tab:res\}/.test(await app.text()) || (await app.text()));

    await app.page.keyboard.press("Meta+ArrowDown");
    await app.paste({ text: "\tindented code" });
    await until("plain paste", async () => (await app.text()).endsWith("indented code"));
    await app.paste({ files: [{ name: "image.png", type: "image/png", base64: png.toString("base64") }] });
    await app.shows("Added figures/figure.png");
    assert(fs.readFileSync(app.at("p/figures/figure.png")).equals(png));
    const text = await app.text();
    assert.match(text, /\\documentclass\{article\}\n\\usepackage\{graphicx\}/);
    assert.match(text, /\\includegraphics\[width=0\.8\\linewidth\]\{figures\/figure\.png\}/);

    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await app.drop("My plot.png");
    await app.shows("Added figures/My-plot.png");
    await until("figure", async () => (await app.text()).includes("\\label{fig:My-plot}"));
    await app.page.waitForSelector('#files button[data-path="figures/My-plot.png"]');
    await app.menu("new");
    await until("empty", async () => (await app.text()) === "");
    await app.drop("My plot.png");
    await app.shows("Save the document first");
  });

  test("Check Paper lists problems and goes to them", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/chapters/one.tex": "text\n% TODO: more\n\\cite{knuth84}\n",
      "p/main.tex": PROJECT["p/main.tex"].replace("\\end{doc", "\\bibliography{refs}\n\\end{doc") });
    await openProject(app);
    app.exported = { ok: true, log: "", files: ["main.tex"], outside: [] };
    await app.menu("check");
    await app.page.waitForSelector("dialog.pick");
    assert.deepEqual(await app.page.$$eval("dialog.pick form > div button", (b) => b.map((x) => x.textContent)),
      ["Left to do: TODO: moreone.tex:2", "The reference “knuth84” has no author, publisher, yearrefs.bib:1"]);
    await app.page.click('dialog.pick button:has-text("TODO")');
    await app.shows("p/chapters/one.tex");
    await until("cursor on line 2", async () => (await app.page.textContent(".cm-activeLine")) === "% TODO: more");
  });

  test("notes: add, list, reply and resolve; never in the PDF", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.cursorIn("section");
    await app.menu("note");
    await app.answer("Fouad");
    await until("asks for the text", async () => (await app.page.textContent("dialog[open] label")).includes("Only people"));
    await app.answer("Is this clear?");
    await until("note above the line", async () => /\n%% NOTE \(Fouad, \d{4}-\d\d-\d\d\): Is this clear\?\n\\section/.test(await app.text()) || (await app.text()));
    await app.page.waitForSelector('#notes button:has-text("Fouad: Is this clear?")');
    await app.page.click(".cm-note", { button: "right" });
    await app.contextMenu();
    await app.choose("Reply…");
    await app.answer("Yes");
    await until("two notes", async () => (await app.page.$$(".cm-note")).length === 2);
    await app.page.click(".cm-note", { button: "right" });
    await app.contextMenu();
    await app.choose("Resolve (remove the note)");
    await until("one left", async () => /^[^]*\}\n%% NOTE \(Fouad, [\d-]+\): Yes\n\\section/.test(await app.text()) || (await app.text()));
  });

  test("the equation shows while typing", async (t) => {
    const app = await launch(t, { "p/main.tex": DOC.replace("\n", "\n\\newcommand{\\R}{\\mathbb{R}}\n").replace("Hello", "\\input{part}"), "p/part.tex": "% !TEX root = main.tex\nText.\n" }, {});
    await openProject(app);
    await app.click("part.tex");
    await app.shows("p/part.tex");
    await wait(600); // the main document's commands are read when typing pauses
    await app.typeAtEnd("so $x \\in \\R");
    await until("formula", async () => /ℝ|R/.test(await app.page.textContent(".cm-formula .katex-html").catch(() => "")));
    assert.equal(await app.page.$(".cm-formula .katex-error"), null);
    await app.type(" + \\frac{");
    await until("kept while incomplete", async () => !!(await app.page.$(".cm-formula.stale .katex")) || !!(await app.page.$(".cm-formula .mfrac")));
    await app.page.keyboard.press("Meta+ArrowUp");
    await until("gone outside math", async () => !(await app.page.$(".cm-formula")));
  });

  test("journal limits are kept in the paper and checked", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await app.menu("limits");
    await app.page.waitForSelector("#limits[open]");
    await app.page.fill("#limits [name=words]", "1");
    await app.page.click('#limits button[value="ok"]');
    await until("written", async () => (await app.text()).startsWith("% !MIDAD words=1\n\\documentclass") || (await app.text()));
    app.exported = { ok: true, log: "", files: [], outside: [] };
    await app.menu("check");
    await app.page.waitForSelector('dialog.pick button:has-text("the limit is 1")');
  });

  test("references: retracted, published, without a DOI, twice", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/main.tex": PROJECT["p/main.tex"].replace("\\end{doc", "\\cite{a,b,c}\\bibliography{refs}\n\\end{doc"),
      "p/refs.bib": "@article{a, title={A Retracted Study}, doi={10.1000/A}}\n@article{b, title={A Preprint of Something}, eprint={1207.7214}, archivePrefix={arXiv}}\n@article{c, title={A Long Study of Cats}, author={Doe, Jane}}\n@article{uncited, title={Not cited at all}, doi={10.1000/no}}\n" });
    await openProject(app);
    app.records = [{ DOI: "10.1000/a", "updated-by": [{ type: "retraction" }] }];
    app.arxiv = "<entry><id>http://arxiv.org/abs/1207.7214v2</id><arxiv:doi>10.1000/pub</arxiv:doi></entry>";
    app.crossref = [{ DOI: "10.1000/cat", title: ["A long study of cats"], author: [{ family: "Doe" }] }];
    await app.menu("check-refs");
    await app.page.waitForSelector("dialog.pick");
    const list = await app.page.$$eval("dialog.pick div button", (b) => b.map((x) => x.textContent));
    assert.equal(list.length, 3, list.join("\n"));
    assert.match(list.join("\n"), /“a” was retracted[^]*“b” is a preprint[^]*10\.1000\/pub[^]*“c” has no DOI. It seems to be 10\.1000\/cat/);
    assert.deepEqual(app.lookedUp, ["10.1000/A"]);
    await app.page.click('dialog.pick button:has-text("retracted")');
    await app.shows("p/refs.bib");
  });

  test("response to reviewers, with quotes from the paper", async (t) => {
    const app = await launch(t, { ...PROJECT, "p/chapters/one.tex": "% !TEX root = ../main.tex\nWe use ten cats.\n" }, { tex: true });
    await openProject(app);
    await app.shows("Built in");
    app.source = null;
    await app.menu("quote");
    await app.shows("Select the changed text first");
    await app.menu("respond");
    await app.page.fill("dialog[open] textarea", "Reviewer 1\n1. How many cats? 100%?\n2. Typos.\n\nReviewer 2\nفكرة جيدة");
    await app.page.click('dialog[open] button[value="ok"]');
    await app.shows("p/response.tex");
    await app.shows("Built in");
    assert.doesNotMatch(await app.status(), /error|Undefined/);
    assert.match(app.read("p/response.tex"), /begin\{point\}\{R1\.1\}\nHow many cats\? 100\\%\?/);

    await app.click("main.tex");
    await app.shows("p/main.tex");
    await app.click("chapters/one.tex");
    await app.shows("p/chapters/one.tex");
    await app.cursorIn("ten cats");
    await app.page.keyboard.press("Meta+ArrowLeft");
    await app.page.keyboard.press("Meta+Shift+ArrowRight");
    await app.menu("quote");
    await app.page.click('dialog.pick button:has-text("How many cats")');
    await app.shows("Added to R1.1 in response.tex");
    assert.match(app.read("p/response.tex"), /\\begin\{change\}\{“A”.*\}\nWe use ten cats\.\n\\end\{change\}\n\n\\begin\{point\}\{R1\.2\}/);
  });

  test("Show Changes: asks for a version, then for a file", async (t) => {
    const app = await launch(t, PROJECT);
    await openProject(app);
    await app.menu("changes");
    await until("asked before downloading", () => app.asked.at(-1) === "Set Up Change Marking");
    assert(!app.latexdiff);
    app.answers.push("Download");
    app.versions = [{ id: "abc", time: 1, author: "Me", subject: "Submitted" }];
    app.picks.push(app.at("out.pdf"));
    await until("version list", async () => (await app.menu("changes"), !!(await app.page.$("dialog.pick"))));
    await app.page.click('dialog.pick button:has-text("Submitted")');
    await app.shows("Saved out.pdf");
    assert.equal(app.changes[0].version, "abc");
    app.versions = [];
    app.picks.push(app.at("v1.tex"), app.at("out2.pdf"));
    await app.menu("changes");
    await app.shows("Saved out2.pdf");
    assert.deepEqual([app.changes[1].version, app.changes[1].old], [null, app.at("v1.tex")]);
  });

  test("GitHub: connect, publish, sync, invite and open", async (t) => {
    const app = await launch(t, PROJECT);
    const { github } = app;
    await app.menu("github-sync");
    await app.shows("Open the paper's folder first");
    await openProject(app);

    // First use: nothing is downloaded without asking, and a failed download can be tried again.
    github.ready = false;
    await app.menu("github-sync");
    await until("asked", () => app.asked.at(-1) === "Set Up GitHub");
    assert(!github.ready);
    github.offline = true;
    app.answers.push("Download");
    await until("download failed", async () => (await app.menu("github-sync"), app.lastMessage === "no internet connection"));
    github.offline = false;
    app.answers.push("Download");
    github.sync.push({ pulled: false, pushed: false, conflicts: [] });
    await app.menu("github-sync");
    await app.shows("Already up to date");
    assert(github.ready);
    github.calls.length = 0;

    // Not signed in: the code shows, and cancelling stops there.
    github.user = null;
    await app.menu("github-publish");
    await until("code", async () => (await app.page.textContent("dialog .code").catch(() => "")) === "ABCD-1234");
    await app.page.click("dialog[open] footer button:last-child");
    await until("closed", async () => !(await app.page.$("dialog .code")));
    await until("idle", async () => !(await app.status()).includes("Publishing"));
    assert.deepEqual(github.calls, []);
    await app.menu("github-publish");
    await until("code again", async () => (await app.page.textContent("dialog .code").catch(() => "")) === "ABCD-1234");
    await app.page.click("dialog[open] footer button:first-child");
    await until("GitHub opened", () => github.calls.length === 1);
    github.calls.length = 0;
    github.accept();

    await app.page.waitForSelector("dialog[open] input[name=text]");
    app.answers.push("Private");
    await app.answer("my ورقة paper!");
    await app.shows("Published to github.com/me/my-paper");
    assert.deepEqual(github.calls.pop(), { dir: app.at("p"), name: "my-paper", private: true });
    assert.match(app.lastMessage, /main\.tex/);

    // Unsaved text is saved first, and what others changed shows up in the editor and the sidebar.
    let uploaded;
    github.sync.push(() => {
      uploaded = app.read("p/main.tex");
      app.write("p/main.tex", uploaded + "% from a co-author\n");
      app.write("p/new.tex", "new");
      return { pulled: true, pushed: true, conflicts: [] };
    });
    await app.typeAtEnd("% mine\n");
    await app.menu("github-sync");
    await app.shows("Synced: got new changes and uploaded yours");
    assert.match(uploaded, /% mine/);
    assert.match(await app.text(), /% from a co-author/);
    await app.page.waitForSelector('#files button[data-path="new.tex"]');

    const conflict = { pulled: false, pushed: false, conflicts: ["main.tex"] };
    github.sync.push(conflict, conflict, { pulled: true, pushed: true, conflicts: [] }, "no internet connection");
    await app.menu("github-sync");
    await app.shows("Not synced");
    github.calls.length = 0;
    app.answers.push("Keep Theirs");
    await app.menu("github-sync");
    await until("decided", () => github.calls.length === 2);
    assert.deepEqual(github.calls, [{ keep: null }, { keep: "theirs" }]);
    await app.shows("Synced");
    await app.menu("github-sync");
    await until("failure shown", () => app.lastMessage === "no internet connection");

    await until("idle again", async () => !(await app.status()).includes("Syncing"));
    await app.menu("github-invite");
    await app.page.waitForSelector("dialog[open] input[name=text]");
    await app.answer("friend");
    await app.shows("Invited friend");
    await app.menu("github-clone");
    await app.page.waitForSelector("dialog[open] input[name=text]");
    app.picks.push(app.dir);
    await app.answer("friend/paper");
    await app.shows("cloned/main.tex");
  });

  test("Arabic: templates, switching language, flipping a line", async (t) => {
    const app = await launch(t);
    await app.menu("template-arabic");
    await until("template", async () => (await app.text()).includes("\\setmainlanguage{arabic}"));
    await app.cursorIn("مقدمة");
    await app.page.keyboard.press("Meta+ArrowDown");
    await app.type("كلمة ");
    await app.menu("other-language");
    await app.type("word");
    await app.menu("other-language");
    await app.type(" ثم");
    await until("wrapped", async () => (await app.text()).endsWith("كلمة \\textenglish{word} ثم") || (await app.text()).slice(-60));
    app.answers.push("Don't Save");
    await app.menu("new");
    await until("empty", async () => (await app.text()) === "");
    await app.type("LaTeX ممتاز");
    const rtl = () => app.page.$$eval(".cm-line[dir=rtl]", (l) => l.length);
    assert.equal(await rtl(), 0);
    await app.menu("flip-line");
    assert.equal(await rtl(), 1);
    await app.page.keyboard.press("Meta+ArrowUp");
    await app.type("في ");
    await app.menu("flip-line");
    await until("now Arabic by itself", async () => (await rtl()) === 1);
  });

  test("templates build and PDF search finds text", async (t) => {
    const app = await launch(t, {}, { tex: true });
    for (const name of ["mixed", "arabic", "ieee", "lncs", "elsevier", "thesis", "thesis-arabic", "article"]) {
      app.answers.push("Don't Save");
      await app.menu(`template-${name}`);
      await until("opened", async () => (await app.status()).startsWith("Untitled"));
      app.picks.push(app.at(`${name}.tex`));
      await app.menu("save");
      await app.shows(`${name}.tex`);
      await app.shows("Built in");
      assert.doesNotMatch(await app.status(), /error|Undefined/);
    }
    await app.menu("find-pdf");
    await app.page.keyboard.type("text");
    await app.page.keyboard.press("Enter");
    await until("counted", async () => (await app.page.textContent("#pdf-find output")) === "1 of 1" || (await app.page.textContent("#pdf-find output")));
    await until("highlighted", async () => (await app.page.$$eval("#pdf .highlight", (h) => h.length)) > 0);
    await app.page.fill("#pdf-find input", "absent");
    await app.page.keyboard.press("Enter");
    await until("not found", async () => (await app.page.textContent("#pdf-find output")) === "Not found");
    await app.page.keyboard.press("Escape");
    assert(!(await app.page.isVisible("#pdf-find")));
  }, { timeout: 900_000 });
});
