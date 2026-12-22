-- Word count in the status bar. Counts prose only: drops the preamble, comments, math, \commands
-- and arguments that aren't text (labels, citation keys, environment names, file names).
-- Works for Arabic and any script (words = runs of non-space characters).

local NOT_TEXT = {}
for name in ("begin end label ref eqref pageref autoref cref cite citep citet input include includegraphics "
  .. "usepackage documentclass bibliography bibliographystyle url"):gmatch("%a+") do NOT_TEXT[name] = true end

local function count(text)
  text = text:gsub("\\[%%$]", "")          -- escaped \% and \$ start no comment or math
             :gsub("%%[^\n]*", "")           -- comments
  text = text:match("\\begin{document}(.*)") or text
  text = text:gsub("~", " ")
             :gsub("\\(%a+)%*?%s*%b{}", function(name) if NOT_TEXT[name] then return " " end end)
             :gsub("\\(%a+)%*?%s*%b[]%s*%b{}", function(name) if NOT_TEXT[name] then return " " end end)
             :gsub("%$%$.-%$%$", " ")        -- display math $$...$$
             :gsub("%$.-%$", " ")            -- inline math $...$
             :gsub("\\%a+%*?", " ")          -- \commands
             :gsub("[{}%[%]]", " ")          -- braces and brackets
  local n = 0
  for w in text:gmatch("%S+") do
    if w:find("[%w\128-\255]") then n = n + 1 end -- not lone punctuation
  end
  return n
end

local function update(doc)
  if doc.text then midad.status("words", count(doc.text) .. " words") end
end

midad.on("open", update)
midad.on("save", update)
