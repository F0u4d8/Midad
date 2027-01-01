//! Lua plugin host. One sandboxed Lua 5.4 state for all plugins:
//! no file access, io/os/package/debug libraries, and every call is cut off after 1 second.

use mlua::{HookTriggers, Lua, LuaOptions, LuaSerdeExt, StdLib, Table, Value, VmState};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

const TIME_LIMIT: Duration = Duration::from_secs(1);
const GIVE_UP: Duration = Duration::from_secs(2);
const MEMORY_LIMIT: usize = 256 << 20;

/// Built-in plugins, written against the same API as user plugins.
const BUILTIN: &[(&str, &str)] = &[
    ("wordcount", include_str!("../../plugins/wordcount.lua")),
    ("latex-snippets", include_str!("../../plugins/latex-snippets.lua")),
    ("wrap", include_str!("../../plugins/wrap.lua")),
    ("math", include_str!("../../plugins/math.lua")),
    ("arabic", include_str!("../../plugins/arabic.lua")),
    ("todo", include_str!("../../plugins/todo.lua")),
];

struct Deadline(Instant);

#[derive(Serialize, Deserialize, Clone)]
pub struct Command {
    pub name: String,
    pub key: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Snippet {
    trigger: String,
    body: String,
    detail: Option<String>,
}

/// What the UI needs once at startup.
#[derive(Serialize)]
pub struct Info {
    snippets: Vec<Snippet>,
    commands: Vec<Command>,
    errors: Vec<String>,
}

pub struct Plugins {
    lua: Arc<Mutex<Lua>>,
    stuck: AtomicBool,
    commands: Vec<Command>,
    snippets: Vec<Snippet>,
    load_errors: Vec<String>,
}

/// `ui` receives (event, payload) for midad.status / midad.notify.
pub type Ui = Box<dyn Fn(&str, serde_json::Value) + Send + Sync + 'static>;

const STUCK: &str = "a plugin is stuck, so plugins are off until Midad restarts";

/// Run `f` on its own thread and give up waiting after `GIVE_UP`.
/// The hook in `new_lua` stops runaway Lua code; this covers what it can't: one endless library call.
// ponytail: an abandoned thread keeps a core busy until quit; a killable plugin process would fix that.
fn with_deadline<T: Send + 'static>(lua: &Arc<Mutex<Lua>>, f: impl FnOnce(&Lua) -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    let lua = lua.clone();
    std::thread::spawn(move || {
        let lua = lua.lock().unwrap();
        lua.set_app_data(Deadline(Instant::now() + TIME_LIMIT));
        let _ = tx.send(f(&lua));
    });
    rx.recv_timeout(GIVE_UP).ok()
}

/// Call an internal prelude function, JSON in and out.
fn core(lua: &Lua, f: &str, args: Vec<serde_json::Value>) -> mlua::Result<serde_json::Value> {
    let args = args.iter().map(|a| lua.to_value(a)).collect::<mlua::Result<mlua::MultiValue>>()?;
    let core: Table = lua.named_registry_value("midad_core")?;
    let out: Value = core.get::<mlua::Function>(f)?.call(args)?;
    lua.from_value(out)
}

fn new_lua(ui: Arc<Ui>) -> Lua {
    let lua = Lua::new_with(StdLib::TABLE | StdLib::STRING | StdLib::UTF8 | StdLib::MATH | StdLib::COROUTINE, LuaOptions::default())
        .expect("lua state");
    lua.set_memory_limit(MEMORY_LIMIT).expect("lua memory limit");
    lua.set_app_data(Deadline(Instant::now() + TIME_LIMIT));
    // Global: also covers coroutines.
    lua.set_global_hook(HookTriggers { every_nth_instruction: Some(10_000), ..Default::default() }, |lua, _| {
        match lua.app_data_ref::<Deadline>() {
            Some(d) if Instant::now() > d.0 => Err(mlua::Error::runtime("plugin took longer than 1s, stopped")),
            _ => Ok(VmState::Continue),
        }
    })
    .expect("lua hook");

    let globals = lua.globals();
    // Lua's base library can read files (dofile, loadfile) and run unchecked bytecode (load).
    for f in ["dofile", "loadfile", "load"] {
        globals.set(f, Value::Nil).unwrap();
    }

    let midad = lua.create_table().unwrap();
    let u = ui.clone();
    midad.set("status", lua.create_function(move |_, (id, text): (String, Option<String>)| {
        u("plugin:status", serde_json::json!({ "id": id, "text": text }));
        Ok(())
    }).unwrap()).unwrap();
    midad.set("notify", lua.create_function(move |_, text: String| {
        ui("plugin:notify", serde_json::json!(text));
        Ok(())
    }).unwrap()).unwrap();
    globals.set("midad", midad).unwrap();

    let core: Table = lua.load(include_str!("prelude.lua")).set_name("prelude").eval().expect("prelude");
    lua.set_named_registry_value("midad_core", core).unwrap();
    lua
}

impl Plugins {
    /// Load the prelude, the built-ins, then `<dir>/plugins/*.lua`, `<dir>/plugins/*/init.lua`
    /// and `<dir>/init.lua`. Broken plugins are reported, never fatal.
    pub fn load(user_dir: Option<&Path>, ui: Ui) -> Plugins {
        let ui = Arc::new(ui);
        let mut sources: Vec<(String, String)> = BUILTIN.iter().map(|(n, s)| (n.to_string(), s.to_string())).collect();
        if let Some(dir) = user_dir {
            sources.extend(user_sources(dir));
        }
        let mut load_errors = Vec::new();
        // A plugin that hangs while loading takes its Lua state with it: start over without that plugin.
        let lua = 'retry: loop {
            let lua = Arc::new(Mutex::new(new_lua(ui.clone())));
            let mut errors = Vec::new();
            for (i, (name, code)) in sources.iter().enumerate() {
                let (n, code) = (name.clone(), code.clone());
                match with_deadline(&lua, move |lua| lua.load(code).set_name(n).exec().map_err(|e| e.to_string())) {
                    Some(Ok(())) => {}
                    Some(Err(e)) => errors.push(format!("plugin {name}: {e}")),
                    None => {
                        load_errors.push(format!("plugin {name}: stuck while loading, skipped"));
                        sources.remove(i);
                        continue 'retry;
                    }
                }
            }
            load_errors.extend(errors);
            break lua;
        };
        let (commands, snippets) = with_deadline(&lua, |lua| {
            let get = |f| core(lua, f, vec![]).unwrap_or_default();
            (serde_json::from_value(get("commands")).unwrap_or_default(), serde_json::from_value(get("snippets")).unwrap_or_default())
        })
        .unwrap_or_default();
        Plugins { lua, stuck: AtomicBool::new(false), commands, snippets, load_errors }
    }

    fn call(&self, f: &'static str, args: Vec<serde_json::Value>) -> Result<serde_json::Value, String> {
        if self.stuck.load(Ordering::Relaxed) {
            return Err(STUCK.into());
        }
        match with_deadline(&self.lua, move |lua| core(lua, f, args).map_err(|e| e.to_string())) {
            Some(r) => r,
            None => {
                self.stuck.store(true, Ordering::Relaxed);
                Err(STUCK.into())
            }
        }
    }

    pub fn commands(&self) -> Vec<Command> {
        self.commands.clone()
    }

    pub fn info(&self) -> Info {
        Info { snippets: self.snippets.clone(), commands: self.commands.clone(), errors: self.load_errors.clone() }
    }

    /// Run all handlers for `event`; returns their error messages.
    pub fn emit(&self, event: &str, data: serde_json::Value) -> Result<Vec<String>, String> {
        Ok(serde_json::from_value(self.call("emit", vec![event.into(), data])?).unwrap_or_default())
    }

    /// Run a command; a returned string replaces the editor selection.
    pub fn run(&self, name: &str, ctx: serde_json::Value) -> Result<Option<String>, String> {
        match self.call("run", vec![name.into(), ctx])? {
            serde_json::Value::Null => Ok(None),
            serde_json::Value::String(s) => Ok(Some(s)),
            serde_json::Value::Number(n) => Ok(Some(n.to_string())),
            _ => Err("a command must return a string or nothing".into()),
        }
    }
}

fn user_sources(dir: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir.join("plugins")) {
        let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for p in paths {
            let file = if p.is_dir() { p.join("init.lua") } else { p.clone() };
            if file.extension().is_some_and(|e| e == "lua") {
                if let Ok(code) = fs::read_to_string(&file) {
                    out.push((p.file_stem().unwrap_or_default().to_string_lossy().into_owned(), code));
                }
            }
        }
    }
    if let Ok(code) = fs::read_to_string(dir.join("init.lua")) {
        out.push(("init.lua".into(), code));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Mutex as M;

    fn host(user: &str) -> (Plugins, Arc<M<Vec<String>>>) {
        // unique per call: tests run in parallel
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("midad-plugins-{}-{n}", std::process::id()));
        fs::create_dir_all(dir.join("plugins")).unwrap();
        fs::write(dir.join("init.lua"), user).unwrap();
        let seen = Arc::new(M::new(Vec::new()));
        let s = seen.clone();
        let p = Plugins::load(Some(&dir), Box::new(move |ev, v| s.lock().unwrap().push(format!("{ev} {v}"))));
        fs::remove_dir_all(&dir).unwrap();
        (p, seen)
    }

    #[test]
    fn builtins_load_and_wordcount_reports() {
        let (p, seen) = host("");
        assert!(p.info().errors.is_empty(), "{:?}", p.info().errors);
        assert!(p.info().snippets.iter().any(|s| s.trigger == "fig"));
        p.emit("save", json!({ "path": "/a.tex", "text": "\\section{مقدمة} Hello world % comment\n$x$ نص" })).unwrap();
        // counted: مقدمة Hello world نص  (commands, comments and math dropped)
        assert!(seen.lock().unwrap().iter().any(|e| e.contains("4 words")), "{:?}", seen.lock().unwrap());
    }

    #[test]
    fn commands_transform_selection() {
        let (p, _) = host("");
        assert!(p.commands().iter().any(|c| c.name == "Bold"));
        let out = p.run("Bold", json!({ "selection": { "text": "hi" } })).unwrap();
        assert_eq!(out.as_deref(), Some("\\textbf{hi}"));
    }

    #[test]
    fn new_builtins_work() {
        let (p, seen) = host("");
        assert!(p.info().snippets.iter().any(|s| s.trigger == "arabic"));
        let out = p.run("Inline Math", json!({ "selection": { "text": "x^2" } })).unwrap();
        assert_eq!(out.as_deref(), Some("$x^2$"));
        p.emit("save", json!({ "text": "a % TODO one\n50\\% done TODO\nb % FIXME\n" })).unwrap();
        assert!(seen.lock().unwrap().iter().any(|e| e.contains("2 TODOs")), "{:?}", seen.lock().unwrap());
    }

    #[test]
    fn word_count_skips_preamble_and_keys() {
        let (p, seen) = host("");
        let text = "\\documentclass{article}\n\\begin{document}\nCosts \\$5 or \\$6, see~\\cite{a,b} \\textbf{now}.\n\\end{document}";
        p.emit("save", json!({ "text": text })).unwrap();
        assert!(seen.lock().unwrap().iter().any(|e| e.contains("\"6 words")), "{:?}", seen.lock().unwrap());
    }

    #[test]
    fn plugins_cannot_read_files_or_outlive_the_limit() {
        let (p, _) = host(r#"
            assert(not dofile and not loadfile and not load)
            midad.command("coroutine", function() coroutine.wrap(function() while true do end end)() end)
            midad.command("memory", function() local t = {} while true do t[#t+1] = ("x"):rep(1e6) .. #t end end)
            midad.command("ok", function() return "ok" end)
            midad.command("pattern", function() return (("a"):rep(5000)):find(".-.-.-.-b") end)
        "#);
        assert!(p.info().errors.is_empty(), "{:?}", p.info().errors);
        let start = Instant::now();
        assert!(p.run("coroutine", json!({})).unwrap_err().contains("longer than 1s"));
        assert!(p.run("memory", json!({})).is_err());
        assert_eq!(p.run("ok", json!({})).unwrap().as_deref(), Some("ok"));
        assert_eq!(p.run("pattern", json!({})).unwrap_err(), STUCK);
        assert_eq!(p.run("ok", json!({})).unwrap_err(), STUCK); // returns at once instead of queueing
        assert!(start.elapsed() < Duration::from_secs(6));
    }

    #[test]
    fn plugin_stuck_at_startup_is_skipped() {
        let (p, _) = host(r#"(("a"):rep(5000)):find(".-.-.-.-b")"#);
        assert!(p.info().errors[0].contains("stuck while loading"), "{:?}", p.info().errors);
        assert!(p.commands().iter().any(|c| c.name == "Bold")); // built-ins still work
    }

    #[test]
    fn sandbox_errors_and_runaway_loops_are_contained() {
        let (p, _) = host(r#"
            midad.on("save", function() error("boom") end)
            midad.command("Loop", function() while true do end end)
            midad.command("Escape", function() return io.open("/etc/passwd") end)
        "#);
        let errs = p.emit("save", json!({ "text": "" })).unwrap();
        assert!(errs.iter().any(|e| e.contains("boom")));
        assert!(p.run("Loop", json!({})).unwrap_err().contains("longer than 1s"));
        assert!(p.run("Escape", json!({})).is_err()); // no io library
        // still usable afterwards
        assert_eq!(p.run("Bold", json!({ "selection": { "text": "x" } })).unwrap().as_deref(), Some("\\textbf{x}"));
    }

    #[test]
    fn broken_user_plugin_is_reported_not_fatal() {
        let (p, _) = host("this is not lua");
        assert!(p.info().errors.iter().any(|e| e.starts_with("plugin init.lua")));
        assert!(p.commands().iter().any(|c| c.name == "Bold"));
    }
}
