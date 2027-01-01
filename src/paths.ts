// Windows paths are written with "/" everywhere in Midad: "C:/paper/main.tex".
const DRIVE = /^[a-z]:/i;

/** A path as Windows's dialogs give it ("C:\\paper", "\\\\server\\paper"), with "/". Others stay as they are. */
export const slashes = (path: string) => (/^([a-z]:|\\)\\/i.test(path) ? path.replace(/\\/g, "/") : path);

export function toUrl(abs: string): string {
  const drive = DRIVE.exec(abs)?.[0] ?? "";
  return `file://${drive && `/${drive}`}${abs.slice(drive.length).split("/").map(encodeURIComponent).join("/")}`;
}

export const fromUrl = (url: string) =>
  decodeURIComponent(new URL(url).pathname).replace(/^\/([a-z]:)/i, (_, drive: string) => drive.toUpperCase());

/** Resolve `rel` (e.g. "../main.tex") against the folder of file `from`, using the platform URL resolver. */
export function resolveFrom(from: string, rel: string): string {
  if (rel.startsWith("/") || DRIVE.test(rel)) return slashes(rel);
  const dir = from.slice(0, from.lastIndexOf("/") + 1);
  return fromUrl(new URL(rel.split("/").map(encodeURIComponent).join("/"), toUrl(dir)).href);
}

/** `% !TEX root = main.tex` (TeXShop / VS Code convention): the document this file belongs to. */
export function magicRoot(path: string, text: string): string | null {
  const rel = text.match(/^%\s*!TE?X\s+root\s*=\s*(.+?)\s*$/im)?.[1];
  return rel ? resolveFrom(path, rel) : null;
}

/** Is `path` inside folder `dir` (at any depth)? */
export const isInside = (path: string, dir: string) => path.startsWith(dir.replace(/\/$/, "") + "/");
