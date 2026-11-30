//! Lua plugin host. One sandboxed Lua 5.4 state for all plugins:
//! no io/os/package/debug libraries, and every call is cut off after 1 second.

use mlua::{HookTriggers, Lua, LuaOptions, LuaSerdeExt, StdLib, Table, Value, VmState};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

const TIME_LIMIT: Duration = Duration::from_secs(1);

/// Built-in plugins, written against the same API as user plugins.
const BUILTIN: &[(&str, &str)] = &[
    ("wordcount", include_str!("../../plugins/wordcount.lua")),
    ("latex-snippets", include_str!("../../plugins/latex-snippets.lua")),
    ("wrap", include_str!("../../plugins/wrap.lua")),
];

struct Deadline(Instant);

#[derive(Serialize, Deserialize, Clone)]
pub struct Command {
    pub name: String,
    pub key: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Snippet {
    trigger: String,
    body: String,
    detail: Option<String>,
}

/// What the UI needs once at startup.
#[derive(Serialize)]
pub struct Info {
    snippets: Vec<Snippet>,
    errors: Vec<String>,
}

pub struct Plugins {
    lua: Mutex<Lua>,
    load_errors: Vec<String>,
}

/// `ui` receives (event, payload) for midad.status / midad.notify.
pub type Ui = Box<dyn Fn(&str, serde_json::Value) + Send + Sync + 'static>;

impl Plugins {
    /// Load the prelude, the built-ins, then `<dir>/plugins/*.lua`, `<dir>/plugins/*/init.lua`
    /// and `<dir>/init.lua`. Broken plugins are reported, never fatal.
    pub fn load(user_dir: Option<&Path>, ui: Ui) -> Plugins {
        let lua = Lua::new_with(StdLib::TABLE | StdLib::STRING | StdLib::UTF8 | StdLib::MATH | StdLib::COROUTINE, LuaOptions::default())
            .expect("lua state");
        lua.set_app_data(Deadline(Instant::now() + TIME_LIMIT));
        lua.set_hook(HookTriggers { every_nth_instruction: Some(10_000), ..Default::default() }, |lua, _| {
            match lua.app_data_ref::<Deadline>() {
                Some(d) if Instant::now() > d.0 => Err(mlua::Error::runtime("plugin took longer than 1s, stopped")),
                _ => Ok(VmState::Continue),
            }
        })
        .expect("lua hook");

        let midad = lua.create_table().unwrap();
        let ui = std::sync::Arc::new(ui);
        let u = ui.clone();
        midad.set("status", lua.create_function(move |_, (id, text): (String, Option<String>)| {
            u("plugin:status", serde_json::json!({ "id": id, "text": text }));
            Ok(())
        }).unwrap()).unwrap();
        let u = ui.clone();
        midad.set("notify", lua.create_function(move |_, text: String| {
            u("plugin:notify", serde_json::json!(text));
            Ok(())
        }).unwrap()).unwrap();
        lua.globals().set("midad", midad).unwrap();

        let core: Table = lua.load(include_str!("prelude.lua")).set_name("prelude").eval().expect("prelude");
        lua.set_named_registry_value("midad_core", core).unwrap();

        let mut sources: Vec<(String, String)> = BUILTIN.iter().map(|(n, s)| (n.to_string(), s.to_string())).collect();
        if let Some(dir) = user_dir {
            sources.extend(user_sources(dir));
        }
        let mut load_errors = Vec::new();
        for (name, code) in sources {
            lua.set_app_data(Deadline(Instant::now() + TIME_LIMIT));
            if let Err(e) = lua.load(code).set_name(&name).exec() {
                load_errors.push(format!("plugin {name}: {e}"));
            }
        }
        Plugins { lua: Mutex::new(lua), load_errors }
    }

    fn call<R: mlua::FromLuaMulti>(&self, f: &str, args: impl mlua::IntoLuaMulti) -> Result<R, String> {
        let lua = self.lua.lock().unwrap();
        lua.set_app_data(Deadline(Instant::now() + TIME_LIMIT));
        let core: Table = lua.named_registry_value("midad_core").map_err(|e| e.to_string())?;
        core.get::<mlua::Function>(f).and_then(|f| f.call(args)).map_err(|e| e.to_string())
    }

    pub fn commands(&self) -> Vec<Command> {
        let lua = self.lua.lock().unwrap();
        let core: Table = lua.named_registry_value("midad_core").unwrap();
        let v: Value = core.get::<mlua::Function>("commands").and_then(|f| f.call(())).unwrap_or(Value::Nil);
        lua.from_value(v).unwrap_or_default()
    }

    pub fn info(&self) -> Info {
        let lua = self.lua.lock().unwrap();
        let core: Table = lua.named_registry_value("midad_core").unwrap();
        let v: Value = core.get::<mlua::Function>("snippets").and_then(|f| f.call(())).unwrap_or(Value::Nil);
        Info { snippets: lua.from_value(v).unwrap_or_default(), errors: self.load_errors.clone() }
    }

    /// Run all handlers for `event`; returns their error messages.
    pub fn emit(&self, event: &str, data: serde_json::Value) -> Result<Vec<String>, String> {
        let arg = { self.lua.lock().unwrap().to_value(&data).map_err(|e| e.to_string())? };
        let errors: Value = self.call("emit", (event, arg))?;
        let lua = self.lua.lock().unwrap();
        Ok(lua.from_value(errors).unwrap_or_default())
    }

    /// Run a command; a returned string replaces the editor selection.
    pub fn run(&self, name: &str, ctx: serde_json::Value) -> Result<Option<String>, String> {
        let arg = { self.lua.lock().unwrap().to_value(&ctx).map_err(|e| e.to_string())? };
        self.call("run", (name, arg))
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
    use std::sync::{Arc, Mutex as M};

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
