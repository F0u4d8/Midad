-- The midad.* plugin API. Loaded before any plugin.
-- midad.status / midad.notify are added by the Rust core.

local handlers, commands, snippets = {}, {}, {}

midad = midad or {}

--- React to an editor event: "open" {path, text}, "save" {path, text}, "build" {ok, ms, pdf}.
function midad.on(event, fn)
  handlers[event] = handlers[event] or {}
  table.insert(handlers[event], fn)
end

--- Add a command to the Plugins menu. opts.key is a shortcut like "CmdOrCtrl+Shift+E".
--- fn(ctx) gets {path, text, line, selection}; returning a string replaces the selection.
function midad.command(name, fn, opts)
  table.insert(commands, { name = name, fn = fn, key = opts and opts.key })
end

--- Add a completion snippet. Fields: ${1:placeholder}, ${2}, ... (CodeMirror snippet syntax).
function midad.snippet(trigger, body, detail)
  table.insert(snippets, { trigger = trigger, body = body, detail = detail })
end

-- Internal, called by the core. One failing handler doesn't stop the others.
local core = {}

function core.emit(event, data)
  local errors = {}
  for _, fn in ipairs(handlers[event] or {}) do
    local ok, err = pcall(fn, data)
    if not ok then table.insert(errors, tostring(err)) end
  end
  return errors
end

function core.run(name, ctx)
  for _, c in ipairs(commands) do
    if c.name == name then return c.fn(ctx) end
  end
  error("no such command: " .. name)
end

function core.commands()
  local out = {}
  for i, c in ipairs(commands) do out[i] = { name = c.name, key = c.key } end
  return out
end

function core.snippets() return snippets end

return core
