-- Arabic / RTL documents (XeLaTeX + polyglossia, what Tectonic runs).

local s = midad.snippet

s("arabic", "\\usepackage{polyglossia}\n\\setmainlanguage{arabic}\n\\setotherlanguage{english}\n\\newfontfamily\\arabicfont[Script=Arabic]{${1:Amiri}}\n${2}", "Arabic preamble")
s("en", "\\textenglish{${1}}", "English inside Arabic")
s("ar", "\\textarabic{${1}}", "Arabic inside English")
s("ltr", "\\begin{english}\n\t${1}\n\\end{english}", "English block")
s("rtl", "\\begin{Arabic}\n\t${1}\n\\end{Arabic}", "Arabic block")
