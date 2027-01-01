//! Papers on GitHub. The GitHub CLI (gh, downloaded on first use) signs in and keeps the token in the macOS
//! keychain or Windows's Credential Manager, so Midad never sees it; git does the rest.

use crate::{free_name, sys};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::oneshot,
};

type Res<T> = Result<T, String>;

/// Build leftovers that don't belong on GitHub (built PDFs are added by write_excludes).
const EXCLUDES: &[&str] = &["*.aux", "*.fls", "*.fdb_latexmk", "*.synctex.gz", "*.blg", "*.bcf", "*.run.xml", "*.midad~", ".DS_Store"];

/// The GitHub CLI release Midad downloads: the zip's name, its checksum, and the program inside.
const GH_VERSION: &str = "2.108.0";
#[cfg(windows)]
const GH: (&str, &str, &str) = ("gh_2.108.0_windows_amd64", "fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7", "bin/gh.exe");
#[cfg(all(not(windows), target_arch = "aarch64"))]
const GH: (&str, &str, &str) = ("gh_2.108.0_macOS_arm64", "1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509", "gh_2.108.0_macOS_arm64/bin/gh");
#[cfg(all(not(windows), not(target_arch = "aarch64")))]
const GH: (&str, &str, &str) = ("gh_2.108.0_macOS_amd64", "6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4", "gh_2.108.0_macOS_amd64/bin/gh");

/// Midad's own folder, for tools downloaded on first use. Set at startup.
pub static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The user's own gh if there is one, else Midad's copy (which may not be downloaded yet).
fn gh_path() -> PathBuf {
    let own = crate::path_dirs().into_iter().map(|d| d.join(format!("gh{}", std::env::consts::EXE_SUFFIX))).find(|p| p.is_file());
    own.unwrap_or_else(|| DATA_DIR.get().cloned().unwrap_or_default().join("gh").join(GH.2))
}

#[tauri::command]
pub fn github_ready() -> bool {
    gh_path().is_file()
}

#[tauri::command]
pub async fn github_install() -> Res<()> {
    install_gh(&DATA_DIR.get().ok_or("Midad's data folder can't be found")?.join("gh")).await
}

async fn install_gh(dir: &Path) -> Res<()> {
    install(&format!("https://github.com/cli/cli/releases/download/v{GH_VERSION}/{}.zip", GH.0), GH.1, dir).await
}

/// Download a zip (see download) and unpack it as `dir`, replacing an older version.
pub async fn install(url: &str, sha: &str, dir: &Path) -> Res<()> {
    let tmp = dir.with_extension("tmp"); // Midad's own folder, emptied each time
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let result = async {
        let (zip, new) = (tmp.join("tool.zip"), tmp.join("new"));
        download(url, sha, &zip).await?;
        sys::unpack(&zip, &new).await?;
        let _ = fs::remove_dir_all(dir); // an older version
        fs::rename(&new, dir).map_err(|e| e.to_string())
    }
    .await;
    let _ = fs::remove_dir_all(&tmp);
    result
}

/// Download `url` to `to`, but only if it is exactly the expected file.
pub async fn download(url: &str, sha: &str, to: &Path) -> Res<()> {
    let part = to.with_extension("part");
    let dir = to.parent().unwrap();
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    run(sys::curl()
        .current_dir(dir) // and only the file's name below: Windows's curl garbles Arabic folder names
        .args(["-sSLf", "--proto", "=https", "--connect-timeout", "20", "--speed-limit", "1000", "--speed-time", "30", "--max-filesize", "100000000", "-o"])
        .arg(part.file_name().unwrap())
        .arg(url))
    .await?;
    keep_if(&part, sha, to)
}

fn keep_if(part: &Path, sha: &str, to: &Path) -> Res<()> {
    let sum = Sha256::digest(fs::read(part).map_err(|e| e.to_string())?);
    if format!("{sum:x}") != sha {
        let _ = fs::remove_file(part);
        return Err("the download is damaged or was changed, so it wasn't installed. Try again".into());
    }
    fs::rename(part, to).map_err(|e| e.to_string())
}

fn gh() -> Command {
    let mut c = sys::program(gh_path());
    if let Ok(p) = std::env::join_paths(crate::path_dirs()) {
        c.env("PATH", p);
    }
    c.envs([("GH_HOST", "github.com"), ("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("GH_TELEMETRY", "false"), ("NO_COLOR", "1")]);
    c
}

pub fn git(dir: &Path) -> Command {
    let mut c = crate::command("git");
    if cfg!(windows) {
        c.args(["-c", "core.autocrlf=input"]); // or Git changes the line endings of files it downloads
    }
    let gh = sys::text(&gh_path()).replace('\'', r"'\''");
    c.current_dir(dir)
        .envs([("GIT_TERMINAL_PROMPT", "0"), ("GIT_EDITOR", "true"), ("LC_ALL", "C")])
        .args(["-c", "core.quotePath=false", "-c", "safe.bareRepository=explicit"])
        .args(["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=30"]) // give up on a dead connection
        .args(["-c", "credential.https://github.com.helper="]) // only gh's account, not an old saved password
        .arg("-c")
        .arg(format!("credential.https://github.com.helper=!'{gh}' auth git-credential"));
    c
}

/// Run to the end; stdout, or an error to show the user.
pub async fn run(c: &mut Command) -> Res<String> {
    let out = c.stdin(Stdio::null()).kill_on_drop(true).output().await;
    let out = out.map_err(|e| match c.as_std().get_program() == "git" && e.kind() == std::io::ErrorKind::NotFound {
        true => "Midad needs Git. Install Git for Windows from git-scm.com, then open Midad again".into(),
        false => e.to_string(),
    })?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').into());
    }
    Err(explain(&format!("{}\n{}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout))))
}

fn explain(log: &str) -> String {
    let has = |words: &[&str]| words.iter().any(|w| log.contains(w));
    if has(&["developer tools", "active developer path"]) {
        "Midad needs Apple's Git. Install the command line developer tools that macOS offers (or run xcode-select --install in Terminal), then try again".into()
    } else if has(&["Could not resolve host", "error connecting to", "dial tcp", "Failed to connect"]) {
        "no internet connection".into()
    } else if has(&["[rejected]", "[remote rejected]"]) && has(&["fetch first", "non-fast-forward", "cannot lock ref"]) {
        "someone else synced at the same moment. Sync again".into()
    } else {
        log.trim().into()
    }
}

/// The signed-in account as (login, id); None if there is none.
async fn account() -> Res<Option<(String, String)>> {
    match run(gh().args(["api", "user", "-q", r#""\(.login) \(.id)""#])).await {
        Ok(s) => Ok(s.split_once(' ').map(|(login, id)| (login.into(), id.into()))),
        Err(e) if e.contains("gh auth login") || e.contains("HTTP 401") => Ok(None),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn github_user() -> Res<Option<String>> {
    Ok(account().await?.map(|(login, _)| login))
}

/// Cancels a sign-in that waits for the browser.
#[derive(Default)]
pub struct Login(Mutex<Option<oneshot::Sender<()>>>);

/// Sign in through the browser. Sends the one-time code as a `github-code` event, then waits
/// until the user has entered it on github.com.
#[tauri::command]
pub async fn github_login(app: AppHandle, login: State<'_, Login>) -> Res<()> {
    let (cancel, cancelled) = oneshot::channel();
    login.0.lock().unwrap().replace(cancel); // dropping an older sender cancels that sign-in
    let mut child = gh()
        .args(["auth", "login", "--web", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let wait = async {
        let mut log = String::new();
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            if let Some((_, code)) = line.split_once("one-time code: ") {
                let _ = app.emit("github-code", code.trim());
            }
            log += &(line + "\n");
        }
        match child.wait().await.map_err(|e| e.to_string())?.success() {
            true => Ok(()),
            false => Err(explain(&log)),
        }
    };
    tokio::select! {
        r = wait => r,
        _ = cancelled => Err("cancelled".into()),
    }
}

#[tauri::command]
pub fn github_cancel_login(login: State<'_, Login>) {
    login.0.lock().unwrap().take();
}

#[tauri::command]
pub async fn github_logout(user: String) -> Res<()> {
    run(gh().args(["auth", "logout", "--hostname", "github.com", "--user", &user])).await.map(|_| ())
}

/// `owner/name` from a link, a git remote or `owner/name` itself.
fn slug(s: &str) -> Option<String> {
    let s = s.trim();
    let path = match s.split_once("github.com") {
        Some((_, rest)) => rest.strip_prefix(['/', ':'])?,
        None if s.matches('/').count() == 1 => s,
        None => return None,
    };
    let mut parts = path.split(['/', '?', '#']);
    let (owner, name) = (parts.next()?, parts.next()?);
    let name = name.strip_suffix(".git").unwrap_or(name);
    let ok = |p: &str| !p.is_empty() && !p.starts_with(['-', '.']) && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    (ok(owner) && ok(name.trim_start_matches('.')) && !name.starts_with("..")).then(|| format!("{owner}/{name}"))
}

/// Is `dir` a repository? An error if it only sits inside a bigger one, whose other files
/// must not be uploaded by surprise.
async fn is_repo(dir: &Path) -> Res<bool> {
    let top = match run(git(dir).args(["rev-parse", "--show-toplevel"])).await {
        Ok(t) => PathBuf::from(t),
        Err(e) if e.contains("not a git repository") => return Ok(false),
        Err(e) => return Err(e),
    };
    match top.canonicalize().ok() == dir.canonicalize().ok() {
        true => Ok(true),
        false => Err(format!("this folder is part of a bigger Git repository. Open {} instead", top.display())),
    }
}

async fn origin(dir: &Path) -> Res<Option<String>> {
    Ok(if is_repo(dir).await? { run(git(dir).args(["remote", "get-url", "origin"])).await.ok() } else { None })
}

async fn page(dir: &Path) -> Res<String> {
    let url = origin(dir).await?.ok_or("this paper isn't on GitHub yet. Use Publish to GitHub first")?;
    slug(&url).filter(|_| url.contains("github.com")).ok_or_else(|| format!("this paper is kept at {url}, not on GitHub"))
}

/// Keep build leftovers out of commits, through .git/info/exclude: the project's own files stay as they are.
/// `repo` is a git folder kept elsewhere (see preview).
async fn write_excludes(dir: &Path, repo: Option<&Path>) -> Res<()> {
    let git = || with_repo(git(dir), dir, repo);
    let file = dir.join(run(git().args(["rev-parse", "--git-path", "info/exclude"])).await?);
    let mut text = fs::read_to_string(&file).unwrap_or_default();
    let built = run(git().args(["ls-files", "-o", "-z", "--", "*.synctex.gz"])).await?;
    let pdfs = built.split('\0').filter_map(|f| f.strip_suffix(".synctex.gz")).map(|f| {
        let escaped: String = f.chars().flat_map(|c| "\\*?[".contains(c).then_some('\\').into_iter().chain([c])).collect();
        format!("/{escaped}.pdf")
    });
    for line in EXCLUDES.iter().map(|s| s.to_string()).chain(pdfs) {
        if !text.lines().any(|l| l == line) {
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text += &(line + "\n");
        }
    }
    fs::create_dir_all(file.parent().unwrap()).and_then(|_| fs::write(&file, text)).map_err(|e| e.to_string())
}

fn with_repo(mut c: Command, dir: &Path, repo: Option<&Path>) -> Command {
    if let Some(r) = repo {
        c.env("GIT_DIR", r).env("GIT_WORK_TREE", dir);
    }
    c
}

/// The files publishing would upload. Leaves no trace in a folder that isn't a repository yet.
async fn preview(dir: &Path) -> Res<Vec<String>> {
    if origin(dir).await?.is_some() {
        return Err("this paper already has an online repository. Use Sync".into());
    }
    let tmp = match is_repo(dir).await? {
        true => None,
        false => Some(std::env::temp_dir().join(format!("midad-preview-{}-{}", std::process::id(), crate::stamp(dir.as_os_str().as_encoded_bytes())))),
    };
    let list = async {
        if let Some(t) = &tmp {
            run(git(dir).args(["init", "-q", "--bare"]).arg(t)).await?;
        }
        write_excludes(dir, tmp.as_deref()).await?;
        run(with_repo(git(dir), dir, tmp.as_deref()).args(["ls-files", "-c", "-o", "--exclude-standard", "-z"])).await
    }
    .await;
    if let Some(t) = &tmp {
        let _ = fs::remove_dir_all(t);
    }
    Ok(list?.split('\0').filter(|f| !f.is_empty()).map(String::from).collect())
}

#[tauri::command]
pub async fn github_preview(dir: String) -> Res<Vec<String>> {
    preview(Path::new(&dir)).await
}

/// Options that name the commit's author, if git doesn't know one: the GitHub account, with its no-reply address.
async fn author(dir: &Path) -> Res<Vec<String>> {
    if run(git(dir).args(["config", "user.email"])).await.is_ok_and(|e| !e.is_empty()) {
        return Ok(Vec::new());
    }
    let (login, id) = account().await?.ok_or("connect to GitHub first")?;
    Ok(["-c".into(), format!("user.name={login}"), "-c".into(), format!("user.email={id}+{login}@users.noreply.github.com")].into())
}

/// Commit everything that changed, if anything did.
async fn commit(dir: &Path, author: &[String]) -> Res<()> {
    write_excludes(dir, None).await?;
    run(git(dir).args(["add", "-A"])).await?;
    let staged = run(git(dir).args(["diff", "--cached", "--name-only", "-z"])).await?;
    let names: Vec<_> = staged.split('\0').filter(|f| !f.is_empty()).collect();
    if names.is_empty() {
        return Ok(());
    }
    let more = if names.len() > 3 { format!(" and {} more", names.len() - 3) } else { String::new() };
    let text = format!("Update {}{more}", names[..names.len().min(3)].join(", "));
    run(git(dir).args(author).args(["commit", "-q", "-m", &text])).await.map(|_| ())
}

async fn push(dir: &Path, branch: &str) -> Res<()> {
    run(git(dir).args(["push", "-q", "origin", &format!("HEAD:refs/heads/{branch}")])).await.map(|_| ())
}

async fn branch(dir: &Path) -> Res<String> {
    run(git(dir).args(["symbolic-ref", "--short", "HEAD"])).await.map_err(|_| "this Git repository isn't on a branch. Switch to one with git first".into())
}

/// Create a repository on the user's account and upload the project; returns its `owner/name`.
#[tauri::command]
pub async fn github_publish(dir: String, name: String, private: bool) -> Res<String> {
    let dir = Path::new(&dir);
    let (login, _) = account().await?.ok_or("connect to GitHub first")?;
    let repo = slug(&format!("{login}/{name}")).ok_or("that repository name can't be used")?;
    if origin(dir).await?.is_some() {
        return Err("this paper already has an online repository. Use Sync".into());
    }
    if !is_repo(dir).await? {
        run(git(dir).args(["init", "-q", "-b", "main"])).await?;
    }
    commit(dir, &author(dir).await?).await?;
    run(git(dir).args(["rev-parse", "-q", "--verify", "HEAD"])).await.map_err(|_| "there are no files to upload")?;
    let branch = branch(dir).await?;
    run(gh().args(["repo", "create", &repo, if private { "--private" } else { "--public" }])).await?;
    run(git(dir).args(["remote", "add", "origin", &format!("https://github.com/{repo}.git")])).await?;
    push(dir, &branch).await.map_err(|e| format!("the repository was created but the upload failed. Use Sync to try again. {e}"))?;
    Ok(repo)
}

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Synced {
    pulled: bool,
    pushed: bool,
    conflicts: Vec<String>, // files both sides changed in the same place: nothing was merged or pushed
}

/// Commit, merge what others pushed, push. If both sides changed the same lines, `keep`
/// ("ours" or "theirs") decides those lines; without it the merge is undone and reported.
/// Either way both versions stay in the history.
// ponytail: syncs with the branch of the same name on `origin`; read the upstream setting if someone needs another.
async fn sync(dir: &Path, author: &[String], keep: Option<&str>) -> Res<Synced> {
    let branch = branch(dir).await?;
    if run(git(dir).args(["rev-parse", "-q", "--verify", "MERGE_HEAD"])).await.is_ok() {
        return Err("this Git repository has an unfinished merge. Finish it with git first".into());
    }
    commit(dir, author).await?;
    run(git(dir).args(["fetch", "-q", "origin"])).await?;
    let theirs = format!("refs/remotes/origin/{branch}");
    let head = async || run(git(dir).args(["rev-parse", "-q", "--verify", "HEAD"])).await.ok();
    let online = run(git(dir).args(["rev-parse", "-q", "--verify", &theirs])).await.is_ok();
    let before = head().await;
    if online {
        let mut merge = git(dir);
        merge.args(author).args(["merge", "-q", "--ff", "--no-edit"]);
        if let Some(k) = keep {
            merge.arg(if k == "ours" { "-Xours" } else { "-Xtheirs" });
        }
        if let Err(e) = run(merge.arg(&theirs)).await {
            let status = run(git(dir).args(["status", "--porcelain", "-z"])).await?;
            let open: Vec<_> = status.split('\0').filter_map(|l| l.split_at_checked(3))
                .filter(|(s, _)| ["UU ", "AA ", "DD ", "AU ", "UA ", "UD ", "DU "].contains(s)).collect();
            // One side deleted a file the other edited: git left the edited file there, and it stays.
            if keep.is_some() && !open.is_empty() && open.iter().all(|(s, _)| matches!(*s, "UD " | "DU ")) {
                run(git(dir).args(["add", "-A"])).await?;
                run(git(dir).args(author).args(["commit", "-q", "--no-edit"])).await?;
            } else {
                let _ = run(git(dir).args(["merge", "--abort"])).await; // fails if the merge never started
                if open.is_empty() || keep.is_some() {
                    return Err(e);
                }
                return Ok(Synced { conflicts: open.iter().map(|(_, f)| f.to_string()).collect(), ..Default::default() });
            }
        }
    }
    let after = head().await;
    if after.is_none() {
        return Ok(Synced::default()); // empty on both sides
    }
    let pushed = !online || run(git(dir).args(["rev-list", "--count", &format!("{theirs}..HEAD")])).await? != "0";
    if pushed {
        push(dir, &branch).await?;
    }
    Ok(Synced { pulled: before != after, pushed, conflicts: Vec::new() })
}

/// None: the project has no online repository yet.
#[tauri::command]
pub async fn github_sync(dir: String, keep: Option<String>) -> Res<Option<Synced>> {
    let dir = Path::new(&dir);
    if origin(dir).await?.is_none() {
        return Ok(None);
    }
    sync(dir, &author(dir).await?, keep.as_deref()).await.map(Some)
}

/// Let someone else edit the paper; returns its `owner/name`.
#[tauri::command]
pub async fn github_invite(dir: String, user: String) -> Res<String> {
    let repo = page(Path::new(&dir)).await?;
    let user = user.trim().trim_start_matches('@');
    if user.is_empty() || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("that isn't a GitHub username".into());
    }
    run(gh().args(["api", "--silent", "-X", "PUT", &format!("repos/{repo}/collaborators/{user}"), "-f", "permission=push"]))
        .await
        .map_err(|e| if e.contains("HTTP 404") { format!("GitHub has no user “{user}”, or you aren't the owner of {repo}") } else { e })?;
    Ok(repo)
}

/// Download a repository into a new folder inside `parent`; returns the folder.
#[tauri::command]
pub async fn github_clone(repo: String, parent: String) -> Res<String> {
    let repo = slug(&repo).ok_or("that isn't a GitHub repository. It looks like github.com/owner/name")?;
    let parent = Path::new(&parent);
    let dest = free_name(parent, repo.rsplit('/').next().unwrap());
    run(git(parent).args(["clone", "-q", "--", &format!("https://github.com/{repo}.git")]).arg(&dest)).await.map_err(|e| {
        if e.contains("not found") {
            format!("there is no {repo}, or you can't see it. If someone invited you, accept at https://github.com/{repo}/invitations first")
        } else {
            e
        }
    })?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Show the project's page in the browser, or without `dir` the page that asks for the sign-in code.
#[tauri::command]
pub async fn github_open(dir: Option<String>, app: AppHandle) -> Res<()> {
    let path = match dir {
        Some(d) => page(Path::new(&d)).await?,
        None => "login/device".into(),
    };
    app.opener().open_url(format!("https://github.com/{path}"), None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_repository_names() {
        for s in ["https://github.com/a-b/my.paper", "git@github.com:a-b/my.paper.git", "a-b/my.paper", " github.com/a-b/my.paper/tree/main?x#y ", "https://me@github.com/a-b/my.paper.git"] {
            assert_eq!(slug(s).as_deref(), Some("a-b/my.paper"), "{s}");
        }
        for s in ["", "paper", "a/b/c", "https://github.com/a", "a/..", "a/ورقة", "-a/b", "https://gitlab.com/a/b", "a/b c"] {
            assert_eq!(slug(s), None, "{s}");
        }
    }

    #[tokio::test]
    async fn keeps_only_the_expected_download() {
        let top = std::env::temp_dir().join(format!("midad-sha-{}", std::process::id()));
        let (part, to) = (top.join("x.part"), top.join("x"));
        fs::create_dir_all(&top).unwrap();
        fs::write(&part, "changed").unwrap();
        assert!(keep_if(&part, GH.1, &to).unwrap_err().contains("damaged"));
        assert!(!to.exists() && !part.exists());
        fs::write(&part, "abc").unwrap();
        keep_if(&part, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", &to).unwrap();
        assert!(to.exists());
        fs::remove_dir_all(&top).unwrap();
    }

    #[tokio::test]
    #[ignore = "downloads 14 MB; run after changing GH: cargo test -- --ignored"]
    async fn downloads_the_pinned_release() {
        let top = std::env::temp_dir().join(format!("midad-gh-real-{}", std::process::id()));
        let dir = top.join("gh");
        install_gh(&dir).await.unwrap();
        let v = run(Command::new(dir.join(GH.2)).arg("--version")).await.unwrap();
        assert!(v.contains(GH_VERSION), "{v}");
        assert!(!top.join("gh.tmp").exists());
        fs::remove_dir_all(&top).unwrap();
    }

    /// Two people and an online repository, all in local folders.
    #[tokio::test]
    async fn syncs_between_two_people() {
        let top = std::env::temp_dir().join(format!("midad-git-{}", std::process::id()));
        let (me, you, hub) = (top.join("my paper"), top.join("you"), top.join("hub.git"));
        fs::create_dir_all(&me).unwrap();
        let author: Vec<String> = ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"].map(String::from).into();
        let read = |d: &Path, f: &str| fs::read_to_string(d.join(f)).unwrap();
        let done = |pulled, pushed| Synced { pulled, pushed, conflicts: Vec::new() };

        for (f, text) in [("ورقة.tex", "one\ntwo\nthree\nfour\nfive\n"), ("ورقة.pdf", "built"), ("ورقة.synctex.gz", ""), ("figure.pdf", "figure"), ("data.csv", "1"), ("x.aux", "")] {
            fs::write(me.join(f), text).unwrap();
        }
        let mut files = preview(&me).await.unwrap();
        files.sort();
        assert_eq!(files, ["data.csv", "figure.pdf", "ورقة.tex"]);
        assert!(!me.join(".git").exists());

        run(git(&top).args(["init", "-q", "--bare", "-b", "main"]).arg(&hub)).await.unwrap();
        run(git(&me).args(["init", "-q", "-b", "main"])).await.unwrap();
        assert_eq!(origin(&me).await.unwrap(), None);
        run(git(&me).args(["remote", "add", "origin"]).arg(&hub)).await.unwrap();
        assert!(preview(&me).await.is_err());
        assert_eq!(sync(&me, &author, None).await.unwrap(), done(false, true));
        assert_eq!(sync(&me, &author, None).await.unwrap(), done(false, false));
        run(git(&top).args(["clone", "-q"]).arg(&hub).arg(&you)).await.unwrap();
        assert!(you.join("figure.pdf").exists() && !you.join("ورقة.pdf").exists() && !you.join("x.aux").exists());

        // Different lines: merged.
        fs::write(you.join("ورقة.tex"), "ONE\ntwo\nthree\nfour\nfive\n").unwrap();
        assert_eq!(sync(&you, &author, None).await.unwrap(), done(false, true));
        fs::write(me.join("ورقة.tex"), "one\ntwo\nthree\nfour\nFIVE\n").unwrap();
        assert_eq!(sync(&me, &author, None).await.unwrap(), done(true, true));
        assert_eq!(read(&me, "ورقة.tex"), "ONE\ntwo\nthree\nfour\nFIVE\n");
        assert_eq!(sync(&you, &author, None).await.unwrap(), done(true, false));

        // The same line, and a file one side deleted: reported, nothing lost, then decided.
        fs::write(you.join("ورقة.tex"), "ONE\ntwo\nyours\nfour\nFIVE\n").unwrap();
        fs::write(you.join("data.csv"), "2").unwrap();
        sync(&you, &author, None).await.unwrap();
        let mine = "ONE\ntwo\nmine\nfour\nFIVE\n";
        fs::write(me.join("ورقة.tex"), mine).unwrap();
        fs::remove_file(me.join("data.csv")).unwrap();
        let mut found = sync(&me, &author, None).await.unwrap().conflicts;
        found.sort();
        assert_eq!(found, ["data.csv", "ورقة.tex"]);
        assert_eq!(read(&me, "ورقة.tex"), mine);
        assert_eq!(sync(&me, &author, Some("ours")).await.unwrap(), done(true, true));
        assert_eq!(read(&me, "ورقة.tex"), mine);
        assert_eq!(read(&me, "data.csv"), "2");
        sync(&you, &author, None).await.unwrap();
        assert_eq!(read(&you, "ورقة.tex"), mine);

        // A paper inside a bigger repository is refused.
        fs::create_dir_all(me.join("sub")).unwrap();
        assert!(is_repo(&me.join("sub")).await.unwrap_err().contains("bigger"));
        fs::remove_dir_all(&top).unwrap();
    }
}
