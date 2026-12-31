import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { message, open } from "@tauri-apps/plugin-dialog";
import { ask } from "./dialogs";

// The GitHub menu. Each function resolves to a message for the status bar, or null if the user cancelled.

const list = (files: string[]) => files.slice(0, 12).join("\n") + (files.length > 12 ? `\n…and ${files.length - 12} more` : "");

/** Ask before downloading the GitHub CLI. */
export const confirmInstall = async () =>
  (await message("Midad needs the GitHub CLI, GitHub's official tool, to connect to your account. Download it now? It's about 15 MB, and only needed once.",
    { title: "Set Up GitHub", buttons: { ok: "Download", cancel: "Cancel" } })) === "Download";

/** The account name; signs in first if needed. Null if cancelled. */
async function connect(): Promise<string | null> {
  const user = await invoke<string | null>("github_user");
  if (user) return user;
  return (await signIn()) ? invoke<string | null>("github_user") : null;
}

/** Shows the one-time code to enter on github.com, until GitHub accepts it or the user cancels. */
async function signIn(): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<form method="dialog"><h3>Connect to GitHub</h3>
    <p>Enter this code on GitHub to let Midad use your account:</p><output class="code" aria-live="polite">…</output>
    <footer><button type="button" disabled>Copy Code and Open GitHub</button><button>Cancel</button></footer></form>`;
  const code = dialog.querySelector("output")!;
  const go = dialog.querySelector("button")!;
  go.onclick = async () => {
    await navigator.clipboard.writeText(code.textContent!).catch(() => {}); // it can still be typed
    await invoke("github_open", { dir: null }).catch((e) => message(`${e}`, { title: "GitHub", kind: "error" }));
  };
  const unlisten = await listen<string>("github-code", (e) => {
    code.textContent = e.payload;
    go.disabled = false;
    go.focus();
  });
  dialog.onclose = () => void invoke("github_cancel_login"); // no effect once signed in
  document.body.append(dialog);
  dialog.showModal();
  try {
    await invoke("github_login");
    return true;
  } catch (e) {
    if (e === "cancelled") return false;
    throw e;
  } finally {
    unlisten();
    dialog.onclose = null;
    dialog.remove();
  }
}

export async function account(): Promise<string | null> {
  const before = await invoke<string | null>("github_user");
  if (!before) {
    const user = await connect();
    return user && `Connected to GitHub as ${user}`;
  }
  const choice = await message(`Connected as ${before}. Disconnecting also signs out the GitHub CLI (gh) if you use it in Terminal.`,
    { title: "GitHub Account", buttons: { yes: "Done", no: "Disconnect", cancel: "Cancel" } });
  if (choice !== "Disconnect") return null;
  await invoke("github_logout", { user: before });
  return "Disconnected from GitHub";
}

export async function publish(dir: string): Promise<string | null> {
  const user = await connect();
  if (!user) return null;
  const files = await invoke<string[]>("github_preview", { dir });
  if (!files.length) return "There are no files to upload";
  // GitHub allows only these characters in a name.
  const clean = (s: string) => s.replace(/[^\w.-]+/g, "-").replace(/^[-.]+|-+$/g, "");
  const typed = await ask("Publish to GitHub", "Repository name", clean(dir.split("/").pop()!) || "paper", "Continue");
  const name = typed && clean(typed);
  if (!name) return typed ? "A repository name needs Latin letters or digits" : null;
  const choice = await message(
    `Upload ${files.length} file${files.length > 1 ? "s" : ""} to github.com/${user}/${name}?\n\n${list(files)}\n\nPrivate: only you and people you invite can see it. Public: everyone can.`,
    { title: "Publish to GitHub", buttons: { yes: "Private", no: "Public", cancel: "Cancel" } });
  if (choice !== "Private" && choice !== "Public") return null;
  const repo = await invoke<string>("github_publish", { dir, name, private: choice === "Private" });
  return `Published to github.com/${repo}`;
}

export async function sync(dir: string): Promise<string | null> {
  if (!(await connect())) return null;
  type Synced = { pulled: boolean; pushed: boolean; conflicts: string[] };
  const run = (keep: string | null) => invoke<Synced | null>("github_sync", { dir, keep });
  let r = await run(null);
  if (!r) return publish(dir);
  if (r.conflicts.length) {
    const choice = await message(
      `You and someone else changed the same place in:\n\n${list(r.conflicts)}\n\nWhose text should be kept there? Changes in other places are combined, and the other text stays in the history on GitHub.`,
      { title: "Both sides changed", kind: "warning", buttons: { yes: "Keep Mine", no: "Keep Theirs", cancel: "Cancel" } });
    if (choice !== "Keep Mine" && choice !== "Keep Theirs") return "Not synced. Your files are unchanged";
    r = (await run(choice === "Keep Mine" ? "ours" : "theirs"))!;
  }
  if (r.pulled) return r.pushed ? "Synced: got new changes and uploaded yours" : "Synced: got new changes";
  return r.pushed ? "Synced: uploaded your changes" : "Already up to date with GitHub";
}

export async function invite(dir: string): Promise<string | null> {
  if (!(await connect())) return null;
  const user = await ask("Invite a Collaborator", "GitHub username of the person who can edit this paper", "", "Invite");
  if (!user) return null;
  const repo = await invoke<string>("github_invite", { dir, user });
  return `Invited ${user}. GitHub emails them a link to accept, then they can open github.com/${repo}`;
}

/** Download a paper; resolves to its new folder. */
export async function clone(): Promise<string | null> {
  if (!(await connect())) return null;
  const repo = await ask("Open from GitHub", "Repository link, or owner/name", "", "Choose Folder…");
  const parent = repo && (await open({ directory: true, title: "Where should the paper's folder go?" }));
  return parent ? invoke<string>("github_clone", { repo, parent }) : null;
}
