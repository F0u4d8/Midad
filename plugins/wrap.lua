-- Wrap the selection in a command. Shows how a command returns text to replace the selection.

local function wrap(cmd)
  return function(ctx)
    return "\\" .. cmd .. "{" .. (ctx.selection and ctx.selection.text or "") .. "}"
  end
end

midad.command("Bold", wrap("textbf"), { key = "CmdOrCtrl+Shift+B" })
midad.command("Italic", wrap("emph"), { key = "CmdOrCtrl+Shift+I" })
midad.command("Monospace", wrap("texttt"))
