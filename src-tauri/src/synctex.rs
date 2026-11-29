//! Minimal SyncTeX reader: PDF position <-> source line.
//! Format: https://github.com/jlaurens/synctex (records like `g1,3:11380982,8865055`).

use serde::Serialize;
use std::{collections::HashMap, path::{Path, PathBuf}};

const NONE: usize = usize::MAX;

#[derive(Clone, Copy)]
struct Rec {
    kind: u8, // '[' vbox, '(' hbox, 'h'/'v' void box, 'g' glue, 'k' kern, '$' math, 'x' current
    page: u32,
    tag: u32,
    line: u32,
    h: i64,
    v: i64,
    w: i64,
    ht: i64,
    dp: i64,
    parent: usize,
}

pub struct Synctex {
    inputs: HashMap<u32, PathBuf>,
    recs: Vec<Rec>,
    scale: f64, // TeX scaled points -> PDF points (bp)
}

/// A typeset line in PDF points, origin at the page's top-left.
#[derive(Serialize, Debug, PartialEq)]
pub struct Spot {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

fn is_box(kind: u8) -> bool {
    kind == b'(' || kind == b'['
}

impl Synctex {
    // ponytail: ignores "X/Y Offset" (always 0 for XeTeX/pdfTeX output).
    pub fn parse(text: &str) -> Synctex {
        let (mut unit, mut mag) = (1.0, 1000.0);
        let mut s = Synctex { inputs: HashMap::new(), recs: Vec::new(), scale: 1.0 };
        let mut page = 0;
        let mut stack: Vec<usize> = Vec::new();

        for l in text.lines() {
            if let Some(rest) = l.strip_prefix("Input:") {
                if let Some((tag, p)) = rest.split_once(':') {
                    if let (Ok(tag), false) = (tag.parse(), p.is_empty()) {
                        s.inputs.insert(tag, PathBuf::from(p));
                    }
                }
                continue;
            }
            if let Some(u) = l.strip_prefix("Unit:") {
                unit = u.parse().unwrap_or(1.0);
                continue;
            }
            if let Some(m) = l.strip_prefix("Magnification:") {
                mag = m.parse().unwrap_or(1000.0);
                continue;
            }
            let Some(&kind) = l.as_bytes().first() else { continue };
            match kind {
                b'{' => page = l[1..].parse().unwrap_or(0),
                b']' | b')' => {
                    stack.pop();
                }
                b'[' | b'(' | b'h' | b'v' | b'g' | b'k' | b'$' | b'x' => {
                    let n: Vec<i64> = l[1..].split([',', ':']).map_while(|x| x.parse().ok()).collect();
                    let idx = if n.len() >= 4 {
                        s.recs.push(Rec {
                            kind,
                            page,
                            tag: n[0] as u32,
                            line: n[1] as u32,
                            h: n[2],
                            v: n[3],
                            w: *n.get(4).unwrap_or(&0),
                            ht: *n.get(5).unwrap_or(&0),
                            dp: *n.get(6).unwrap_or(&0),
                            parent: *stack.last().unwrap_or(&NONE),
                        });
                        s.recs.len() - 1
                    } else {
                        NONE
                    };
                    if is_box(kind) {
                        stack.push(idx); // push even on parse failure so ')' / ']' stay balanced
                    }
                }
                _ => {}
            }
        }
        s.scale = unit * mag / 1000.0 / 65781.76;
        s
    }

    /// Source line -> where it was typeset. Uses the first record at `line`,
    /// or the next line that produced output (blank lines and comments produce none).
    pub fn view(&self, file: &Path, line: u32) -> Option<Spot> {
        let tags: Vec<u32> = self.inputs.iter().filter(|(_, p)| same_file(p, file)).map(|(t, _)| *t).collect();
        let r = self
            .recs
            .iter()
            .filter(|r| tags.contains(&r.tag) && r.line >= line)
            .min_by_key(|r| (r.line, is_box(r.kind)))?; // first in document order among ties
        let b = match r.parent {
            p if p != NONE && self.recs[p].kind == b'(' => &self.recs[p],
            _ => r,
        };
        let k = self.scale;
        Some(Spot {
            page: r.page,
            x: b.h as f64 * k,
            y: (b.v - b.ht) as f64 * k,
            w: b.w as f64 * k,
            h: (b.ht + b.dp) as f64 * k,
        })
    }

    /// PDF point (bp, top-left origin) -> (source file, line).
    /// Picks the typeset line under the point (or the nearest one), then the word just left of it:
    /// line boxes carry the paragraph's *last* line, but glue/kern records carry each word's own line.
    pub fn edit(&self, page: u32, x: f64, y: f64) -> Option<(PathBuf, u32)> {
        let (x, y) = ((x / self.scale) as i64, (y / self.scale) as i64);
        let hboxes = || {
            self.recs.iter().enumerate().filter(|(_, r)| r.page == page && r.kind == b'(' && r.w > 0)
        };
        let vdist = |r: &Rec| (r.v - r.ht - y).max(y - r.v - r.dp).max(0);
        let (hi, hb) = hboxes()
            .filter(|(_, r)| vdist(r) == 0 && r.h <= x && x <= r.h + r.w)
            .min_by_key(|(_, r)| r.w * (r.ht + r.dp)) // innermost
            .or_else(|| hboxes().min_by_key(|(_, r)| vdist(r)))?;

        let leaves = || self.recs.iter().filter(|r| r.parent == hi && !is_box(r.kind));
        let pick = leaves()
            .filter(|r| r.h <= x)
            .max_by_key(|r| r.h)
            .or_else(|| leaves().min_by_key(|r| r.h))
            .unwrap_or(hb);
        Some((self.inputs.get(&pick.tag)?.clone(), pick.line))
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Real Tectonic output for: line 3-4 = paragraph 1, line 6 = "Second paragraph $x^2$ math.",
    // line 7 = \input{sub/chap} whose line 1 is typeset at the end of the same paragraph.
    const SAMPLE: &str = "SyncTeX Version:1
Input:1:/doc.tex
Input:2:
Input:7:/sub/chap.tex
Magnification:1000
Unit:1
Content:
{1
[1,8:4736287,46220575:26673152,41484288,0
[1,8:8799519,44254495:22609920,36044800,0
(1,5:8799519,8865055:22609920,462029,135003
h1,3:8799519,8865055:983040,0,0
g1,3:11380982,8865055
g1,4:18234082,8865055
k1,5:31409439,8865055:8722841
)
(1,8:8799519,9651487:22609920,533465,135003
h1,6:8799519,9651487:983040,0,0
g1,6:12003574,9651487
g7,1:20543007,9651487
k1,8:31409439,9651487:7824906
)
]
]
}1
";

    fn pt(sp: i64) -> f64 {
        sp as f64 / 65781.76
    }

    #[test]
    fn edit_picks_word_line_not_paragraph_line() {
        let s = Synctex::parse(SAMPLE);
        // click on the first typeset line, just right of the glue from source line 4
        assert_eq!(s.edit(1, pt(18300000), pt(8800000)), Some(("/doc.tex".into(), 4)));
        // click at the start of the first line -> line 3
        assert_eq!(s.edit(1, pt(9000000), pt(8800000)), Some(("/doc.tex".into(), 3)));
        // second typeset line, inside text that came from \input{sub/chap}
        assert_eq!(s.edit(1, pt(21000000), pt(9600000)), Some(("/sub/chap.tex".into(), 1)));
        // click in the margin between lines -> nearest line still resolves
        assert!(s.edit(1, pt(9000000), pt(9200000)).is_some());
    }

    #[test]
    fn view_finds_line_and_skips_to_next_output() {
        let s = Synctex::parse(SAMPLE);
        let spot = s.view(Path::new("/doc.tex"), 6).unwrap();
        assert_eq!(spot.page, 1);
        assert!((spot.y - pt(9651487 - 533465)).abs() < 1e-6); // top of the typeset line box
        // line 2 (\begin{document}) produced nothing -> next line with output (3)
        assert_eq!(s.view(Path::new("/doc.tex"), 2).unwrap().y, s.view(Path::new("/doc.tex"), 3).unwrap().y);
        assert!(s.view(Path::new("/other.tex"), 1).is_none());
    }
}
