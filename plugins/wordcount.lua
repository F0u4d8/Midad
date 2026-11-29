-- Word count in the status bar. Counts prose only: drops comments, math and \commands.
-- Works for Arabic and any script (words = runs of non-space characters).

local function count(text)
  text = text:gsub("\\%%", "")             -- escaped percent signs are not comments
             :gsub("%%[^\n]*", "")           -- comments
             :gsub("%$%$.-%$%$", " ")        -- display math $$...$$
             :gsub("%$.-%$", " ")            -- inline math $...$
             :gsub("\\%a+%*?", " ")          -- \commands
             :gsub("[{}%[%]]", " ")          -- braces and brackets
  local n = 0
  for _ in text:gmatch("%S+") do n = n + 1 end
  return n
end

local function update(doc)
  if doc.text then midad.status("words", count(doc.text) .. " words") end
end

midad.on("open", update)
midad.on("save", update)
