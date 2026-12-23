import assert from "node:assert";
import { figure, graphicxAt, imageStem, parseCells, table } from "./insert.ts";

assert.deepEqual(parseCells('a\t"b ""x""\nc"\t\r\n1\t2\t\r\n\r\n'), [["a", 'b "x" c'], ["1", "2"]]);
assert.deepEqual(parseCells('5" pipe\t"half\nx'), [['5" pipe', '"half'], ["x", ""]]);
assert.deepEqual(parseCells("\tb\n"), [["", "b"]]);
assert.equal(table("Name\tCost ($)\tNote\nA_1\t-1,200.5\t[x]\n[B]\t٣٥%\t{y}\n"), `\\begin{table}[htbp]
	\\centering
	\\caption{\${Caption}}
	\\label{tab:\${label}}
	\\begin{tabular}{lrl}
		\\hline
		Name & Cost (\\$) & Note \\\\
		\\hline
		A\\_1 & -1,200.5 & [x] \\\\
		{}[B] & ٣٥\\% & \\\\{y\\\\} \\\\
		\\hline
	\\end{tabular}
\\end{table}`);
assert.equal(table("one"), null);
assert.equal(table("\n\t\n"), null);

assert.match(figure("figures/my-plot.png"), /\{figures\/my-plot\.png\}[^]*fig:\$\{my-plot\}/);
assert.equal(imageStem("/x/Screen Shot 2026_01.02 #1.png"), "Screen-Shot-2026-01-02-1");
assert.equal(imageStem("/x/نتائج.jpg"), "نتائج");
assert.equal(imageStem("%%.png"), "figure");
assert.equal(graphicxAt("\\documentclass{a}\n\\usepackage{amsmath, graphicx}"), null);
assert.equal(graphicxAt("% \\usepackage{graphicx}\n\\documentclass[x]{a}\n"), 44);
console.log("insert ok");
