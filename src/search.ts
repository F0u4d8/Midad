export type Paper = { doi: string; title: string; detail: string; bibtex?: string }; // bibtex: from Zotero, which may have no DOI

const plain = (s: string) => s.replace(/<[^<>]*>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const detail = (authors: string[], year: unknown, venue?: string | null) =>
  [authors.length > 3 ? `${authors.slice(0, 3).join(", ")} et al.` : authors.join(", "), year, venue && plain(venue)].filter(Boolean).join(" · ");

export const fromOpenAlex = (json: string): Paper[] =>
  (JSON.parse(json).results as any[]).filter((r) => r.doi && r.display_name).map((r) => ({
    doi: r.doi.replace(/^https?:\/\/doi\.org\//, ""),
    title: plain(r.display_name),
    detail: detail((r.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean), r.publication_year, r.primary_location?.source?.display_name),
  }));

export const fromCrossref = (json: string): Paper[] =>
  (JSON.parse(json).message.items as any[]).filter((r) => r.title?.[0] && !/\/(fig|table|supp)-?\w*$/i.test(r.DOI)).map((r) => ({ // single figures have a DOI too
    doi: r.DOI,
    title: plain(r.title[0]),
    detail: detail((r.author ?? []).map((a: any) => a.name ?? [a.given, a.family].filter(Boolean).join(" ")), r.issued?.["date-parts"]?.[0]?.[0], r["container-title"]?.[0]),
  }));

export const fromZotero = (json: string): Paper[] =>
  (JSON.parse(json) as any[]).filter((r) => r.data?.title && r.bibtex?.trim()).map(({ data, meta, bibtex }) => ({
    doi: data.DOI ?? "",
    title: plain(data.title),
    detail: `${detail((data.creators ?? []).map((c: any) => c.name ?? [c.firstName, c.lastName].filter(Boolean).join(" ")), meta?.parsedDate?.slice(0, 4))} · In your Zotero library`.replace(/^ · /, ""),
    bibtex,
  }));

/** Zotero's papers, then the best matches of each list, every DOI once. */
export function merge(a: Paper[], b: Paper[], zotero: Paper[] = []): Paper[] {
  const seen = new Set<string>();
  const online = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]).flat();
  return [...zotero, ...online].filter((p) => p && (!p.doi || !seen.has(p.doi.toLowerCase()) && seen.add(p.doi.toLowerCase())));
}
