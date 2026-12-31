// Finds the words of a LaTeX document that a reader would see, for the spell checker.

const ENVIRONMENTS = "equation|align|alignat|flalign|gather|multline|eqnarray|math|displaymath|subequations|verbatim|Verbatim|lstlisting|minted|comment|tikzpicture|thebibliography|filecontents";
const NOT_PROSE = "[a-zA-Z]*ref|[a-zA-Z]*cite[a-zA-Z]*|label|input|include|subfile|includegraphics|graphicspath|bibliography|bibliographystyle|addbibresource|begin|end|" +
  "url|path|href|usepackage|RequirePackage|documentclass|pagestyle|thispagestyle|newcommand|renewcommand|providecommand|newenvironment|setcounter|setlength|vspace|hspace|" +
  "color|textcolor|gls|Gls|glspl|acrshort|acrlong|acrfull|SI|si|num|qty|unit|ce|lstinline|mintinline|selectlanguage|fontspec|email|orcidID?|tag|hyphenation";

const SKIP = new RegExp([
  String.raw`(?:\p{L}*\\['"\x60^~=.](?:\{\\?\p{L}\}|\\?\p{L}))+\p{L}*`, // accents: caf\'e is one word we can't check
  String.raw`(?<!\\)%.*`,
  String.raw`\\begin\{((?:${ENVIRONMENTS})\*?)\}[^]*?\\end\{\1\}`,
  String.raw`\\verb\*?([^\w\s*])[^\n]*?\2`,
  String.raw`\\\[[^]*?\\\]`,
  String.raw`\\\([^]*?\\\)`,
  String.raw`(?<!\\)\$\$[^]*?\$\$`,
  String.raw`(?<!\\)\$(?:\\[^]|[^$\\\n]|\n(?!\s*\n))*\$`, // never past a blank line: a stray $ hides one paragraph at most
  String.raw`\\begin\{(?:tabular[xy*]?|tabulary|longtable|array|minipage|multicols)\*?\}(?:\s*\[[^\]]*\])?(?:\{(?:[^{}]|\{[^{}]*\})*\}){0,2}`, // column codes, widths
  String.raw`\\(?:${NOT_PROSE})\*?(?![A-Za-z@])(?:\s*\[[^\]]*\])*(?:\s*\{(?:[^{}]|\{[^{}]*\})*\})?`,
  String.raw`\\[A-Za-z@]+\*?(?:\[[^\]]*\])?`,
  String.raw`\\[^]`,
  String.raw`https?://\S+`,
  String.raw`\S+@\S+\.\w+`,
].join("|"), "gu");

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

/** The text with everything a reader doesn't see as words blanked out; every offset stays the same. */
export const masked = (tex: string) => tex.replace(SKIP, (m) => m.replace(/[^\n]/gu, (c) => " ".repeat(c.length)));

export type Word = { from: number; to: number; text: string };

// ponytail: a list of common commands, not a LaTeX parser; own macros with \label-like arguments may get flagged.
export function words(tex: string): Word[] {
  const start = tex.search(/^[^%\n]*\\begin\{document\}/m); // the preamble is code
  const seen = masked(tex);
  const out: Word[] = [];
  for (const m of seen.matchAll(WORD)) {
    const [text] = m;
    const from = m.index, to = from + text.length;
    if (from < start || text.length < 2) continue;
    if (/\p{Lu}{2}|\p{Ll}\p{Lu}/u.test(text)) continue; // acronyms and names like LaTeX
    if (/[\d_]/.test((seen[from - 1] ?? "") + (seen[to] ?? ""))) continue; // x1, my_var
    out.push({ from, to, text });
  }
  return out;
}

/** The languages that could have written this word. */
export const languagesOf = (word: string, enabled: string[]) =>
  enabled.filter((l) => (l === "ar") === /\p{Script=Arabic}/u.test(word));
