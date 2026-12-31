// The letter that answers the reviewers: response.tex, beside the paper.

export type Point = { id: string; text: string };

const ARABIC = /\p{Script=Arabic}/u;
const REVIEWER = /^\W*(?:reviewer|referee|rapporteur|relecteur|évaluateur|المحكم|المراجع)\s*(?:#|n°|no\.?|رقم)?\s*(\d+|[A-Z]\b)?[^.?!]{0,30}$/iu;
const NUMBERED = /^\s*(?:\(?\d{1,2}[.)]|[-•*]|(?:comment|point)\s*#?\d*\s*[:.)])\s+/i;

/** Split a decision letter into comments: R1.1, R1.2, R2.1... */
export function parseReviews(text: string): Point[] {
  const reviewers: string[][] = [[]];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (REVIEWER.test(line)) reviewers.push([]);
    else reviewers[reviewers.length - 1].push(line);
  }
  // With reviewers named, what comes before the first is the editor's letter.
  const parts = reviewers.length > 1 ? reviewers.slice(1) : reviewers;
  return parts.flatMap((lines, r) => {
    const numbered = lines.some((l) => NUMBERED.test(l));
    const items: string[] = [""];
    for (const l of lines) {
      if (numbered ? NUMBERED.test(l) : !l.trim()) items.push("");
      items[items.length - 1] += `${l.replace(numbered ? NUMBERED : /$^/, "")}\n`;
    }
    return items.map((t) => t.trim().replace(/\n{3,}/g, "\n\n")).filter(Boolean).map((t, i) => ({ id: `R${r + 1}.${i + 1}`, text: t }));
  });
}

const SPECIAL: Record<string, string> = { "\\": "\\textbackslash{}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" };
const escape = (s: string) => s.replace(/[\\~^&%$#_{}]/g, (c) => SPECIAL[c] ?? `\\${c}`);

export function responseTex(points: Point[]): string {
  const arabic = points.some((p) => ARABIC.test(p.text));
  const body = points.map((p, i) => {
    const reviewer = p.id.slice(1).split(".")[0];
    const head = i === 0 || points[i - 1].id.slice(1).split(".")[0] !== reviewer ? `\\section*{${arabic ? "المحكم" : "Reviewer"} ${reviewer}}\n\n` : "";
    return `${head}\\begin{point}{${p.id}}\n${escape(p.text)}\n\\end{point}\n\\begin{reply}\n${arabic ? "الجواب." : "Your answer."}\n\\end{reply}\n`;
  }).join("\n");
  return `\\documentclass{article}
\\usepackage[margin=2.5cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
${arabic ? "\\usepackage{polyglossia}\n\\setmainlanguage{arabic}\n\\setotherlanguage{english}\n\\newfontfamily\\arabicfont[Script=Arabic]{Amiri}\n" : ""}\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{6pt}
% What a reviewer wrote, your answer, and the changed text of the paper.
\\newenvironment{point}[1]{\\par\\medskip\\textbf{#1}\\quad\\itshape}{\\par}
\\newenvironment{reply}{\\par}{\\par}
\\newenvironment{change}[1]{\\begin{quote}\\color{blue}\\textbf{#1:} }{\\end{quote}}

\\title{${arabic ? "الرد على المحكمين" : "Response to Reviewers"}}
\\author{}
\\date{\\today}

\\begin{document}
\\maketitle

${arabic ? "نشكر المحكمين على ملاحظاتهم. نجيب أدناه عن كل ملاحظة، والنص المعدل باللون الأزرق." : "We thank the reviewers for their comments. We answer each one below, with the changed text in blue."}

${body}
\\end{document}
`;
}

/** The comments in a response written by responseTex. */
export const pointsIn = (tex: string): Point[] =>
  [...tex.matchAll(/\\begin\{point\}\{([^{}]+)\}\s*([^]*?)\s*\\end\{point\}/g)].map((m) => ({ id: m[1], text: m[2] }));

/** Text of the paper, fit to be quoted in another document; null if it is cut in the middle of a command. */
export function quotable(tex: string): string | null {
  const text = tex.replace(/(?<!\\)%.*\n?/g, "").replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\])*\{([^{}]*)\}/g, (_, k) => `[${k.replace(/_/g, "\\_")}]`)
    .replace(/\\(?:eq|page|auto|[cC])?ref\*?\{([^{}]*)\}/g, (_, k) => `[${k.replace(/_/g, "\\_")}]`).trim();
  let depth = 0;
  for (const c of text.replace(/\\[^]/g, "")) if ((depth += c === "{" ? 1 : c === "}" ? -1 : 0) < 0) return null;
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  const ok = !depth && count(/(?<!\\)\$/g) % 2 === 0 && count(/\\begin\{/g) === count(/\\end\{/g);
  return ok && text ? text : null;
}

/** Put changed text under the answer to comment `id`; null if the comment is gone. */
export function addChange(tex: string, id: string, quote: string, where: string): string | null {
  const start = tex.indexOf(`\\begin{point}{${id}}`);
  if (start < 0) return null;
  const next = tex.slice(start + 1).search(/\\begin\{point\}|\\section|\\end\{document\}/);
  const end = next < 0 ? tex.length : start + 1 + next;
  return `${tex.slice(0, end).trimEnd()}\n\\begin{change}{${escape(where)}}\n${quote}\n\\end{change}\n\n${tex.slice(end)}`;
}
