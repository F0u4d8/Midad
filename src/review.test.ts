import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPaper } from "./check.ts";
import { checkLimits, countWords, limitsEdit, parseLimits } from "./limits.ts";
import { macrosOf, mathAt } from "./math.ts";
import { inVerbatim, isNote, noteLine, notesIn } from "./notes.ts";
import { arxivDois, duplicates, entriesOf, judge, sameWork, wantsDoi } from "./refs.ts";
import { addChange, parseReviews, pointsIn, quotable, responseTex } from "./respond.ts";

test("notes", () => {
  const line = noteLine("Ali (UB), Dr", "2026-12-24", "is this\nright?");
  assert.equal(line, "%% NOTE (Ali UB Dr, 2026-12-24): is this right?");
  assert(isNote(line) && !isNote("%% NOTE to self"));
  assert.deepEqual(notesIn(`a\n  ${line}\nb`), [{ who: "Ali UB Dr", date: "2026-12-24", text: "is this right?", line: 2 }]);
  assert.deepEqual(checkPaper([{ file: "m", text: line }], []), [{ text: "Note from Ali UB Dr: is this right?", file: "m", line: 1 }]);
  const v = "a\n\\begin{verbatim}\nx\n\\end{verbatim}\nb";
  assert(inVerbatim(v, v.indexOf("x")) && !inVerbatim(v, 0) && !inVerbatim(v, v.length));
});

test("journal limits", () => {
  const apply = (t: string, l: object) => { const e = limitsEdit(t, l); return t.slice(0, e.from) + e.insert + t.slice(e.to); };
  const text = apply("\\documentclass{a}\n", { pages: 8, abstract: 3, blind: true });
  assert.equal(text, "% !MIDAD pages=8 abstract=3 blind\n\\documentclass{a}\n");
  assert.deepEqual(parseLimits(text), { pages: 8, words: undefined, abstract: 3, blind: true });
  assert.equal(apply(text, {}), "\\documentclass{a}\n");
  assert.equal(countWords("Don't count $x+y$ or \\cite{key}, but \\emph{state-of-the-art} كلمة."), 6);
  const paper = "\\author{Ali Ben}\\begin{document}\\begin{abstract}one two three four\\end{abstract}\nIn our previous work. % github.com/me\n\\section*{Acknowledgements}\nSee github.com/ali/code\\end{document}";
  const got = checkLimits({ pages: 8, words: 5, abstract: 3, blind: true }, [{ file: "m", text: paper }], 9).map((i) => i.text);
  assert.equal(got.length, 7, got.join("\n"));
  assert.deepEqual(checkLimits({ blind: true }, [{ file: "m", text: "\\author{Anonymous Authors}" }], 1), []);
  assert.deepEqual(checkLimits({}, [{ file: "m", text: paper }], 99), []);
});

test("references", () => {
  const [a, b, c, d] = entriesOf({ file: "b", text: `@article{a, title={Deep {R}esidual Learning}, author={He, Kaiming and X}, doi={https://doi.org/10.1000/X}}
@article{b, title="Deep Residual Learning", author="Kaiming He", journal={arXiv preprint arXiv:1512.03385}}
@misc{c, title={Another Long Title}, eprint={hep-th/9901001}, archivePrefix={arXiv}, doi={10.48550/arXiv.hep-th/9901001}}
@string{x = "y"}
@book{d, title={A Very Long Book Title}}` });
  assert.deepEqual([a.doi, a.arxiv, b.arxiv, c.arxiv, c.doi], ["10.1000/X", "", "1512.03385", "hep-th/9901001", ""]);
  assert.deepEqual([a, b, c, d].map(wantsDoi), [false, true, true, false]);
  assert.deepEqual(duplicates([a, b, c, d]).map((i) => i.text), ["“b” and “a” are the same paper"]);
  assert.match(judge(a, { DOI: "10.1000/x", "updated-by": [{ type: "correction" }, { type: "retraction" }] })[0].text, /“a” was retracted/);
  assert.match(judge(a, { DOI: "10.1000/x", relation: { "is-preprint-of": [{ id: "10.2/y" }] } })[0].text, /preprint.*10\.2\/y/);
  assert.deepEqual(judge(a, { DOI: "10.1000/x", "updated-by": [{ type: "correction" }] }), []);
  const work = { DOI: "10.9/z", title: ["Deep Residual Learning"], type: "proceedings-article", author: [{ family: "He" }] };
  assert.equal(sameWork(b, [{ ...work, author: [{ family: "Other" }] }, work])?.DOI, "10.9/z");
  assert.equal(sameWork(b, [{ ...work, title: ["Deep Residual Learning II"] }]), undefined);
  assert.deepEqual([...arxivDois("<feed><id>x</id><entry><id>http://arxiv.org/abs/1207.7214v2</id><arxiv:doi>10.1/p</arxiv:doi></entry><entry><id>http://arxiv.org/abs/1v1</id></entry>")], [["1207.7214", "10.1/p"]]);
});

test("response to reviewers", () => {
  const points = parseReviews("Dear author,\n\nReviewer #1:\nGood paper.\n1. Fix 50% of_it\nmore\n2) Why?\n\nReviewer 2 (Major revision)\nFirst thought.\n\nSecond: section 3.2 is unclear.");
  assert.deepEqual(points.map((p) => [p.id, p.text]), [["R1.1", "Good paper."], ["R1.2", "Fix 50% of_it\nmore"], ["R1.3", "Why?"],
    ["R2.1", "First thought."], ["R2.2", "Second: section 3.2 is unclear."]]);
  const tex = responseTex(points);
  assert(tex.includes("Fix 50\\% of\\_it") && tex.match(/section\*/g)!.length === 2);
  assert.deepEqual(pointsIn(tex).map((p) => p.id), points.map((p) => p.id));
  const one = addChange(tex, "R1.3", "new text", "Section “A”, page 2")!;
  const two = addChange(one, "R1.3", "more", "page 3")!;
  assert(two.indexOf("Why?") < two.indexOf("new text") && two.indexOf("new text") < two.indexOf("page 3") && two.indexOf("page 3") < two.indexOf("Reviewer 2"));
  assert.equal(addChange(tex, "R9.9", "x", "y"), null);
  assert(responseTex(parseReviews("المحكم 1\nنص")).includes("polyglossia"));
  assert.equal(quotable("A \\emph{b}\\label{x} \\cite{k_1} $c$ % no"), "A \\emph{b} [k\\_1] $c$");
  assert.deepEqual(["\\emph{a", "a} b", "$x", "\\begin{a}"].map(quotable), [null, null, null, null]);
});

test("the formula at the cursor", () => {
  const at = (t: string, s: string) => mathAt(t, t.indexOf(s))?.tex ?? null;
  const t = "Cost 5\\$ and $a+b$ then $c$.\n\n\\begin{align}\\label{q}\nd &= e \\\\\n f\\end{align} % $no$\n\n\\[g\\] $$h$$ \\(i\\) $j";
  assert.deepEqual(["+b", "then", "e \\\\", "no", "g\\]", "h$$", "i\\)", "j"].map((s) => at(t, s)),
    ["a+b", null, "\\begin{align*}\nd &= e \\\\\n f\\end{align*}", null, "g", "h", "i", null]);
  assert.deepEqual(mathAt("so $a$ or $x^2", 14), { from: 10, to: 14, tex: "x^2", display: false });
  assert.equal(mathAt("cost 5\\$ or", 11), null);
  assert.deepEqual(macrosOf("\\newcommand{\\R}{\\mathbb{R}} \\newcommand\\v[1]{\\mathbf{#1}}\\DeclareMathOperator*{\\argmin}{arg\\,min}% \\newcommand{\\no}{}\n\\newcommand{\\o}[2][x]{#1}"),
    { "\\R": "\\mathbb{R}", "\\v": "\\mathbf{#1}", "\\argmin": "\\operatorname*{arg\\,min}" });
});
