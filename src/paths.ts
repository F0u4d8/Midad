const toUrl = (abs: string) => "file://" + abs.split("/").map(encodeURIComponent).join("/");

/** Resolve `rel` (e.g. "../main.tex") against the folder of file `from`, using the platform URL resolver. */
export function resolveFrom(from: string, rel: string): string {
  if (rel.startsWith("/")) return rel;
  const dir = from.slice(0, from.lastIndexOf("/") + 1);
  return decodeURIComponent(new URL(rel.split("/").map(encodeURIComponent).join("/"), toUrl(dir)).pathname);
}

/** `% !TEX root = main.tex` (TeXShop / VS Code convention): the document this file belongs to. */
export function magicRoot(path: string, text: string): string | null {
  const rel = text.match(/^%\s*!TE?X\s+root\s*=\s*(.+?)\s*$/im)?.[1];
  return rel ? resolveFrom(path, rel) : null;
}

/** Is `path` inside folder `dir` (at any depth)? */
export const isInside = (path: string, dir: string) => path.startsWith(dir.replace(/\/$/, "") + "/");
