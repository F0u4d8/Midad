import assert from "node:assert";
import { languagesOf, words } from "./prose.ts";

const text = (tex: string) => words(tex).map((w) => w.text).join(" ");

assert.equal(text("\\documentclass{article}\n\\title{Skipped}\n\\begin{document}\nHello world\n\\end{document}"), "Hello world");
assert.equal(text("See \\ref{sec:intro}, \\citep[see][p.~4]{knuth84} and \\textbf{bold words} here"), "See and bold words here");
assert.equal(text("Mass $E = mc^2$ costs \\$5 and \\(xy\\) or \\[abc\\] done % commented out\nnext"), "Mass costs and or done next");
assert.equal(text("One\\\\[2pt] two \\begin{align*}ab &= cd\\end{align*} three \\verb|co de| four"), "One two three four");
assert.equal(text("\\section{Good Title}\\label{sec:x} \\href{https://ex.org/a}{link text} \\url{abc}"), "Good Title link text");
assert.equal(text("A stray $ here\n\nnext paragraph"), "stray here next paragraph");
assert.equal(text("NLP and LaTeX use x1 my_var caf\\'e l'école don’t"), "and use l'école don’t");
assert.equal(text("نص \\textenglish{word} عربي $x$"), "نص word عربي");
assert.equal(text("\\begin{tabular}{@{}lrcc p{3cm}}\nName & Score\\\\\n\\end{tabular}"), "Name Score");
const [w] = words("👍 $x$ word").slice(-1);
assert.equal("👍 $x$ word".slice(w.from, w.to), "word"); // offsets survive masking

assert.deepEqual(languagesOf("word", ["en", "fr", "ar"]), ["en", "fr"]);
assert.deepEqual(languagesOf("كلمة", ["en", "ar"]), ["ar"]);
assert.deepEqual(languagesOf("كلمة", ["en"]), []);
console.log("prose ok");
