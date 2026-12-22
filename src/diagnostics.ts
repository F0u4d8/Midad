export type Problem = {
  severity: "error" | "warning";
  file: string;
  line: number;
  message: string;
  token?: string; // the command TeX stopped at, e.g. "\alsobad"
};

// Tectonic: "error: main.tex:3: message". TeX Live (-file-line-error): "./main.tex:3: message".
const LINE = /^(?:(error|warning): (.+?)|((?!error: |warning: )\S.*?\.(?:tex|bib|bbl|sty|cls))):(\d+): (.+)$/gm;

/** Problems with a file and line in the engine output (deduped: TeX reruns repeat warnings). */
export function parseLog(log: string): Problem[] {
  const seen = new Set<string>();
  const out: Problem[] = [];
  for (const [all, severity = "error", tectonicFile, texliveFile, line, message] of log.matchAll(LINE)) {
    const file = tectonicFile ?? texliveFile;
    if (seen.has(all)) continue;
    seen.add(all);
    const p: Problem = { severity: severity as Problem["severity"], file, line: +line, message };
    if (p.severity === "error") {
      // TeX prints "l.<n> <source text up to the error>"; its last command is the culprit.
      const ctx = log.match(new RegExp(`^l\\.${line} (.*)$`, "m"))?.[1];
      p.token = ctx?.trimEnd().match(/\\[A-Za-z@]+$/)?.[0];
    }
    out.push(p);
  }
  return out;
}

/** Does TeX's file name ("chap", "./intro.tex") refer to this editor path? */
export function isFile(path: string, file: string): boolean {
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\.tex$/, "");
  const p = norm(path), f = norm(file);
  return p === f || p.endsWith("/" + f);
}

export type Undefined = { kind: "ref" | "cite"; key: string; line: number };

/**
 * \ref / \cite keys nothing defines, from the engine output. Only the last TeX pass counts:
 * earlier passes report every reference. TeX doesn't say which file the line belongs to.
 */
export function undefinedKeys(log: string): Undefined[] {
  const passes = log.split(/^Output written on .*$/m);
  const last = (passes.length > 1 ? passes[passes.length - 2] : log)
    .replace(/^(.{79})\n/gm, "$1"); // TeX wraps its output at 79 columns
  const out = new Map<string, Undefined>();
  for (const [, kind, key, line] of last.matchAll(/LaTeX Warning: (Reference|Citation) [`'](.+?)' on page .*?undefined on input line (\d+)/g)) {
    const u: Undefined = { kind: kind === "Reference" ? "ref" : "cite", key, line: +line };
    out.set(`${u.kind} ${key} ${line}`, u);
  }
  return [...out.values()];
}

/** Known failures whose raw message doesn't tell the user what to do. */
export function explain(log: string): string | null {
  if (/No such file or directory \(os error 2\)/.test(log) && /biblatex\.sty/.test(log)) {
    return "biblatex needs the biber program (version 2.17), which isn't installed. Install it, or use \\bibliography with BibTeX";
  }
  return null;
}
