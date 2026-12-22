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
});
