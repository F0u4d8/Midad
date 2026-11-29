-- Common LaTeX structures as completion snippets. Type the trigger, pick it from the list,
-- then Tab between the ${n:...} fields.

local s = midad.snippet

s("beg", "\\begin{${1:env}}\n\t${2}\n\\end{${1:env}}", "environment")
s("sec", "\\section{${1:title}}\\label{sec:${2:label}}\n${3}", "section + label")
s("ssec", "\\subsection{${1:title}}\\label{sec:${2:label}}\n${3}", "subsection + label")
s("eq", "\\begin{equation}\n\t${1}\n\t\\label{eq:${2:label}}\n\\end{equation}", "numbered equation")
s("ali", "\\begin{align}\n\t${1} &= ${2}\n\\end{align}", "align")
s("item", "\\begin{itemize}\n\t\\item ${1}\n\\end{itemize}", "bullet list")
s("enum", "\\begin{enumerate}\n\t\\item ${1}\n\\end{enumerate}", "numbered list")
s("fig", "\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=${1:0.8}\\linewidth]{${2:file}}\n\t\\caption{${3:caption}}\n\t\\label{fig:${4:label}}\n\\end{figure}", "figure")
s("tab", "\\begin{table}[htbp]\n\t\\centering\n\t\\begin{tabular}{${1:ll}}\n\t\t${2}\n\t\\end{tabular}\n\t\\caption{${3:caption}}\n\t\\label{tab:${4:label}}\n\\end{table}", "table")
s("frac", "\\frac{${1}}{${2}}", "fraction")
