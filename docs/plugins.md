# Writing Midad plugins

Plugins are Lua 5.4 files. Midad loads, in order:

1. the built-in plugins in [`plugins/`](../plugins) (they use the same API, read them as examples)
2. `~/Library/Application Support/org.midad.app/plugins/*.lua` and `plugins/<name>/init.lua`
3. `~/Library/Application Support/org.midad.app/init.lua` (your personal config)

Restart Midad after changing a plugin.

## Example

```lua
-- plugins/shout.lua
midad.command("Uppercase", function(ctx)
  return ctx.selection.text:upper()      -- returned text replaces the selection
end, { key = "CmdOrCtrl+Shift+U" })

midad.on("build", function(b)
  if b.ok and b.ms > 5000 then midad.notify("Slow build: " .. b.ms .. " ms") end
end)
```

## API

| Function | What it does |
|---|---|
| `midad.on(event, fn)` | Call `fn(data)` on `"open"` / `"save"` (`{path, text}`; no `path` for a new, untitled document) or `"build"` (`{ok, ms, pdf}`). |
| `midad.command(name, fn, opts?)` | Add `name` to the **Plugins** menu. `opts.key` sets a shortcut (`"CmdOrCtrl+Shift+E"`). `fn(ctx)` gets `{path, text, line, selection = {from, to, text}}`; return a string to replace the selection. |
| `midad.snippet(trigger, body, detail?)` | Offer `body` in completion when typing `trigger`. Fields: `${1:placeholder}`, `${2}`; Tab moves between them. Multi-line bodies are offered at the start of a line only. |
| `midad.status(id, text)` | Show `text` in the status bar under `id`; `nil` removes it. |
| `midad.notify(text)` | Show a message in the status bar for a few seconds. |

## Rules

- **Sandboxed:** only the `string`, `table`, `math`, `utf8` and `coroutine` libraries exist. No `io`, `os`, `require`, `debug`, `load`, `loadfile` or `dofile`, so plugins can't touch files or run programs.
- **1 second per call:** a handler or command running longer is stopped with an error. If it's stuck inside one library call (such as a very slow `string.find`), plugins are turned off until Midad restarts.
- **256 MB of memory** for all plugins together.
- **Errors don't break Midad:** they show in the status bar; other plugins keep running.
- Selection offsets (`from`, `to`) are in UTF-16 code units (editor positions), not bytes.
- Lua strings are bytes: use `utf8.len(s)` to count characters in Arabic or other non-ASCII text.
