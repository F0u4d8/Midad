-- Math and cross-reference helpers for the selection.

local function sel(ctx) return ctx.selection and ctx.selection.text or "" end

midad.command("Inline Math", function(ctx) return "$" .. sel(ctx) .. "$" end)
midad.command("Display Math", function(ctx) return "\\[\n" .. sel(ctx) .. "\n\\]" end)
midad.command("Reference", function(ctx) return "\\ref{" .. sel(ctx) .. "}" end)
midad.command("Citation", function(ctx) return "\\cite{" .. sel(ctx) .. "}" end)
