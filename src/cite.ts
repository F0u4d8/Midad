import { resolveFrom } from "./paths.ts";

/** "https://doi.org/10.1/x", "doi:10.1/x" or "10.1/x" -> "10.1/x"; null if it isn't a DOI. */
export function cleanDoi(input: string): string | null {
  const m = input.trim().match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/i);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/** The .bib files a document names, as absolute paths. */
export function bibFiles(root: string, tex: string): string[] {
  const code = tex.replace(/(?<!\\)%.*/g, "");
  return [...code.matchAll(/\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\{([^{}]+)\}/g)]
    .flatMap((m) => m[1].split(","))
    .map((f) => resolveFrom(root, f.trim().replace(/(\.bib)?$/, ".bib")));
}

/** Split `a={x, y}, b=2` at its top-level commas. */
function fields(body: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}") depth--;
    else if (body[i] === "," && depth === 0) {
      out.push(body.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, body.slice(from)].map((f) => f.trim()).filter(Boolean);
}

const fieldOf = (entry: string, name: string) => fields(entry.slice(entry.indexOf(",") + 1)).find((f) => new RegExp(`^${name}\\s*=`, "i").test(f))?.replace(/^[^=]*=|[^\p{L}\p{N}]/gu, "").toLowerCase();
// Zotero exports these too. A .bib file is shared with co-authors, and notes are private.
const PRIVATE = /^(abstract|annote|annotation|file|keywords)$/i;

/** Add a BibTeX entry to a .bib file's text. An entry with the same DOI (without one: title and year) is reused. */
export function addEntry(bib: string, entry: string, doi: string): { text: string; key: string; added: boolean } {
  const keyOf = (e: string) => e.match(/@\w+\s*\{\s*([^,\s]+)/)?.[1];
  const existing = bib.split(/^(?=\s*@)/m).find((e) => !doi ? !!keyOf(e) && fieldOf(e, "title") === fieldOf(entry, "title") && fieldOf(e, "year") === fieldOf(entry, "year") :
    e.match(/\bdoi\s*=\s*[{"]\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?([^}"\s]+)/i)?.[1].toLowerCase() === doi.toLowerCase());
  const oldKey = existing && keyOf(existing);
  if (oldKey) return { text: bib, key: oldKey, added: false };

  const m = entry.trim().match(/^@(\w+)\s*\{\s*([^,\s]+)\s*,([^]*)\}$/);
  if (!m) throw new Error("this isn't a BibTeX entry");
  const list = fields(m[3].replace(/<\/?(?:i|b|em|sub|sup|scp|strong)>/g, "").replace(/&amp;/g, "&")).map((f) => {
    const [, name, value] = f.match(/^([\w-]+)\s*=\s*([^]*)$/) ?? [, "", ""];
    if (PRIVATE.test(name!)) return "";
    // In these fields TeX would trip over a bare & or %.
    return /^(url|doi)$/i.test(name!) ? `${name!.toLowerCase()} = ${value}` : name && `${name} = ${value!.replace(/(?<!\\)[&%]/g, "\\$&")}`;
  }).filter(Boolean);
  let base = m[2];
  // DataCite uses the DOI's address, which \cite can't always take; Zotero turns Arabic names into "___".
  if (!/^[\w:.-]*[A-Za-z][\w:.-]*$/.test(base)) {
    const get = (name: string) => m[3].match(new RegExp(`\\b${name}\\s*=\\s*\\{?([^},\\s]+)`, "i"))?.[1].replace(/[^\w]/g, "") ?? "";
    base = (get("author") || "ref") + get("year");
  }
  const taken = new Set([...bib.matchAll(/@\w+\s*\{\s*([^,\s]+)/g)].map((k) => k[1].toLowerCase()));
  let key = base;
  for (let n = 2; taken.has(key.toLowerCase()); n++) key = `${base}-${n}`;
  const text = `${bib.trimEnd()}${bib.trim() ? "\n\n" : ""}@${m[1].toLowerCase()}{${key},\n${list.map((f) => `  ${f}`).join(",\n")}\n}\n`;
  return { text, key, added: true };
}
