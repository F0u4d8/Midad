-- Counts "% TODO" / "% FIXME" comments and shows the number in the status bar.

local function count(text)
  local n = 0
  for line in (text .. "\n"):gmatch("([^\n]*)\n") do
    local c = line:gsub("\\%%", ""):match("%%(.*)") -- comment part, escaped \% ignored
    if c and (c:find("TODO") or c:find("FIXME")) then n = n + 1 end
  end
  return n
end

local function update(doc)
  if not doc.text then return end
  local n = count(doc.text)
  midad.status("todo", n > 0 and (n .. " TODO" .. (n > 1 and "s" or "")) or nil)
end

midad.on("open", update)
midad.on("save", update)
