import assert from "node:assert";
import { checkPaper } from "./check.ts";

const main = String.raw`\newcommand{\todo}[1]{} % 50\% done
\label{sec:a} \cite[p.~2]{good, bad} \Cref{fig:b,tab:x} % TODO: rewrite
\begin{figure}\label{fig:b}\end{figure}
\begin{figure*}\caption{x}\label{fig:c}\end{figure*}
\begin{table}none\end{table}
% \begin{figure}\end{figure} \label{sec:a}
\begin{verbatim}
\label{sec:a} \todo{no}
\end{verbatim}
\todo[inline]{Ask Ali}`;
const two = String.raw`\begin{table}\label{tab:x}\end{table}\label{sec:a}`;
const bib = `@article{good, author = "A, B", title={T, {x}}, Journal = J, date=2020}
@article{bad,
  title = {year = 2000, author = {x}},
  author = {},
}
@article{uncited, title={T}}
@inproceedings{bad2, crossref={x}}`;
const got = checkPaper([{ file: "m", text: main }, { file: "t", text: two }], [{ file: "b", text: bib }]).map((i) => `${i.file}:${i.line} ${i.text}`);
assert.deepEqual(got, [
  "m:2 Left to do: TODO: rewrite",
  "m:10 Left to do: \\todo[inline]{Ask Ali}",
  "t:1 The label “sec:a” is used twice, so references to it may show the wrong number",
  "m:4 The text never mentions the figure “fig:c”",
  "m:5 This table has no \\label, so the text can't refer to it",
  "b:2 The reference “bad” has no author, journal, year",
]);
assert.deepEqual(checkPaper([], []), []);
console.log("check ok");
