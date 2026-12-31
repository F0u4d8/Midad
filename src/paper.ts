// Which paper is this PDF? Works on what pdf.js reads from its first page.

export type Line = { text: string; size: number };
export type FirstPage = { title: string; doi: string; lines: Line[] }; // title and doi: from the file's own metadata

/** DOIs the paper may have, likeliest first. Some may belong to papers it cites, see isAbout. */
export function doisOf({ doi, lines }: FirstPage): string[] {
  const text = lines.map((l) => l.text).join("\n");
  const found = [doi, ...text.match(/\b10\.\d{4,9}\/[^\s"<>{}]+/g) ?? []]
    .map((d) => d.replace(/[.,;:\]]+$/, "")).map((d) => (d.includes("(") ? d : d.replace(/\).*$/, "")));
  const arxiv = text.match(/arXiv:\s*(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i)?.[1];
  return [...new Set([...found.filter((d) => /^10\.\d{4,9}\/./.test(d)).slice(0, 3), ...(arxiv ? [`10.48550/arXiv.${arxiv}`] : [])])];
}

const letters = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Is the title of this BibTeX entry at the top of the page? */
export function isAbout(entry: string, { lines }: FirstPage): boolean {
  const raw = entry.match(/\btitle\s*=\s*(?:\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}|"([^"]*)")/i);
  const title = letters((raw?.[1] ?? raw?.[2] ?? "").replace(/<[^<>]*>/g, "").replace(/\\[A-Za-z]+/g, ""));
  const at = letters(lines.map((l) => l.text).join("")).indexOf(title);
  return title.length >= 8 && at >= 0 && at < 1500;
}

/** The title to search for: the file's own, else the biggest text on the page. */
export function guessTitle({ title, lines }: FirstPage): string {
  const own = title.trim();
  if (own.length > 12 && /\s/.test(own) && !/^(microsoft word|untitled|doi:)|\.(docx?|tex|dvi|pdf|indd)\b/i.test(own)) return own;
  for (const size of [...new Set(lines.map((l) => l.size))].sort((a, b) => b - a)) {
    const text = lines.filter((l) => l.size === size).map((l) => l.text).join(" ").replace(/\s+/g, " ").trim();
    if (text.length > 12 && /\s/.test(text)) return text.slice(0, 250); // shorter: a logo or the journal's name
  }
  return "";
}
