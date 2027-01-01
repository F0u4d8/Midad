-- Pandoc filter for File > Export as Word: what Pandoc's LaTeX reader leaves unfinished.

-- The numbers TeX gave: \newlabel{key}{{number}{page}...}
local numbers = {}
local file = io.open("midad-labels.aux") -- only names without folders here: on Windows, Lua can't open Arabic ones
if file then
  for key, value in file:read("a"):gmatch("\\newlabel(%b{})(%b{})") do
    local number = value:sub(2, -2):match("^%b{}")
    if number then numbers[key:sub(2, -2)] = number:gsub("\\%a+%s*", ""):gsub("[{}]", "") end
  end
  file:close()
end

-- Pandoc numbers sections, figures and tables itself; other references stay "[key]".
local function link(el)
  local key = el.attributes["reference"]
  local number = key and numbers[key]
  if not number or pandoc.utils.stringify(el.content) ~= "[" .. key .. "]" then return end
  el.content = { pandoc.Str(el.attributes["reference-type"] == "eqref" and "(" .. number .. ")" or number) }
  return el
end

-- Put the number at the end of the labelled row.
-- ponytail: in align, a labelled row holding a matrix gets it after the matrix's first row.
local function math(el)
  local single = el.text:match("^%s*\\begin{equation}")
  local text, from = el.text, 1
  while true do
    local a, b, key = text:find("\\label%s*(%b{})", from)
    if not a then break end
    local number = numbers[key:sub(2, -2)]
    text = text:sub(1, a - 1) .. text:sub(b + 1)
    from = a
    if number then
      local stop = single and text:find("\\end{equation}%s*$") or text:find("\\\\", a) or text:find("\\end{%a+%*?}%s*$") or #text + 1
      text = text:sub(1, stop - 1):gsub("%s+$", "") .. "\\qquad\\text{(" .. number .. ")}" .. text:sub(stop)
    end
  end
  if text ~= el.text then return pandoc.Math(el.mathtype, text) end
end

-- \includegraphics{plot} has no extension, and Word can't show PDF figures.
local function image(el)
  for _, ext in ipairs({ "", ".pdf", ".png", ".jpg", ".jpeg", ".PDF", ".PNG", ".JPG" }) do
    local found, mime, data = pcall(pandoc.mediabag.fetch, el.src .. ext)
    if found and data then
      local name = el.src .. ext
      if data:sub(1, 5) == "%PDF-" then
        name, mime = name .. ".png", "image/png"
        data = pandoc.system.with_temporary_directory(".", "midad", function(dir)
          local out = assert(io.open(dir .. "/a.pdf", "wb"))
          out:write(data)
          out:close()
          if pandoc.system.os == "mingw32" then
            pandoc.pipe("powershell.exe", { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "midad-pdf-to-png.ps1", dir .. "/a.pdf", dir .. "/a.png" }, "")
          else
            pandoc.pipe("/usr/bin/sips", { "-s", "format", "png", "-Z", "2000", dir .. "/a.pdf", "--out", dir .. "/a.png" }, "")
          end
          local png = assert(io.open(dir .. "/a.png", "rb"))
          local bytes = png:read("a")
          png:close()
          return bytes
        end)
      end
      pandoc.mediabag.insert(name, mime, data)
      el.src = name
      return el
    end
  end
end

local function meta(m)
  local lang = m.lang and pandoc.utils.stringify(m.lang):sub(1, 2) or "en"
  if lang == "ar" then m.dir = "rtl" end
  m["reference-section-title"] = ({ ar = "المراجع", fr = "Références" })[lang] or "References"
  return m
end

-- In an Arabic paper, a French or English paragraph still runs left to right.
local function directions(doc)
  if not doc.meta.dir or pandoc.utils.stringify(doc.meta.dir) ~= "rtl" then return end
  return doc:walk({
    Para = function(p)
      local text = pandoc.utils.stringify(p)
      if text:find("%a") and not text:find("[\xD8-\xDB][\x80-\xBF]") then
        return pandoc.Div({ p }, { dir = "ltr" })
      end
    end,
  })
end

return { { Link = link, Math = math, Image = image, Meta = meta }, { Pandoc = directions } }
