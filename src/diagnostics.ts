export type Problem = {
  severity: "error" | "warning";
  file: string;
  line: number;
  message: string;
  token?: string; // the command TeX stopped at, e.g. "\alsobad"
};

const LINE = /^(error|warning): (.+?):(\d+): (.+)$/gm;

/** Parse Tectonic's `error: file:line: message` output (deduped: TeX reruns repeat warnings). */
export function parseLog(log: string): Problem[] {
  const seen = new Set<string>();
  const out: Problem[] = [];
  for (const [all, severity, file, line, message] of log.matchAll(LINE)) {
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
