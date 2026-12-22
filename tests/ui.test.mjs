// Run: npm run build && npm run test:ui   (macOS; needs `npx playwright-core install webkit` once)
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { after, before, describe, test } from "node:test";
import { launch, start, stop, until } from "./app.mjs";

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
    execFileSync("/usr/bin/ditto", ["-c", "-k", app.at("src"), app.at("paper.zip")]);
    await app.drop("paper.zip");
    await app.shows("paper/main.tex");
    await app.drop("bad.zip");
    await app.shows("Couldn't open bad.zip");

    app.opened = app.at("other");
    await app.fire("opened");
    await app.page.waitForSelector('#files button[data-path="chap.tex"]');
    await app.click("chap.tex");
    await until("builds this project, not the previous one", () => app.builds.at(-1) === "other/chap.tex" || app.builds.at(-1));

    await app.menu("new");
    await app.type("new");
    app.picks.push(app.at("other/new.tex"));
    await app.menu("save");
    await app.page.waitForSelector('#files button[data-path="new.tex"]');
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

  test("spelling: underlines, corrects and learns", async (t) => {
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
    await until("saves under the new name", () => app.read("p/parts/two.tex").includes("more"));

    await app.page.click(item("parts/two.tex"), { button: "right" });
    await app.contextMenu();
    app.answers.push("Move to Trash");
    await app.choose("Move to Trash");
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
    await add("not a doi");
    await app.shows("That isn't a DOI");
    await app.cursorIn("knuth84");
    await app.page.keyboard.press("Alt+ArrowRight");
    app.bibtex = "@article{Doe_2021, title={Cats}, DOI={10.1234/x}, year={2021} }";
    await add("https://doi.org/10.1234/x");
    await until("cited", async () => (await app.text()).includes("\\cite{knuth84,Doe_2021}") || (await app.text()));
    assert.match(app.read("p/refs.bib"), /knuth84[^]*@article\{Doe_2021,\n  title = \{Cats\},\n  doi = \{10\.1234\/x\}/);
    await add("10.1234/x");
    await app.shows("Already had Doe_2021");
    assert.equal(app.read("p/refs.bib").match(/Doe_2021/g).length, 1);
    app.bibtex = "";
    await add("10.1234/unknown");
    await app.shows("doi.org doesn't know this DOI");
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
    for (const name of ["mixed", "arabic", "article"]) {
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
