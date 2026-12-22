import assert from "node:assert";
import { outline } from "./outline.ts";

const files: Record<string, string> = {
  "/p/main.tex": "\\section[short]{Intro \\label{x}to \\textbf{\\LaTeX{} \\& co}}\n% \\section{no}\n\\input{ch/one}\n\\include{gone}\n\\section*{End}",
  "/p/ch/one.tex": "\n\\subsection{مقدمة}\\input{main.tex}",
};
assert.deepEqual(await outline("/p/main.tex", async (f) => files[f] ?? null), [
  { level: 0, title: "Intro to & co", file: "/p/main.tex", line: 1 },
  { level: 1, title: "مقدمة", file: "/p/ch/one.tex", line: 2 },
  { level: 0, title: "End", file: "/p/main.tex", line: 5 },
]);
assert.deepEqual(await outline("/p/none.tex", async () => null), []);
console.log("outline ok");
