// The health of a paper's references: retracted papers, preprints that have been published,
// missing DOIs and duplicates. The lookups themselves are in main.ts.

import { fieldsOf, type Issue, type Source } from "./check.ts";
import { cleanDoi } from "./cite.ts";

export type Entry = { key: string; type: string; file: string; line: number; title: string; author: string; doi: string; arxiv: string };

const letters = (s: string) => s.replace(/\\[A-Za-z]+|<[^<>]*>/g, "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function entriesOf({ file, text }: Source): Entry[] {
  return [...text.matchAll(/^[ \t]*@(\w+)\s*\{\s*([^,\s{}]+)\s*,/gm)].filter((m) => !/^(string|comment|preamble)$/i.test(m[1])).map((m) => {
    const fields = fieldsOf(text, m.index + m[0].length);
    const get = (name: string) => (fields.get(name) ?? "").replace(/^[{"]+|[}"]+$/g, "").trim();
    const doi = cleanDoi(get("doi").replace(/\\_/g, "_")) ?? cleanDoi(get("url")) ?? "";
    const where = [get("eprint") && /arxiv/i.test(get("archiveprefix") + get("eprinttype")) ? `arxiv:${get("eprint")}` : "", doi, get("url"), get("journal"), get("note"), get("howpublished")].join(" ");
    const arxiv = where.match(/arxiv(?:\.org\/(?:abs|pdf)\/|[:.]\s*)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i)?.[1] ?? "";
    return {
      key: m[2], type: m[1].toLowerCase(), file, line: text.slice(0, m.index + m[0].indexOf("@")).split("\n").length,
      title: get("title"), author: get("author"), doi: /^10\.48550\//.test(doi) ? "" : doi, arxiv,
    };
  });
}

/** The same paper listed twice shows up twice in the references. */
export function duplicates(entries: Entry[]): Issue[] {
  const seen = new Map<string, Entry>();
  const issues: Issue[] = [];
  for (const e of entries) {
    const title = letters(e.title);
    const ids = [e.doi && `doi ${e.doi.toLowerCase()}`, title.length > 12 && `title ${title}`].filter(Boolean) as string[];
    const twin = ids.map((id) => seen.get(id)).find((o) => o && o.key !== e.key);
    if (twin) issues.push({ text: `“${e.key}” and “${twin.key}” are the same paper`, file: e.file, line: e.line });
    for (const id of ids) if (!seen.has(id)) seen.set(id, e);
  }
  return issues;
}

type Work = { DOI: string; title?: string[]; type?: string; author?: { family?: string; name?: string }[]; "container-title"?: string[];
  "updated-by"?: { type: string }[]; relation?: Record<string, { id: string }[]> };
export const works = (json: string): Work[] => JSON.parse(json).message.items ?? [];

const WARNING: Record<string, string> = {
  retraction: "was retracted. Check whether you can still cite it",
  withdrawal: "was withdrawn. Check whether you can still cite it",
  removal: "was removed by its publisher. Check whether you can still cite it",
  expression_of_concern: "has an expression of concern from its publisher",
};

/** What Crossref's record of the entry's DOI says. */
export function judge(e: Entry, w: Work): Issue[] {
  const kinds = new Set((w["updated-by"] ?? []).map((u) => u.type));
  const bad = Object.keys(WARNING).find((k) => kinds.has(k)) ?? (/^\s*(?:retracted|withdrawn)\b/i.test(w.title?.[0] ?? "") ? "retraction" : null);
  const later = w.relation?.["is-preprint-of"]?.[0]?.id;
  return [
    ...(bad ? [{ text: `“${e.key}” ${WARNING[bad]}`, file: e.file, line: e.line }] : []),
    ...(later ? [published(e, later)] : []),
  ];
}
export const published = (e: Entry, doi: string, venue = ""): Issue =>
  ({ text: `“${e.key}” is a preprint of a published paper. Cite that one: ${venue ? `${venue}, ` : ""}${doi}`, file: e.file, line: e.line });
export const noDoi = (e: Entry, doi: string): Issue => ({ text: `“${e.key}” has no DOI. It seems to be ${doi}`, file: e.file, line: e.line });

/** arXiv id -> DOI of the published version, from arXiv's Atom feed. */
export function arxivDois(xml: string): Map<string, string> {
  return new Map(xml.split("<entry>").slice(1).flatMap((x) => {
    const id = x.match(/<id>[^<]*\/abs\/([^<]+?)(?:v\d+)?<\/id>/)?.[1], doi = x.match(/<arxiv:doi[^>]*>([^<\s]+)/)?.[1];
    return id && doi ? [[id, doi] as [string, string]] : [];
  }));
}

/** Is an online lookup by title worthwhile? Books and web pages often have no DOI. */
export const wantsDoi = (e: Entry) => !e.doi && letters(e.title).length > 12 && (!!e.arxiv || /^(article|inproceedings|conference|incollection)$/.test(e.type));

/** The search result that is this very paper: same title, and its first author. */
export function sameWork(e: Entry, found: Work[]): Work | undefined {
  const first = e.author.split(/\s+and\s+/)[0];
  const family = letters(first.includes(",") ? first.split(",")[0] : first.split(/\s+/).pop() ?? "");
  return found.find((w) => w.type !== "posted-content" && letters(w.title?.[0] ?? "") === letters(e.title) &&
    !!family && (w.author ?? []).some((a) => letters(a.family ?? a.name ?? "").includes(family)));
}
