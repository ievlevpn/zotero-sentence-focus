/* Sentence Focus — a Zotero plugin (bootstrapped, Zotero 7+).
 *
 * A reading ruler that moves a sentence at a time instead of a line at a time.
 * The hard part is deciding where a sentence ends in a typeset PDF, where a
 * period may be a decimal point, an abbreviation, a subscript inside a formula,
 * an author initial or a list label — and where one sentence is spread over
 * several lines, two columns and a display equation.
 *
 * The text comes from Zotero's own pdf.js fork, which hands out structured
 * per-character data (`pdfDocument.getPageData`). That already gives us line
 * breaks, paragraph breaks (from real layout analysis) and soft-hyphen flags,
 * so this file only has to add the parts Zotero doesn't do: math detection,
 * display-equation blocks and sentence boundaries.
 *
 * No build step: plain bootstrapped plugin. Zip the folder — see README.md.
 */

// --- preferences -----------------------------------------------------------

const PREF = (k) => `extensions.zotero.sentenceFocus.${k}`;
const DEFAULTS = {
	style: "tint",              // tint | underline | dim
	color: "#ffd23f",
	opacity: 38,                // percent
	padding: 100,               // percent of the built-in breathing room
	behind: true,               // blend so the highlight sits under the ink
	granularity: "sentence",    // word | line | sentence | paragraph
	autoScroll: "offscreen",    // never | offscreen | always
	scrollMargin: 30,           // percent of the viewer height to keep clear at the top
	mergeDisplay: false,        // fold display equations into the neighbouring sentence
	clickMoves: "click",         // click | mod-click | off
	annotateKey: "alt-h",        // alt-h | mod-shift-h | mod-shift-u | off
	annotateColor: "#ffd400",    // last colour used for an annotation
	annotateType: "highlight",   // highlight | underline
	copyUnit: true,              // Cmd/Ctrl-C copies the step when nothing is selected
	jumpKey: "alt-j",            // alt-j | backslash | off
	toggleKey: "alt-r",          // alt-r | off
	readAloudKey: "alt-s",       // alt-s (Alt+S ruler to read-aloud, Alt+Shift+S back) | off
	followReadAloud: false,      // the ruler moves with read-aloud, sentence by sentence
	countReading: true,          // keep a count of what has been read in a tab
	resumeRuler: true,           // turn the ruler on again when a document comes back
	resume: "",                  // where the ruler was left, per document
};

function pref(key) {
	try {
		const v = Zotero.Prefs.get(PREF(key), true);
		if (v !== undefined && v !== null && v !== "") return v;
	} catch (e) { /* unset */ }
	return DEFAULTS[key];
}

// Clicking the page to put the ruler somewhere is what most people want, but
// it takes the click away from selecting text with a stray tap. The middle
// setting asks for the platform's own modifier — Cmd on a Mac, where Ctrl-click
// is the context menu, and Ctrl everywhere else.
const CLICK_MODES = ["click", "mod-click", "off"];

function clickMoves() {
	const v = pref("clickMoves");
	// This was a checkbox before v0.29; an old "no" still means never.
	if (v === false) return "off";
	if (v === true) return "click";
	const mode = String(v);
	return CLICK_MODES.includes(mode) ? mode : "click";
}

function clickOpens(e) {
	const mode = clickMoves();
	if (mode === "off") return false;
	if (mode !== "mod-click") return true;
	return onMac() ? e.metaKey : e.ctrlKey;
}

// --- math detection --------------------------------------------------------

// Font names that only ever carry formula glyphs. LaTeX subsets fonts as
// "ABCDEF+CMMI10", so these are substring tests, not exact ones. The bare
// /math/ catches the whole modern OpenType family at once (LatinModernMath,
// NewCMMath, XITSMath, TeXGyrePagellaMath, CambriaMath, FiraMath, ...).
// The TeX symbol fonts, whose radical hangs from a raised baseline (as the
// bigger ones in the extension fonts do).
const SYMBOL_FONT_RE = /(?:cm|lm|[rt]?tx|px|mt2?|ntx|npx|newtx|newpx)sy[a-z]*\d*$/i;
const MATH_FONT_RE = /cm(?:mi|sy|ex)|ms[ab]m|eu[fs]m|rsfs|bbold|stmary|wasy|[rt]tx(?:mi|sy|ex)|px(?:mi|sy)|mt2?(?:mi|sy|ex)|math/i;

// Symbol blocks that mean "formula" whatever font they came in.
function isMathCode(cp) {
	return (cp >= 0x2200 && cp <= 0x22ff)   // mathematical operators
		|| (cp >= 0x2190 && cp <= 0x21ff)   // arrows
		|| (cp >= 0x27c0 && cp <= 0x27ef)   // misc mathematical symbols A
		|| (cp >= 0x2980 && cp <= 0x2aff)   // misc mathematical symbols B / supplemental
		|| (cp >= 0x1d400 && cp <= 0x1d7ff) // mathematical alphanumeric symbols
		|| (cp >= 0x2100 && cp <= 0x214f)   // letterlike symbols
		|| cp === 0x00b1 || cp === 0x00d7 || cp === 0x00f7 || cp === 0x221e;
}

const GREEK = (cp) => (cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff);

// `greekIsMath` is decided per page: in a Greek-language document the alphabet
// is prose, and treating it as math would suppress every sentence break.
function isMathChar(ch, greekIsMath) {
	if (ch.mathFont !== undefined ? ch.mathFont : MATH_FONT_RE.test(ch.font)) return true;
	const cp = ch.c.codePointAt(0);
	if (isMathCode(cp)) return true;
	return greekIsMath && GREEK(cp);
}

const RELATION_RE = /[=≠≤≥≈≃≅≡∼<>∈∉⊂⊆⊃⊇→↦⇒⇔∝∫∑∏]/;

// Operator names, set in roman inside a formula. `n_min ≤ m ≤ n_max` under a
// union sign is algebra, not a sentence with two words in it.
const MATH_WORDS = new Set(`
min max sup inf lim log ln exp sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan
arg det dim ker tr rank span deg gcd lcm mod hom diag sgn erf card supp ess
`.trim().split(/\s+/));

// --- abbreviations ---------------------------------------------------------

// A period after one of these is never a sentence end, whatever follows. The
// list leans on what actually appears mid-sentence in mathematical writing:
// "by Thm. 2.1", "see Fig. 3", "w.r.t. the measure", "cf. Section 4".
const ABBREV_NEVER = new Set(`
fig figs eq eqs eqn eqns ineq sec secs ch chap chaps app apps thm thms prop props
lem lems def defn defs rem rems alg algs tbl tab tabs ref refs
cf viz approx approximately const incl excl
e.g i.e w.r.t s.t w.l.o.g w.p a.s a.e i.i.d q.e.d
dr prof mr mrs ms st jr sr mt messrs
univ dept inst inc ltd co corp assoc soc natl intl
vs v ibid op cit ed eds trans repr suppl rev
lim
`.trim().split(/\s+/));

// These are abbreviations only before a number — "no. 5", "p. 12", "Jan. 5",
// "max. 3" — and ordinary words otherwise: "the state of the art. Note that",
// "The cat sat. Then", "The answer is no. We move on".
const ABBREV_NUMBER = new Set(`
no nos vol vols pt pts p pp par pars col cols ln art artt
ex exs cor cors est ca circa resp
min max sup inf deg dim char var cov corr
jan feb mar apr jun jul aug sept sep oct nov dec
mon tue tues wed thu thurs fri sat sun
`.trim().split(/\s+/));

// Abbreviations a sentence can open with, pointing at a numbered thing.
const REFERENCE_WORDS = new Set(["fig", "figs", "eq", "eqs", "eqn", "sec", "secs", "ch", "chap", "thm", "lem", "cor",
	"prop", "tab", "tbl", "alg", "app", "def", "defn", "rem", "ex", "no", "nos", "vol", "p", "pp", "art", "ref", "refs"]);

// Words a sentence commonly starts with. Used only to tell "Appendix A. The
// bound follows" from "…and H. Weber": after a lone initial, a capitalised
// word that is not one of these is a surname.
const SENTENCE_OPENERS = new Set(`
the this that these those there then thus here they their them thereby therefore hence however
moreover furthermore nevertheless nonetheless finally first second third next now note observe
consider suppose assume since because although though while when where with without within
using given let define denote recall remark indeed instead rather also both each every all any
some one two three such but and for from into about after before under over between among
we our it its they he she his her one another each both either neither what which who whose how
proof lemma theorem corollary proposition definition example remark section chapter
`.trim().split(/\s+/));

// These do end sentences, but only when something sentence-shaped follows.
const ABBREV_MAYBE = new Set(["etc", "al", "ff", "seq", "et"]);

// Russian, read off the text before the stop rather than one token, since it
// spaces its two-part abbreviations: "т. е.", "и т. д.". The three kinds are
// the ones above: never an end ("см. рис. 3", "пер. Е. Андреевой"), an end
// only when a sentence follows ("и т. д. Потом", but "и др. (1990)"), and an
// abbreviation only before a number ("с. 272", "гл. 4").
const RU_ABBREV_NEVER_RE = /(?:^|[^\p{L}])(?:т\.\s?[екнч]|см|ср|рис|табл|напр|св|проф|акад|доц|пер|ред|букв|лат|греч|англ|франц)$/iu;
const RU_ABBREV_MAYBE_RE = /(?:^|[^\p{L}])(?:т\.\s?[дп]|др|пр)$/iu;
const RU_ABBREV_NUMBER_RE = /(?:^|[^\p{L}])(?:гл|стр|с|т|ч|п|вып|ок)$/iu;
// "в 1984 г.", "XIII в.": a year or a century, which ends a sentence as often
// as not. Told apart by what follows, as initials are: "1984 г. Эта книга"
// but "Во II в. Марк Аврелий".
const RU_DATE_RE = /(?:\d|(?:^|[^\p{L}])[IVXLC]+)\s?(?:г|гг|в|вв)$/u;
const RU_SENTENCE_OPENERS = new Set(`
это эта этот эти он она оно они мы я вы ты но и а однако в во на с со по к ко так тогда поэтому
здесь там все всё как когда если хотя уже даже именно при после до из от за для кроме затем потом
наконец итак ведь вот еще ещё его ее её их то та те тот такой такая такие между через без под над
у о об среди многие некоторые один одна одни нет да же лишь только теперь сейчас впрочем кроме
`.trim().split(/\s+/));

// --- materialising the char stream ----------------------------------------

// Zotero hands back one object per glyph across an Xray boundary; reading the
// same property twice there is not free. Copy each glyph once into a plain
// object and let everything downstream work on those. This is also what makes
// the analysis testable from node: the pure functions below never touch Zotero.
//
// char in:  { c, rect, inlineRect, fontSize, fontName, bold, italic, baseline,
//             rotation, spaceAfter, lineBreakAfter, paragraphBreakAfter, ignorable }
function materialize(raw) {
	const out = [];
	let greek = 0, letters = 0;
	// Font names repeat glyph after glyph; the regexes that read them run once
	// per font. The cache lives for this call only, so it cannot grow across
	// the documents a session opens.
	const fonts = new Map();
	const fontFacts = (name) => {
		let facts = fonts.get(name);
		if (!facts) {
			facts = { math: MATH_FONT_RE.test(name), extension: EXTENSION_FONT_RE.test(name.replace(/^[A-Z]{6}\+/, "")) };
			fonts.set(name, facts);
		}
		return facts;
	};
	for (const ch of raw) {
		const c = ch.c;
		if (!c) continue;
		const rect = ch.rect;
		// A glyph whose box is not a finite rectangle is not on the page: one
		// bad transform would otherwise size the column histogram by its
		// coordinate, or throw out of it.
		if (!rect || rect.length < 4 || !rect.every(Number.isFinite)) continue;
		let irect = ch.inlineRect || rect;
		const cp = c.codePointAt(0);
		const font = ch.fontName || "";
		const facts = fontFacts(font);
		// A TeX symbol font's radical hangs below its baseline, and TeX raises
		// that baseline until the top of the sign meets the bar over the
		// radicand — by most of an em. The box is drawn from the raised
		// baseline, so `√T` came back as a `√` floating into the line above,
		// which Zotero's layout took for a line of its own and ended the
		// paragraph there. The box is put where the ink is.
		let box = rect;
		if (c === "√" && (SYMBOL_FONT_RE.test(font) || facts.extension) && typeof ch.baseline === "number" && !ch.rotation) {
			const size = ch.fontSize || rect[3] - rect[1] || 10;
			box = [rect[0], ch.baseline - 0.96 * size, rect[2], ch.baseline + 0.04 * size];
			irect = [irect[0], box[1], irect[2], box[3]];
		}
		const radical = box !== rect;
		if (/\p{L}/u.test(c)) {
			letters++;
			if (GREEK(cp)) greek++;
		}
		out.push({
			c,
			rect: [box[0], box[1], box[2], box[3]],
			irect: [irect[0], irect[1], irect[2], irect[3]],
			size: Math.abs(ch.fontSize || (rect[3] - rect[1])) || 10,
			font,
			mathFont: facts.math,
			extension: facts.extension,
			bold: !!ch.bold,
			italic: !!ch.italic,
			baseline: typeof ch.baseline === "number" ? ch.baseline : rect[1],
			rot: ch.rotation || 0,
			space: !!ch.spaceAfter,
			lineEnd: !!ch.lineBreakAfter,
			paraEnd: !!ch.paragraphBreakAfter,
			skip: !!ch.ignorable,
			radical,
			math: false,
			marker: false,
		});
	}
	// A page that is mostly Greek letters is Greek prose, not algebra.
	const greekIsMath = !(letters > 40 && greek / letters > 0.2);
	for (const ch of out) ch.math = isMathChar(ch, greekIsMath);
	return out;
}

// --- lines -----------------------------------------------------------------

// A typed array sorts numbers natively, without a comparator call per step.
const median = (a) => {
	if (!a.length) return 0;
	const s = Float64Array.from(a).sort();
	return s[s.length >> 1];
};

const percentile = (a, p) => {
	if (!a.length) return 0;
	const s = Float64Array.from(a).sort();
	return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

// Split the page's glyphs into visual lines and measure each one: how much of
// it is formula, how many real words it has, and whether it carries a
// right-hand equation number.
//
// Zotero's own line breaks cannot be taken at face value. It ends a line
// wherever two consecutive glyphs fail an overlap test on their bottom edges,
// and a superscript followed by a glyph sitting on the maths axis — `k` then
// `=` — fails it: the superscript's foot is above the `=`, and the `=`'s foot
// is below the superscript. So `p_k(X)^k = tr(A)` comes back as two lines,
// and because the two pieces sit side by side rather than stacked, Zotero's
// paragraph heuristic marks the cut as a paragraph break as well. Mathematical
// papers are therefore full of lines chopped in half mid-formula. Stitching
// them back together first is what keeps a sentence from stopping at an `=`.
function charsToLines(chars) {
	const frags = [];
	let from = 0;
	for (let i = 0; i < chars.length; i++) {
		if (!chars[i].lineEnd && i !== chars.length - 1) continue;
		frags.push([from, i]);
		from = i + 1;
	}

	const merged = [];
	// The box of what has been merged so far, carried along rather than
	// recomputed: a page cut into tens of thousands of fragments that all
	// stitch into one line would otherwise take time in the square of them.
	let box = null;
	for (const frag of frags.flatMap((f) => unglueFormula(chars, f, frags))) {
		const prev = merged[merged.length - 1];
		if (prev && sameVisualLine(chars, prev, frag, box)) {
			stitch(chars, prev[1], frag[0]);
			prev[1] = frag[1];
			const next = rawBBox(chars, frag[0], frag[1]);
			if (box && next) {
				box = [Math.min(box[0], next[0]), Math.min(box[1], next[1]), Math.max(box[2], next[2]), Math.max(box[3], next[3])];
			}
		} else {
			// Zotero's paragraph analysis saw the raised radical as a line of its
			// own and ended the paragraph before it as well. No paragraph opens
			// with a `√`: "Is it ≍ √V" wrapped at the `≍`, which maps to no
			// character, left the next line looking indented as well.
			if (prev && frag[0] === frag[1] && chars[frag[0]].radical) chars[prev[1]].paraEnd = false;
			merged.push(frag);
			box = rawBBox(chars, frag[0], frag[1]);
		}
	}

	const lines = [];
	for (const [a, b] of merged) {
		const line = makeLine(chars, a, b);
		if (line) lines.push(line);
	}
	return lines;
}

// A display set straight after a short last line can come back glued to it.
// A big operator with its limits is tall enough to overlap the band of the
// words before it, and Zotero, finding them on one line, hands over a single
// fragment — "integral ∫ t" — whose tail belongs to the formula below while
// the rest of that formula arrives as lines of its own. Prose never leaves a
// gulf of several ems inside a line, and what stands beyond this one carries
// no words and reaches above or below the type beside it: that is a formula
// piece, and it is cut free to join the rows it belongs to. The words must
// carry on the paragraph above — starting under its lines and following one
// that runs past the gulf — or they are part of the display itself, as
// "maximize" is before the sum it maximises.
function unglueFormula(chars, frag, frags) {
	const [a, b] = frag;
	for (let k = a; k < b; k++) {
		const left = chars[k];
		if (/\s/.test(left.c)) continue;
		let n = k + 1;
		while (n <= b && /\s/.test(chars[n].c)) n++;
		if (n > b) break;
		const size = left.size || 10;
		if (chars[n].rect[0] - left.rect[2] <= 3 * size) continue;
		if (!hasWord(chars, a, k) || hasWord(chars, n, b)) continue;
		let math = false;
		for (let i = n; i <= b; i++) if (chars[i].math) math = true;
		if (!math) continue;
		const L = rawBBox(chars, a, k), R = rawBBox(chars, n, b);
		const reach = Math.max(L[1] - R[1], R[3] - L[3]);
		if (reach < 0.3 * size) continue;
		const carriesOn = frags.some((f) => {
			const P = rawBBox(chars, f[0], f[1]);
			return P[1] > L[3] - 0.3 * size && P[1] < L[3] + 1.5 * size
				&& Math.abs(P[0] - L[0]) <= 2 * size && P[2] >= R[0];
		});
		if (!carriesOn) continue;
		left.lineEnd = true;
		left.paraEnd = true;
		left.space = false;
		// Zotero gave every glyph the band of the whole fragment; each part
		// gets back its own.
		for (const [from, to, box] of [[a, k, L], [n, b, R]]) {
			for (let i = from; i <= to; i++) {
				chars[i].irect[1] = box[1];
				chars[i].irect[3] = box[3];
			}
		}
		return [[a, k], ...unglueFormula(chars, [n, b], frags)];
	}
	return [frag];
}

// A run of three or more letters at the size of its neighbours, outside any
// formula font: a word of prose, not a variable or an operator name.
function hasWord(chars, from, to) {
	let run = 0;
	for (let i = from; i <= to; i++) {
		const ch = chars[i];
		if (!ch.math && ch.c.length === 1 && /\p{L}/u.test(ch.c)) {
			if (++run >= 3) return true;
		} else if (ch.c.length > 1 && /\p{L}/u.test(ch.c) && !ch.math) {
			return true;
		} else {
			run = 0;
		}
	}
	return false;
}

function rawBBox(chars, from, to) {
	let r = null;
	for (let i = from; i <= to; i++) {
		const q = chars[i].rect;
		if (!r) r = [q[0], q[1], q[2], q[3]];
		else {
			r[0] = Math.min(r[0], q[0]); r[1] = Math.min(r[1], q[1]);
			r[2] = Math.max(r[2], q[2]); r[3] = Math.max(r[3], q[3]);
		}
	}
	return r;
}

// Two consecutive fragments are one visual line when they sit in the same
// horizontal band and the second carries on where the first stopped. The width
// of the gap is what separates a formula cut — a word space at most — from the
// next column, which is a gutter away. The band test alone already rules out
// the common column case, where the foot of one column meets the head of the
// next.
// The baselines of a fragment's ordinary glyphs — scripts and the pieces of a
// fraction sit off the line and are left out of the reckoning.
function bandBaselines(chars, from, to) {
	const sizes = [];
	for (let i = from; i <= to; i++) if (chars[i].c.trim()) sizes.push(chars[i].size || 10);
	const body = percentile(sizes, 0.75) || 10;
	const out = [];
	for (let i = from; i <= to; i++) {
		const ch = chars[i];
		if (!ch.c.trim() || ch.size < 0.85 * body) continue;
		out.push(ch.baseline);
	}
	return out;
}

function sameVisualLine(chars, a, b, boxA) {
	if (chars[a[0]].rot !== chars[b[0]].rot) return false;
	const A = boxA || rawBBox(chars, a[0], a[1]);
	const B = rawBBox(chars, b[0], b[1]);
	if (!A || !B) return false;
	const overlap = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
	const minHeight = Math.min(A[3] - A[1], B[3] - B[1]);
	if (minHeight <= 0 || overlap < 0.4 * minHeight) return false;
	const size = chars[b[0]].size || 10;
	// Two lines of prose have two baselines, however far a tall inline
	// fraction on the upper one reaches down into the lower one's band. (Asked
	// only of lines carrying words: a formula's pieces are set at every height
	// there is, and are one line for all that.)
	if (hasWord(chars, a[0], a[1]) && hasWord(chars, b[0], b[1])) {
		const baseA = median(bandBaselines(chars, a[0], Math.min(a[1], a[0] + 400)));
		const baseB = median(bandBaselines(chars, b[0], b[1]));
		if (baseA !== undefined && baseB !== undefined
			&& Math.abs(baseA - baseB) > 0.5 * Math.max(size, chars[a[0]].size || 10)) return false;
	}
	// A small step back is allowed: TeX sometimes sets a script by moving left
	// again. Anything genuinely on its own line fails the band test above.
	// A glyph that maps to no character at all — the `≍` of "distance ≍ √T"
	// — leaves a hole wider than that; a wordless piece of formula carrying on
	// the band at once is the rest of the line, not the next column.
	const reach = !hasWord(chars, b[0], b[1]) && chars[b[0]].math ? 2.5 * size : size;
	return B[0] >= A[0] - 0.5 * size && B[0] <= A[2] + reach;
}

// Zotero measures word spacing within a fragment, so the gap at a cut it made
// never got a space flag. Put it back, and drop the breaks that only existed
// because of the cut.
function stitch(chars, endOfPrev, startOfNext) {
	const a = chars[endOfPrev], b = chars[startOfNext];
	a.lineEnd = false;
	a.paraEnd = false;
	if (b.rect[0] - a.rect[2] > 0.2 * (a.size || 10)) a.space = true;
}

// A glyph's box is not its ink. Zotero's pdf.js fork gives every glyph the
// box from the font's descent to its ascent — capped at its cap height, and
// with a descent of more than half an em cut to a quarter. The fonts TeX sets
// its big delimiters and operators in hang their glyphs *below* the baseline
// and declare a cap height of next to nothing, so a brace comes back as a
// sliver across the top of its ink: the top is exact and the bottom is short by
// most of the glyph. Such a box is easy to tell from any other — its part above
// the baseline is a fraction of its part below.
//
// Not every such font gives itself away by its box: where it declares an
// ordinary height, the box stands on the baseline like a letter's, its top well
// above the ink. So the extension fonts are also known by name — cmex, txex,
// pxex, NewPXEX — and for any hanging glyph the top of the ink is taken at the
// baseline, not at the top of its box.
const EXTENSION_FONT_RE = /^(?:cm|lm|eu|tx|px|zpl|newtx|newpx|mt|stix)?ex[a-z]*\d*$/i;

function hangsBelowBaseline(ch) {
	if (ch.rot) return false;
	if (ch.extension !== undefined ? ch.extension : EXTENSION_FONT_RE.test(ch.font.replace(/^[A-Z]{6}\+/, ""))) return true;
	const above = ch.rect[3] - ch.baseline, below = ch.baseline - ch.rect[1];
	return below > 0 && above < 0.5 * below;
}

function hangingInkTop(ch) {
	return Math.min(ch.rect[3], ch.baseline + 0.1 * (ch.size || 10));
}

function makeLine(chars, from, to) {
	let text = "";
	let mathCount = 0, glyphs = 0;
	const sizes = [], bases = [];
	let rect = null;
	for (let i = from; i <= to; i++) {
		const ch = chars[i];
		if (!/\s/.test(ch.c)) {
			glyphs++;
			if (ch.math) mathCount++;
			sizes.push(ch.size);
			bases.push(ch.baseline);
		}
		text += ch.c;
		if (ch.space) text += " ";
		const r = ch.irect;
		if (!rect) rect = [r[0], r[1], r[2], r[3]];
		else {
			rect[0] = Math.min(rect[0], r[0]);
			rect[1] = Math.min(rect[1], r[1]);
			rect[2] = Math.max(rect[2], r[2]);
			rect[3] = Math.max(rect[3], r[3]);
		}
	}
	if (!glyphs || !rect) return null;
	// Nothing printable: the pieces an extensible brace or a large parenthesis
	// is built from come in a font of their own and map to no character at
	// all. They are no part of what is read — left among the lines, one
	// landing between the halves of a formula cuts it in two — but they are
	// part of what a formula *occupies*, so the geometry is kept.
	const blank = !/[\p{L}\p{N}\p{S}\p{P}]/u.test(text);
	// The line's body type, not its middle glyph. On `n_min ≤ m ≤ n_max` the
	// indices outnumber the letters they belong to, so the median size is the
	// size of a subscript — and against that ruler nothing on the line looks
	// like a subscript at all, which is how `n` and `min` came to be read as
	// the single four-letter word "nmin".
	const size = percentile(sizes, 0.75) || 10;
	const baseline = median(bases);
	// One pass over the line's letter runs settles two things at once: how many
	// real words it carries, and how much of it is formula material. Both are
	// judged without looking at a single font name, which is what carries
	// formula detection through the many journals that set their maths in a
	// Times or Palatino family — whose font names say nothing about maths, and
	// where `P`, `X` and `q` arrive looking exactly like italic prose.
	const formulaish = new Array(to - from + 1).fill(false);
	let textWords = 0;
	let runStart = -1;
	let runText = "";
	let runIsMath = true;
	const closeRun = (end) => {
		if (runStart < 0) return;
		const length = runText.length;
		const mark = () => { for (let k = runStart; k < end; k++) formulaish[k - from] = true; };
		// An operator's name — Ric, Hess, tr — is set in roman like a word, but
		// takes its argument straight after it, "Ric(Y, X)", "Hess_L(Y, Y)": no
		// word of prose runs into a parenthesis.
		let next = end;
		if (!chars[end - 1].space) {
			while (next <= to && chars[next].size < 0.85 * size && chars[next].baseline < baseline - 0.1 * size && !chars[next].space) next++;
		}
		const operator = !chars[end - 1].space && next <= to && chars[next].c === "("
			&& (next === end || !chars[next - 1].space);
		if (length >= 2 && operator) { mark(); runStart = -1; runText = ""; runIsMath = true; return; }
		// One letter between non-letters is a variable; prose italicises whole
		// words. An operator name — min, max, log, det — is set in roman inside
		// a formula, and counting it as a word makes algebra look like prose.
		if (length === 1 || runIsMath || MATH_WORDS.has(runText.toLowerCase())) mark();
		else if (length >= 3) textWords++;
		runStart = -1;
		runText = "";
		runIsMath = true;
	};
	for (let i = from; i <= to + 1; i++) {
		const ch = i <= to ? chars[i] : null;
		// A glyph set smaller than the line is a script — an index, an exponent
		// — and is formula material in its own right. It also must not glue the
		// letters on either side of it into a word: `E_n` is a variable with an
		// index, not a two-letter run.
		// Small capitals are set smaller too, but on the line's baseline, where
		// no index or exponent sits: "ADAM’S UPDATE RULE" is words.
		const smallCap = !!ch && /\p{Lu}/u.test(ch.c) && Math.abs(ch.baseline - baseline) <= 0.05 * size;
		const script = !!ch && ch.size < 0.85 * size && !smallCap;
		// A ligature carries several characters in one glyph and is a word, so
		// length is what tells a variable from "ffi".
		const isLetter = !!ch && !script && ch.c.length === 1 && /\p{L}/u.test(ch.c);
		// A ligature inside a run of letters — the "fi" of "define" — is part of
		// that word; ending the run there left "de" and "ne", no word at all.
		const ligature = !!ch && !script && runStart >= 0 && ch.c.length > 1 && /^\p{L}+$/u.test(ch.c);
		if (ligature) {
			runText += ch.c;
			runIsMath = runIsMath && ch.math;
			if (ch.space) closeRun(i + 1);
			continue;
		}
		if (isLetter) {
			if (runStart < 0) { runStart = i; runText = ""; runIsMath = true; }
			runText += ch.c;
			runIsMath = runIsMath && ch.math;
			// Zotero hands over no space characters, only a flag on the glyph
			// before one: without closing the run there, "for all" was a single
			// six-letter word and a line of prose held one word per clause.
			if (ch.space) closeRun(i + 1);
			continue;
		}
		closeRun(i);
		if (script && ch && ch.c.trim()) formulaish[i - from] = true;
	}
	for (let i = from; i <= to; i++) {
		const ch = chars[i];
		if (/\s/.test(ch.c)) continue;
		if (ch.math || RELATION_RE.test(ch.c)) formulaish[i - from] = true;
	}
	const variableFrac = formulaish.filter(Boolean).length / glyphs;
	// Per glyph, what it counted as — kept so the fractions can be taken again
	// without an equation number once one is found (see markEquationNumbers).
	const glyphKinds = new Uint8Array(to - from + 1);
	for (let i = from; i <= to; i++) {
		if (/\s/.test(chars[i].c)) continue;
		glyphKinds[i - from] = 1 | (formulaish[i - from] ? 2 : 0) | (chars[i].math ? 4 : 0);
	}
	// Zotero normalises inline rects per fragment, so a line it cut has pieces
	// with mismatched bands. One band for the whole line keeps the highlight
	// from stepping up and down across a formula.
	for (let i = from; i <= to; i++) {
		const ir = chars[i].irect;
		ir[1] = rect[1];
		ir[3] = rect[3];
	}

	// Columns of a table show up as wide gaps inside one line, because where
	// the layout sees one baseline it gives one line, cells and all. Several
	// such gaps is a row; one of them is the run up to an equation number, and
	// justified prose never stretches a word space this far.
	let wideGaps = 0, lastGapAt = -1, firstGapAt = -1;
	// Cells at two scales. A gulf of two and a half ems is a column gap nobody
	// could take for anything else; a table of figures sets its columns much
	// closer — about an em — which is still three word spaces.
	const tightCells = [[chars[from].rect[0], chars[from].rect[2]]];
	for (let i = from + 1; i <= to; i++) {
		const r = chars[i].rect;
		if (/\s/.test(chars[i].c)) continue;
		const cell = tightCells[tightCells.length - 1];
		if (r[0] - cell[1] > 0.8 * size) tightCells.push([r[0], r[2]]);
		else { cell[0] = Math.min(cell[0], r[0]); cell[1] = Math.max(cell[1], r[2]); }
	}
	const cells = [[chars[from].rect[0], chars[from].rect[2]]];
	for (let i = from + 1; i <= to; i++) {
		const r = chars[i].rect;
		if (r[0] - chars[i - 1].rect[2] > 2.5 * size) {
			wideGaps++;
			if (lastGapAt < 0) firstGapAt = i;
			lastGapAt = i;
			cells.push([r[0], r[2]]);
		} else {
			const cell = cells[cells.length - 1];
			cell[0] = Math.min(cell[0], r[0]);
			cell[1] = Math.max(cell[1], r[2]);
		}
	}

	// A contents entry is a row too: a title, then a dot leader or a gap, then
	// a page number. A leader is a run of full stops each followed by a space;
	// a bare number after a wide gap is a page number (an equation number is
	// bracketed, and is dealt with elsewhere).
	const leader = /(?:\.\s*){4,}/.test(text);
	let lastCell = "";
	if (lastGapAt >= 0) for (let i = lastGapAt; i <= to; i++) lastCell += chars[i].c;
	// The number stands alone in its cell: "the number, 16" ends a table row.
	// ...and what comes before it is a title, words rather than figures: "base
	// 6 512 2048 8 … 65" ends a row of a table.
	const title = text.slice(0, Math.max(0, text.length - lastCell.length));
	// A running head carries the page's number at one end, a gulf from its
	// title: "34 Properties of the flow …", "… driftless equation 35".
	let firstCell = "";
	if (firstGapAt >= 0) for (let i = from; i < firstGapAt; i++) firstCell += chars[i].c;
	const folio = wideGaps >= 1 && (/^\s*\d{1,4}\s*$/.test(firstCell) || /^\s*\d{1,4}\s*$/.test(lastCell));
	const pageNumber = wideGaps >= 1 && /^\s*\d{1,4}\s*$/.test(lastCell)
		&& (title.match(/\p{L}/gu) || []).length >= 0.5 * title.replace(/\s/g, "").length;

	// The top of the tallest glyph that hangs from its baseline, and where the
	// rest of the line stands — see displayBand for what they are needed for.
	let hangTop = null;
	const standing = [];
	// Opening delimiters among them, each with where it stands: a brace that
	// opens a cases formula (see absorbBraceRows).
	const hangingOpeners = [];
	for (let i = from; i <= to; i++) {
		const ch = chars[i];
		if (/\s/.test(ch.c)) continue;
		if (hangsBelowBaseline(ch)) {
			const top = hangingInkTop(ch);
			hangTop = hangTop === null ? top : Math.max(hangTop, top);
			if (OPENER_PIECE_RE.test(ch.c)) hangingOpeners.push({ left: ch.rect[0], right: ch.rect[2], top });
		} else {
			standing.push(ch.baseline);
		}
	}

	// Where a list item's text starts, after its label. Labels are set
	// right-aligned — "(i)" narrower than "(iii)" — so sibling items line up
	// there rather than at their left edges.
	let itemStart = null;
	const label = LIST_LABEL_RE.exec(text);
	if (label) {
		const labelGlyphs = label[0].slice(0, -1).replace(/\s/g, "").length;
		let seen = 0;
		for (let i = from; i <= to; i++) {
			if (/\s/.test(chars[i].c)) continue;
			if (seen === labelGlyphs) { itemStart = chars[i].rect[0]; break; }
			seen += chars[i].c.length;
		}
	}

	const line = {
		from, to, text, rect, size, baseline, wideGaps, cells, tightCells, hangTop, hangingOpeners, itemStart,
		standingBaseline: standing.length ? median(standing) : null,
		standingGlyphs: standing.length,
		tabular: wideGaps >= 2 || leader || pageNumber,
		// A contents entry is a title and a page number: two cells, not three.
		contents: leader || (pageNumber && wideGaps === 1),
		folio,
		glyphKinds,
		mathFrac: mathCount / glyphs,
		variableFrac,
		formulaFrac: Math.max(mathCount / glyphs, variableFrac),
		textWords,
		hasRelation: RELATION_RE.test(text),
		paraEnd: chars[to].paraEnd,
		rot: chars[from].rot,
		bold: chars[from].bold,
		font: chars[from].font,
		kind: "text",
		blank,
		furniture: blank,
		eqNumFrom: -1,
		eqNumTo: -1,
		leftLabelTo: -1,
		leftLabelGap: 0,
		leftLabelRaised: false,
		labelFrom: -1,
		labelGap: 0,
		crowdedLabelFrom: -1,
	};
	markEquationNumber(chars, line);
	markSuperscripts(chars, line);
	return line;
}

// "(2.1)" pushed out to the margin is a label, not part of the sentence. Find
// the last gap on the line and note what sits after it; whether that really is
// a label depends on where the column's right margin is, which is not known
// until the columns are, so the decision waits for markEquationNumbers.
function markEquationNumber(chars, line) {
	const { from, to } = line;
	for (let i = to; i > from; i--) {
		const gap = chars[i].rect[0] - chars[i - 1].rect[2];
		if (gap < 1.2 * line.size) continue;
		let tail = "";
		for (let j = i; j <= to; j++) tail += chars[j].c;
		if (EQ_LABEL_RE.test(tail.trim())) {
			line.labelFrom = i;
			line.labelGap = gap;
		}
		break; // only the last gap can hold a right-margin label
	}
	// A display as wide as its column crowds its number against it — two
	// columns leave little room — and the gap shrinks to a space: "…)). (24)".
	if (line.labelFrom < 0) {
		let tail = "", i = to;
		while (i > from && !/\s/.test(chars[i].c) && !(chars[i].rect[0] - chars[i - 1].rect[2] >= 0.3 * line.size)) i--;
		for (let j = i; j <= to; j++) tail += chars[j].c;
		// A cross-reference follows a word — "if ω(…) in (5.1)" — and a number
		// the formula, or the punctuation closing it.
		let k = Math.max(from, i - 1);
		while (k > from && /\s/.test(chars[k].c)) k--;
		const word = /\p{L}/u.test(chars[k].c) && !chars[k].mathFont && k > from && /\p{L}/u.test(chars[k - 1].c);
		if (i > from && !word && chars[i].rect[0] - chars[i - 1].rect[2] >= 0.3 * line.size
			&& /^\s*\(\d{1,3}(?:\.\d{1,3}){0,2}[a-z]?\)\s*$/.test(tail)) line.crowdedLabelFrom = i;
	}
	// Some styles set the number at the left margin instead, and there the
	// first gap is the one that matters. Where the formula is too wide for it,
	// the number is raised onto a line of its own above the formula — which
	// the layout still hands over as one line, sometimes with a brace from the
	// formula below landing in the middle of it: "(2.1{5)". So the pieces of a
	// big delimiter are passed over in reading the number, and a number raised
	// clear of what follows it needs no gap to be one.
	let head = "";
	const labelBases = [];
	for (let i = from; i < to; i++) {
		const ch = chars[i];
		if (!hangsBelowBaseline(ch)) {
			head += ch.c;
			if (ch.c.trim()) labelBases.push(ch.baseline);
		}
		if (head.trim().length > 16) break;
		const next = chars[i + 1];
		if (hangsBelowBaseline(next)) continue;
		const gap = next.rect[0] - ch.rect[2];
		// A raised number ends where the formula below it begins, with no space
		// between them; the step down in baseline is the break instead.
		const stepsDown = labelBases.length > 0 && median(labelBases) - next.baseline >= 0.5 * line.size;
		// On the left, an equation's number is bracketed in parentheses and has
		// a digit in it; "[IS01]" opening a bibliography entry is a key.
		if (EQ_LABEL_RE.test(head.trim()) && /^\s*\((?:.*\d.*|[A-Z][A-Za-z′']{0,4})\)\s*$/.test(head) && (gap >= 0.3 * line.size || stepsDown)) {
			const rest = [];
			for (let j = i + 1; j <= to; j++) {
				if (chars[j].c.trim() && !hangsBelowBaseline(chars[j]) && chars[j].size >= 0.85 * line.size) rest.push(chars[j].baseline);
			}
			line.leftLabelTo = i;
			line.leftLabelGap = gap;
			line.leftLabelRaised = rest.length > 0 && median(labelBases) - median(rest) >= 0.5 * line.size;
			break;
		}
		if (gap >= 1.2 * line.size) break;
	}
}

// Footnote and citation markers ("...holds.12 The next") read to a splitter as
// a decimal point. They are small, raised, and not part of a formula. Masking
// them out of the text is Zotero's own trick for its read-aloud segmentation.
//
// An exponent is small and raised too, and its digits are set in the roman
// text font — `h²`, `U^{k+1}` — so the font does not tell it from a marker.
// What does is what it is attached to: a marker follows a word or a stop, an
// exponent follows a variable or sits in a script with a variable or an
// operator in it.
function markSuperscripts(chars, line) {
	const raised = (ch) => ch.size <= 0.85 * line.size && ch.baseline >= line.baseline + 0.15 * line.size;
	for (let i = line.from; i <= line.to; i++) {
		const ch = chars[i];
		if (ch.math) continue;
		if (!/[\d*†‡§¶]/.test(ch.c)) continue;
		if (!raised(ch)) continue;
		if (isExponent(chars, line, i, raised)) continue;
		ch.marker = true;
	}
}

function isExponent(chars, line, i, raised) {
	let a = i, b = i;
	while (a > line.from && raised(chars[a - 1]) && !chars[a - 1].space) a--;
	while (b < line.to && !chars[b].space && raised(chars[b + 1])) b++;
	for (let k = a; k <= b; k++) {
		const c = chars[k];
		if (c.math || /[\p{L}+−=<>()]/u.test(c.c)) return true;
	}
	if (a === line.from || chars[a - 1].space) return false;
	const base = chars[a - 1];
	if (base.math) return true;
	// A variable set in the text font: one letter standing on its own.
	if (!/\p{L}/u.test(base.c) || base.c.length > 1) return /[)\]|]/.test(base.c) && hasMathBefore(chars, line, a - 1);
	const before = a - 2 >= line.from ? chars[a - 2] : null;
	return !before || before.space || !/\p{L}/u.test(before.c);
}

// A closing bracket that closes a formula — `(a+b)²` — rather than a remark.
function hasMathBefore(chars, line, close) {
	for (let k = close - 1; k >= line.from && k >= close - 40; k--) {
		const c = chars[k];
		if (/[(\[|]/.test(c.c)) return false;
		if (c.math || RELATION_RE.test(c.c) || /[+−]/.test(c.c)) return true;
	}
	return false;
}

// --- page geometry ---------------------------------------------------------

// Columns are found from vertical whitespace: bin the x axis, look for a run of
// empty bins away from the margins, and cut there. Two-column papers need this
// because "is this line indented?" only means anything within its own column.
function detectColumns(lines, viewBox) {
	const x0 = viewBox[0], x1 = viewBox[2];
	const whole = (ls) => ({ left: x0, right: x1, top: Infinity, bottom: -Infinity, lines: ls });
	// Text set at another angle keeps its own company: a stamp printed down the
	// margin is eighteen points wide and most of the page tall, and reading it
	// as part of the text would drag the measure out to the paper's edge.
	const text = lines.filter((ln) => !ln.rot);
	if (x1 - x0 <= 0 || text.length < 6) return finishRegions([whole(text.length ? text : lines)]);
	return finishRegions(cutRegions(text, x1 - x0, 0));
}

// Columns come in regions. A two-column paper sets a table or a figure across
// both columns, a title and an abstract above them — and a gutter that must run
// the height of the page is broken by every one of those. So the page is cut
// as a layout is built: down a gutter where there is one, and otherwise across
// a band of white space, but only where cutting across lets a gutter be found
// on one side of it. A page in one column is never cut at all, and comes back
// as the one region it always was.
//
// A gutter separates two bodies of text. The channel between a table's columns
// is white too, but what stands either side of it is not text: short pieces,
// not lines running most of their side's width.
const minBy = (list, pick) => {
	let best = Infinity;
	for (let i = 0; i < list.length; i++) {
		const v = pick(list[i]);
		if (v < best) best = v;
	}
	return best;
};

const maxBy = (list, pick) => {
	let best = -Infinity;
	for (let i = 0; i < list.length; i++) {
		const v = pick(list[i]);
		if (v > best) best = v;
	}
	return best;
};

function cutRegions(ls, pageWidth, depth, state = null, vPath = "0") {
	const region = () => [{ left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity, lines: ls }];
	if (depth > 5 || ls.length < 6) return region();
	if (!state) {
		const sorted = [...ls].sort((a, b) => ((b.rect[1] + b.rect[3]) - (a.rect[1] + a.rect[3])));
		const idOf = new Map();
		for (let i = 0; i < sorted.length; i++) idOf.set(sorted[i], i);
		return cutRegions(sorted, pageWidth, depth, { budget: 96, failed: new Map(), idOf, vSeq: 0 }, "0");
	}
	// A subset narrower than 0.4 * pageWidth can never host a vertical gutter at
	// this depth or any deeper cut, so it always collapses back to one region.
	const spanWidth = maxBy(ls, (l) => l.rect[2]) - minBy(ls, (l) => l.rect[0]);
	if (spanWidth < 0.4 * pageWidth) return region();
	const key = `${vPath}|${state.idOf.get(ls[0])}|${state.idOf.get(ls[ls.length - 1])}|${ls.length}`;
	const prevFail = state.failed.get(key);
	if (prevFail !== undefined && prevFail <= depth) return region();
	if (state.budget <= 0) return region();
	state.budget--;
	const v = verticalGutter(ls, pageWidth, depth, state);
	if (v !== null) {
		const left = ls.filter((l) => centerX(l) < v), right = ls.filter((l) => centerX(l) >= v);
		const lp = String(++state.vSeq), rp = String(++state.vSeq);
		return [...cutRegions(left, pageWidth, depth + 1, state, lp), ...cutRegions(right, pageWidth, depth + 1, state, rp)];
	}
	for (const y of horizontalGaps(ls).slice(0, 3)) {
		if (state.budget <= 0) break;
		const top = ls.filter((l) => (l.rect[1] + l.rect[3]) / 2 > y), bottom = ls.filter((l) => (l.rect[1] + l.rect[3]) / 2 <= y);
		if (!top.length || !bottom.length) continue;
		const upper = cutRegions(top, pageWidth, depth + 1, state, vPath), lower = cutRegions(bottom, pageWidth, depth + 1, state, vPath);
		if (upper.length > 1 || lower.length > 1) return [...upper, ...lower];
	}
	if (state.budget > 0) state.failed.set(key, depth);
	return region();
}

function verticalGutter(ls, pageWidth, depth = 0, state = null) {
	const left = minBy(ls, (l) => l.rect[0]), right = maxBy(ls, (l) => l.rect[2]);
	const width = right - left;
	if (width < 0.4 * pageWidth) return null;
	// One bin a point: a gutter between two columns can be as narrow as
	// seventeen points, and coarser bins lose it to rounding at both edges.
	// One bin a point, and no more bins than a sheet of paper has: a stray
	// glyph far off the page would otherwise size the histogram, and a page is
	// scanned for gutters, not the plane it was placed on.
	const BINS = Math.max(1, Math.min(Math.ceil(width), 5000));
	const perPoint = BINS / width;
	const cov = new Uint8Array(BINS);
	for (const ln of ls) {
		const a = Math.max(0, Math.floor((ln.rect[0] - left) * perPoint));
		const b = Math.min(BINS - 1, Math.ceil((ln.rect[2] - left) * perPoint));
		for (let i = a; i <= b; i++) cov[i] = 1;
	}
	// Only gaps in the middle are gutters; the rest are margins.
	let best = null, runStart = -1;
	const from = Math.floor(0.15 * BINS), to = Math.ceil(0.85 * BINS);
	for (let i = from; i <= to; i++) {
		if (!cov[i] && runStart < 0) runStart = i;
		if (cov[i] || i === to) {
			if (runStart >= 0 && (!best || i - runStart > best.w)) best = { at: (runStart + i) / 2, w: i - runStart };
			runStart = -1;
		}
	}
	if (!best || best.w / perPoint < 2) return null;
	const x = left + best.at / perPoint;
	const sides = [ls.filter((l) => centerX(l) < x), ls.filter((l) => centerX(l) >= x)];
	// Two floats side by side — a table and its caption beside another — are
	// two columns however narrow the white between them.
	const captioned = sides.every((side) => side.some((l) => CAPTION_RE.test(l.text)));
	if (best.w / perPoint < 5 && !captioned) return null;
	const top = maxBy(ls, (l) => l.rect[3]), bottom = minBy(ls, (l) => l.rect[1]);
	const minLines = Math.max(3, Math.ceil(ls.length * 0.15));
	for (const side of sides) {
		if (side.length < minLines) return null;
		const span = maxBy(side, (l) => l.rect[3]) - minBy(side, (l) => l.rect[1]);
		if (span < 0.5 * (top - bottom)) return null;
		const sideWidth = maxBy(side, (l) => l.rect[2]) - minBy(side, (l) => l.rect[0]) || 1;
		// Enough of it runs its width: a column can hold a table of its own,
		// but half of a table split down its middle holds almost no long line.
		const long = side.filter((l) => l.rect[2] - l.rect[0] >= 0.6 * sideWidth).length;
		if (long >= Math.max(3, 0.25 * side.length)) continue;
		// ...unless the side is columns of its own: three columns with a figure
		// across the first two leave no line on the left running its width but
		// the caption's, and those columns are found by cutting that side again.
		const sp = state ? String(++state.vSeq) : "0";
		if (cutRegions(side, pageWidth, depth + 1, state, sp).length > 1) continue;
		return null;
	}
	return x;
}

// Bands of white space running the full width, widest first.
function horizontalGaps(ls) {
	const sorted = [...ls].sort((a, b) => b.rect[3] - a.rect[3]);
	const heights = median(ls.map((l) => l.rect[3] - l.rect[1])) || 10;
	const gaps = [];
	let floor = sorted[0].rect[1];
	for (let i = 1; i < sorted.length; i++) {
		const l = sorted[i];
		if (l.rect[3] < floor - 0.8 * heights) gaps.push({ y: (floor + l.rect[3]) / 2, size: floor - l.rect[3] });
		floor = Math.min(floor, l.rect[1]);
	}
	return gaps.sort((a, b) => b.size - a.size).map((g) => g.y);
}

// Each region measured to the text it holds: its box, and nothing it does not.
function finishRegions(regions) {
	const cols = [];
	for (const r of regions) {
		if (!r.lines.length) continue;
		cols.push({
			left: minBy(r.lines, (l) => l.rect[0]),
			right: maxBy(r.lines, (l) => l.rect[2]),
			bottom: minBy(r.lines, (l) => l.rect[1]),
			top: maxBy(r.lines, (l) => l.rect[3]),
			members: new Set(r.lines),
		});
	}
	return cols;
}

const centerX = (ln) => (ln.rect[0] + ln.rect[2]) / 2;

// Set about the middle of its column. Displayed maths is; a line of prose that
// happens to start further in — a hanging indent — is not.
function isCentred(line) {
	const col = line.col;
	if (!col) return false;
	const width = (col.right - col.left) || 1;
	return Math.abs(centerX(line) - (col.left + col.right) / 2) < 0.06 * width;
}

function assignColumns(lines, cols) {
	for (const ln of lines) {
		// A line the cutting placed; otherwise — text at another angle, or a
		// page too short to cut — the region that holds its middle, or the first.
		ln.col = cols.find((c) => c.members.has(ln))
			|| cols.find((c) => centerX(ln) >= c.left && centerX(ln) <= c.right
				&& (ln.rect[1] + ln.rect[3]) / 2 >= c.bottom && (ln.rect[1] + ln.rect[3]) / 2 <= c.top)
			|| cols[0];
	}
	// The line sets are only needed to place lines; keeping them would hold every
	// line of the page for as long as its columns are referenced.
	for (const c of cols) delete c.members;
}

// Running heads, page numbers and footers: near a margin, short, no bigger
// than the body text, and standing apart from the block they border. All four
// conditions together, because dropping a real first line of prose — or the
// title of a paper, which is also short and near the top — is much worse than
// keeping a page number.
function markFurniture(lines, viewBox) {
	if (lines.length < 4) return;
	const height = viewBox[3] - viewBox[1];
	const bodySize = median(lines.map((l) => l.size));
	const topBand = viewBox[3] - 0.1 * height;
	const bottomBand = viewBox[1] + 0.1 * height;

	for (const line of lines) {
		const inTop = line.rect[1] >= topBand;
		const inBottom = line.rect[3] <= bottomBand;
		if (!inTop && !inBottom) continue;
		if (line.size > 1.15 * bodySize) continue;          // a title, not a header
		// A formula set low on the page has every mark of a running head — it
		// is short, it sits in the margin band, and once its limits are read
		// as part of its own row it stands clear of the text above it. What it
		// is not is prose.
		if (line.formulaFrac >= 0.25) continue;
		const width = line.rect[2] - line.rect[0];
		const colWidth = (line.col ? line.col.right - line.col.left : viewBox[2] - viewBox[0]) || 1;
		// Short, or a bare number, or set without a single lower-case letter —
		// a running head is usually capitals or small capitals and can run most
		// of the measure, so width alone would miss it.
		const looksLikeFurniture = width < 0.6 * colWidth || line.folio
			|| /^[\s\d.,|\u2013\u2014-]+$/.test(line.text)
			|| /^[^\p{Ll}]+$/u.test(line.text.trim());
		if (!looksLikeFurniture) continue;

		// Isolation, measured against the nearest line that is *not* on this
		// same row. A page number and the running head across from it are one
		// row, and each would otherwise vouch for the other being body text.
		let nearest = Infinity;
		for (const other of lines) {
			if (other === line) continue;
			const overlap = Math.min(other.rect[3], line.rect[3]) - Math.max(other.rect[1], line.rect[1]);
			if (overlap > 0) continue;
			const gap = other.rect[1] > line.rect[3]
				? other.rect[1] - line.rect[3]
				: line.rect[1] - other.rect[3];
			nearest = Math.min(nearest, gap);
		}
		if (nearest < 1.6 * line.size) continue;
		line.furniture = true;
	}
}


// A display equation is set apart from the prose around it: mostly formula
// glyphs, few real words, and either centred in its column or indented from
// it. Scored rather than hard-gated, so a centred one-line formula with no
// equation number and an indented multi-line one both land in the same place.
// A display too wide for its margin crowds its number: "(1.9) L_{α,β}u = −"
// leaves a space, not a gulf. A list item's label is followed by words; a
// number followed by nothing but formula numbers that formula.
function numbersFormula(line) {
	if (!/^\s*\([A-Z]?\.?\d{1,3}(?:\.\d{1,3}){0,2}[a-z]?\)/.test(line.text)) return false;
	let glyphs = 0, formula = 0;
	for (let i = line.leftLabelTo + 1; i <= line.to; i++) {
		const kind = line.glyphKinds[i - line.from];
		if (!kind) continue;
		glyphs++;
		if (kind & 2) formula++;
	}
	// A condition can follow — "for r ≥ s" — but the line is mostly formula.
	return glyphs >= 2 && formula / glyphs >= 0.5 && line.textWords <= 3;
}

// ...and what stands before a crowded number is formula, not a sentence
// ending on a cross-reference to one.
function crowdedFormula(line, at) {
	let glyphs = 0, formula = 0;
	for (let i = line.from; i < at; i++) {
		const kind = line.glyphKinds[i - line.from];
		if (!kind) continue;
		glyphs++;
		if (kind & 2) formula++;
	}
	return glyphs >= 4 && formula / glyphs >= 0.5 && line.textWords <= 2;
}


function remeasureWithoutNumber(line) {
	const start = line.eqNumTo >= 0 ? line.eqNumTo + 1 : line.from;
	const end = line.eqNumFrom >= 0 ? line.eqNumFrom - 1 : line.to;
	let glyphs = 0, formula = 0, math = 0;
	for (let i = start; i <= end; i++) {
		const kind = line.glyphKinds[i - line.from];
		if (!kind) continue;
		glyphs++;
		if (kind & 2) formula++;
		if (kind & 4) math++;
	}
	if (!glyphs) return;
	line.mathFrac = math / glyphs;
	line.variableFrac = formula / glyphs;
	line.formulaFrac = Math.max(line.mathFrac, line.variableFrac);
}

function classifyLine(line) {
	// Words once meant prose here when they were undercounted three to one;
	// counted properly, a formula's condition — "if and only if either" —
	// carries several, and a numbered line is a formula whatever it says.
	const numbered = line.eqNumFrom >= 0 || line.eqNumTo >= 0;
	if (line.formulaFrac < 0.25 || (line.textWords >= (numbered ? 8 : 6))) return "text";
	const col = line.col || { left: line.rect[0], right: line.rect[2] };
	const colWidth = (col.right - col.left) || 1;
	let score = 1;
	if (line.formulaFrac >= 0.5) score++;
	if (line.hasRelation) score++;
	if (line.rect[0] - col.left > 1.5 * line.size) score++;
	if (isCentred(line)) score++;
	if (line.textWords <= 2) score++;
	// Nothing on the line is a word. A row of maths often reaches the reader in
	// pieces — "P(X,Z)," on its own, once the layout has cut the line at a
	// summation sign — and each piece has to stand on its own feet here, or it
	// falls through to prose and takes the paragraph below it with it.
	if (line.textWords === 0 && line.formulaFrac >= 0.4) score++;
	if (line.eqNumFrom >= 0 || line.eqNumTo >= 0) score += 2;
	return score >= 4 ? "display" : "text";
}

// "(3)" alone out at the right margin, level with a formula, is a label for it:
// not part of the formula and certainly not part of the paragraph underneath.
// `markEquationNumber` catches the ones that arrive inside the formula's own
// line; this catches the ones that arrive as a line of their own.
const EQ_LABEL_RE = /^[([]\s*[^()[\]\s]{1,14}\s*[)\]]$/;

// An equation number arrives in one of two shapes: at the end of the formula's
// own line, or as a line of its own. Both are settled here, where the columns
// are known — the right-hand margin is the thing that tells a label from a
// parenthesis, and a gap alone is not enough. Set tightly ("(3)" can sit only
// a few points clear of the formula), the gap test would strip ordinary
// parentheses; the margin is what makes the looser test safe.
function markEquationNumbers(lines) {
	let previous = null;
	for (const line of lines) {
		if (line.furniture) continue;
		const before = previous;
		previous = line;
		const col = line.col;
		const atRightMargin = !!col && line.rect[2] >= col.right - 0.06 * (col.right - col.left);
		const atLeftMargin = !!col && line.rect[0] <= col.left + 0.06 * (col.right - col.left);

		if (EQ_LABEL_RE.test(line.text.trim())) {
			const height = line.rect[3] - line.rect[1];
			const level = (other) => other !== line && !other.furniture && other.col === col
				&& Math.min(other.rect[3], line.rect[3]) - Math.max(other.rect[1], line.rect[1]) > 0.3 * height;
			// At the right margin, with the formula to its left; or at the left
			// margin with the formula a gulf to its right — a list label sits a
			// word space from its item.
			const hasRowMate = atRightMargin
				? lines.some((other) => level(other) && other.rect[2] <= line.rect[0])
				: atLeftMargin && lines.some((other) => level(other) && other.rect[0] >= line.rect[2] + 2.5 * line.size);
			if (hasRowMate) line.furniture = true;
			continue;
		}
		if (line.labelFrom >= 0 && (line.labelGap >= 2.5 * line.size || atRightMargin)) {
			line.eqNumFrom = line.labelFrom;
		} else if (line.crowdedLabelFrom >= 0 && col && line.rect[2] >= col.right - 0.5 * line.size
			&& crowdedFormula(line, line.crowdedLabelFrom)) {
			line.eqNumFrom = line.crowdedLabelFrom;
		}
		// A list label sits half an em from its item; an equation's number is
		// set well clear of its formula. A number, as opposed to "(a)" or "(iii)",
		// needs only a little more than an em to be taken for one.
		const numeric = /^\s*\([A-Z]?\.?\d{1,3}(?:\.\d{1,3}){0,2}[a-z]?\)/.test(line.text);
		const clear = line.leftLabelGap >= (numeric ? 1.2 : 2.5) * line.size;
		// A cross-reference opening a line of prose — "…we put (x̃, g(x̃)) into" /
		// "(2.13) to find λ⟨Zx̃, x̃⟩ ≤ …" — is followed by formula too, but the line
		// before it runs the measure and does not end there.
		const carriedOn = !!before && before.col === col && !before.paraEnd
			&& before.rect[2] >= col.right - 0.06 * (col.right - col.left);
		if (line.leftLabelTo >= 0 && atLeftMargin && (clear || line.leftLabelRaised || (numbersFormula(line) && !carriedOn))) {
			line.eqNumTo = line.leftLabelTo;
		}
		// The number's digits are no part of the formula, and on a short piece
		// — "(1.2) −", the rest of the row cut away at a summation sign — they
		// outnumber it enough to make it read as prose.
		if (line.eqNumFrom >= 0 || line.eqNumTo >= 0) remeasureWithoutNumber(line);
	}
}

// The band a row of displayed maths occupies. Pieces of one formula overlap
// each other or sit a hair apart — a summation's limits, a fraction's numerator
// and denominator — so they gather into one region; two rows of an align
// environment gather into one as well, which is what they are.
function displayRows(lines) {
	const groups = new Map();
	for (const line of lines) {
		if (line.furniture || line.kind !== "display") continue;
		let byRot = groups.get(line.col);
		if (!byRot) {
			byRot = new Map();
			groups.set(line.col, byRot);
		}
		let list = byRot.get(line.rot);
		if (!list) {
			list = [];
			byRot.set(line.rot, list);
		}
		list.push({ col: line.col, rot: line.rot, rect: line.rect.slice(), size: line.size });
	}
	const rows = [];
	for (const byRot of groups.values()) {
		for (const list of byRot.values()) {
			list.sort((a, b) => (a.rect[1] - b.rect[1]) || (a.rect[3] - b.rect[3]));
			const stack = [];
			for (let i = 0; i < list.length; i++) {
				const cur = list[i];
				if (!stack.length) {
					stack.push(cur);
					continue;
				}
				const top = stack[stack.length - 1];
				const gap = Math.max(top.rect[1], cur.rect[1]) - Math.min(top.rect[3], cur.rect[3]);
				if (gap <= 1.6 * Math.max(top.size, cur.size)) {
					top.rect[0] = Math.min(top.rect[0], cur.rect[0]);
					top.rect[1] = Math.min(top.rect[1], cur.rect[1]);
					top.rect[2] = Math.max(top.rect[2], cur.rect[2]);
					top.rect[3] = Math.max(top.rect[3], cur.rect[3]);
					top.size = Math.max(top.size, cur.size);
					while (stack.length >= 2) {
						const prev = stack[stack.length - 2];
						const last = stack[stack.length - 1];
						const backGap = Math.max(prev.rect[1], last.rect[1]) - Math.min(prev.rect[3], last.rect[3]);
						if (backGap > 1.6 * Math.max(prev.size, last.size)) break;
						prev.rect[0] = Math.min(prev.rect[0], last.rect[0]);
						prev.rect[1] = Math.min(prev.rect[1], last.rect[1]);
						prev.rect[2] = Math.max(prev.rect[2], last.rect[2]);
						prev.rect[3] = Math.max(prev.rect[3], last.rect[3]);
						prev.size = Math.max(prev.size, last.size);
						stack.pop();
					}
				} else {
					stack.push(cur);
				}
			}
			for (let i = 0; i < stack.length; i++) rows.push(stack[i]);
		}
	}
	return rows;
}

// --- the flow of the text ---------------------------------------------------
//
// What a displayed formula is, is decided by how the page is set rather than
// by what the line looks like. Prose is set in a flow: a column of lines on
// the paragraph's own margins, one baseline-skip apart, each full line running
// the measure. A line on that flow carrying words is prose, however much of it
// is formula — "corresponds to max{F(x, u, Du, D²u), |Du| − g(x)} = 0.", "where
// A = D²φ(x̂) ∈ S(N)". Everything set off the flow — indented, centred, beside
// a brace, on a formula's baseline — that has any formula in it is a displayed
// formula, whatever words it carries: "otherwise", "trace", "closed k-walks".
// Numbered lines are always formulas, and so is a full line with no words in
// it at all.
//
// A margin is the flow's when the paragraph uses it: the column's own left
// edge; or a left edge shared, at the baseline skip, by lines one of which
// runs the measure — a list item's continuation, a first line's indent, a
// caption or quotation set narrower than the column, whose lines run to its
// own right edge.
//
// Where a column has too little prose to find its margins, the older rules
// that judge each line on its own are used instead.
function classifyByFlow(lines, cols) {
	const unmeasured = [];
	for (const col of cols) {
		const all = lines.filter((line) => line.col === col && !line.rot);
		const own = all.filter((line) => !line.furniture);
		if (!flowColumn(own, col, all)) unmeasured.push(...own);
	}
	const orphans = lines.filter((line) => !line.furniture && (line.rot || !cols.includes(line.col)));
	return unmeasured.concat(orphans);
}

function flowColumn(own, col, all = own) {
	const width = (col.right - col.left) || 1;
	// A row that carries an equation's number is a display, every piece of
	// it: "min max_{D₁,D₂,D₃}" standing at the margin before "∑ (…). (24)".
	const numbered = own.filter((l) => l.eqNumFrom >= 0 || l.eqNumTo >= 0);
	const onNumberedRow = (line) => numbered.some((n) => n !== line
		&& Math.min(n.rect[3], line.rect[3]) - Math.max(n.rect[1], line.rect[1]) > 0.5 * Math.min(n.rect[3] - n.rect[1], line.rect[3] - line.rect[1]));
	const worded = (line) => line.textWords >= 1 && !line.tabular && line.eqNumFrom < 0 && line.eqNumTo < 0 && !onNumberedRow(line);
	const wide = own.filter((line) => worded(line) && line.rect[2] - line.rect[0] > 0.6 * width);
	if (wide.length < 3) return false;
	const left = median(wide.map((line) => line.rect[0]));
	const right = median(wide.map((line) => line.rect[2]));
	const size = median(wide.map((line) => line.size)) || 10;
	const pitches = [];
	for (let i = 1; i < own.length; i++) {
		const d = own[i - 1].baseline - own[i].baseline;
		if (wide.includes(own[i - 1]) && wide.includes(own[i]) && d > 0.9 * size && d < 1.8 * size) pitches.push(d);
	}
	const pitch = median(pitches) || 1.2 * size;

	const full = (line) => line.rect[2] >= right - size;
	// TeX sets its margins exactly; a formula that merely starts near one is
	// off by more than a point or two.
	// (A quarter of an em: an italic capital or an f overhangs its origin.)
	const onMargin = (x, m) => Math.abs(x - m) <= 0.25 * size;
	const sameLeft = (a, b) => onMargin(a.rect[0], b.rect[0]);
	const skip = (a, b) => {
		const d = a.baseline - b.baseline;
		return d > 0.75 * pitch && d < 1.35 * pitch;
	};
	for (const line of own) line.flow = false;
	// A formula too long to centre is set flush left and runs past the right
	// margin — "d/dτ ⟨∇_Y Y, X⟩ = … + 2Y·Ric(Y, X) − X·Ric(Y, Y)". Prose never
	// overruns the measure by an em, and an operator's name or two in it make
	// it no line of words.
	const overfull = (line) => line.rect[2] > right + size && line.textWords <= 2 && line.formulaFrac >= 0.5 && line.hasRelation;
	// On the column's margin, or on an indent some full line of prose starts
	// at: a paragraph's first line, a list item's continuation.
	// Only lines that are unmistakably prose establish a margin: a displayed
	// formula wide enough to run the measure would otherwise vouch for itself.
	const margins = [left];
	const prose = (line) => line.textWords >= 3 && line.formulaFrac < 0.35;
	for (const line of wide) {
		if (full(line) && prose(line) && line.rect[0] - left <= 4 * size && !margins.some((m) => onMargin(line.rect[0], m))) {
			margins.push(line.rect[0]);
		}
	}
	// A list item is prose however much formula it holds, and it is known by
	// its label: a label opening a full line, or opening a line at the same
	// place as another item's.
	// Items made of nothing but formula — "(I) ‖A_t − A_s‖ ≤ K₁|t − s|^β₁," — are
	// items too, when a sibling's text starts where theirs does.
	// Unless the list is itself a formula: items standing behind a brace, with
	// the equation's number to the left of them all — "(3.4) { (i) … (ii) …".
	// Nothing stands to the left of an item in a list of prose.
	const behindSomething = (line) => all.some((other) => other !== line && !other.flow
		&& other.rect[2] <= line.rect[0] + 0.25 * size && other.rect[2] > left + 0.5 * size
		&& other.rect[1] < line.rect[3] && other.rect[3] > line.rect[1] - 2 * size
		&& (other.blank || other.eqNumTo >= 0 || EQ_LABEL_RE.test(other.text.trim()) || DELIMITER_PIECE_RE.test(other.text)
			|| (other.hangingOpeners && other.hangingOpeners.length)));
	const listItem = (line) => line.itemStart !== null && !line.tabular && line.eqNumFrom < 0 && line.eqNumTo < 0
		&& !behindSomething(line);
	for (const line of own) {
		if (line.flow || !listItem(line)) continue;
		const siblings = own.some((other) => other !== line && listItem(other)
			&& (sameLeft(line, other) || onMargin(line.itemStart, other.itemStart)));
		if ((worded(line) && full(line)) || siblings) line.flow = true;
	}
	// An item's text, carried past a formula displayed inside the item, comes
	// back to where the item's text started — "In particular, t ↦ K(t, s) is
	// decreasing." under "(ii) For s ∈ [0, 1), the map …".
	const itemMargins = own.filter((line) => line.flow && listItem(line)).map((line) => line.itemStart);
	const onItemText = (line) => itemMargins.some((m) => onMargin(line.rect[0], m));
	for (let i = 0; i < own.length; i++) {
		const line = own[i], above = own[i - 1];
		// The column's own edge is enough; an indent is only prose's when the
		// line runs the measure or reads as prose — a formula can start a point
		// or two from a paragraph's indent.
		if (line.flow || overfull(line)) continue;
		if (worded(line) && (onMargin(line.rect[0], left) || onItemText(line)
			|| (margins.some((m) => onMargin(line.rect[0], m)) && (full(line) || prose(line))))) line.flow = true;
		// A paragraph's first line at its indent, before any line on the page
		// has shown that indent to be one: a few ems in, and reading as prose —
		// "For s ∈ [0, 1], we define the subspace H_s of H by".
		// Formula-heavy as it may be, a line of words justified out to the
		// right margin is prose too: "From now on we will assume that ‖f₁‖ ≤ 1
		// and ‖f₂‖ ≤ 1, which is not a".
		else if ((prose(line) || (full(line) && line.textWords >= 6)) && line.textWords >= 4
			&& line.rect[0] > left && line.rect[0] - left <= 2.5 * size
			&& (!above || !above.flow || above.paraEnd || !full(above))) line.flow = true;
		// A short last line at the margin carrying on a full line of prose —
		// "Then" / "u ≤ v in Ω." — needs no words to be the sentence's end.
		// (Zotero's paragraph break is no evidence against it: a tall exponent on
		// the short line is enough to make it guess one. A colon is — that is
		// how a display is introduced.)
		// It may also start a little in, where a limit hangs left of its sum —
		// "∑_{i=0} Ψ_i finishes the proof." — when it carries words.
		else if (above && above.flow && !/:\s*$/.test(above.text) && full(above)
			&& (onMargin(line.rect[0], left) || onItemText(line)
				|| (line.textWords >= 2 && line.rect[0] > left && line.rect[0] - left <= 1.5 * size))
			&& line.eqNumFrom < 0 && line.eqNumTo < 0 && !line.tabular && skip(above, line)) line.flow = true;
	}
	// On a margin the paragraph establishes, which can be passed down a list
	// item or a caption line by line.
	for (let pass = 0; pass < 4; pass++) {
		let changed = false;
		for (let i = 0; i < own.length; i++) {
			const line = own[i];
			if (line.flow || !worded(line)) continue;
			const above = own[i - 1], below = own[i + 1];
			const chained = (other, upper, lower) => other && worded(other) && skip(upper, lower) && (
				// the same margin, one of the two running the measure — or both
				// running to the same narrower edge
				(sameLeft(line, other) && (full(line) || full(other)
					// a caption or quotation: narrower than the column, and set
					// centred in it — which a formula's branches are not
					// — at the text's own leading: two displays one above the other
					// are centred too, but set apart further
					|| (Math.abs(line.rect[2] - other.rect[2]) <= 0.5 * size
						&& line.rect[2] - line.rect[0] > 0.5 * (right - left)
						&& Math.abs((line.rect[0] - left) - (right - line.rect[2])) <= 1.5 * size
						&& Math.abs(upper.baseline - lower.baseline) <= 1.15 * pitch)))
				// a list item's hanging indent under its label
				|| (other === above && other.flow && LIST_LABEL_RE.test(other.text)
					&& line.rect[0] - other.rect[0] > 0.4 * size && line.rect[0] - other.rect[0] <= 4 * size));
			if (chained(above, above, line) || chained(below, line, below)) {
				line.flow = true;
				changed = true;
			}
		}
		if (!changed) break;
	}
	// A piece of an inline formula — a fraction's numerator the layout set
	// apart — stands inside a line of the flow and belongs to it.
	// Where a piece stands. A big delimiter alone is given a box a sliver
	// high at the top of its glyph, which hangs down from there.
	const standsAt = (l) => (l.hangTop !== null && l.textWords === 0 && l.rect[3] - l.rect[1] < 0.5 * size
		? l.hangTop - size : (l.rect[1] + l.rect[3]) / 2);
	// So does a piece the layout cut from such a line at a tall glyph — an
	// inline fraction's big parentheses, and the rest of the line after them —
	// set level with the pieces before it and straight after them. Pieces
	// found so pass the line on to the next.
	for (let pass = 0; pass < 8; pass++) {
		let changed = false;
		for (const line of own) {
			if (line.flow || line.inline || line.tabular || line.eqNumFrom >= 0 || line.eqNumTo >= 0 || onNumberedRow(line)) continue;
			const middle = standsAt(line);
			const anchor = own.find((other) => (other.flow || other.inline) && ((other.flow && middle > other.rect[1] && middle < other.rect[3]
				&& line.rect[0] >= other.rect[0] - size && line.rect[2] <= other.rect[2] + size)
				|| (Math.abs(line.baseline - other.baseline) <= 0.3 * size
					&& line.rect[0] - other.rect[2] < 1.5 * size && line.rect[0] > other.rect[2] - size)
				|| (line.rect[0] - other.rect[2] < 2 * size && line.rect[0] > other.rect[2] - size
					&& (other.flow || other.textWords === 0 || line.textWords === 0)
					// level with the line of prose the pieces carry on
					&& middle > (other.inlineOf || other).rect[1] - 0.3 * size && middle < (other.inlineOf || other).rect[3] + 0.3 * size)));
			if (anchor) { line.inline = true; line.inlineOf = anchor.inlineOf || anchor; changed = true; }
		}
		if (!changed) break;
	}
	for (const line of own) {
		if (line.tabular) continue;
		// A caption is words about a figure, whatever formula it quotes —
		// "Figure 2: Graphical model …, where τ = [1, 3]." — and is set centred,
		// off the paragraph's margins, like a display.
		if (line.flow || line.inline || (CAPTION_RE.test(line.text) && line.textWords >= 2)) { line.kind = "text"; continue; }
		const numbered = line.eqNumFrom >= 0 || line.eqNumTo >= 0;
		// A symbol or two in a line of words — the variable in a contents entry —
		// does not make it a formula; a relation, or formula enough, does.
		const formula = line.hasRelation || line.formulaFrac >= 0.15 || (line.mathFrac > 0 && line.textWords <= 2);
		// A heading is set bold or large; a big operator is large too, but has no
		// words to be a heading with.
		const heading = (line.bold || line.size > 1.15 * size) && line.textWords >= 1;
		line.kind = numbered || (formula && !heading) ? "display" : "text";
	}
	return true;
}

// A piece of a formula can carry a word — `trace`, `if` — and arrive as a line
// of its own. What gives it away is that it shares a baseline with a formula
// and overlaps it: it starts before the formula piece beside it ends. A line of
// prose never stands in the middle of a formula like that.
function interleaved(line, lines) {
	const height = line.rect[3] - line.rect[1];
	return lines.some((other) => other !== line && other.kind === "display" && !other.furniture
		&& other.col === line.col && other.rot === line.rot
		&& Math.min(other.rect[2], line.rect[2]) - Math.max(other.rect[0], line.rect[0]) > 0
		&& Math.min(other.rect[3], line.rect[3]) - Math.max(other.rect[1], line.rect[1])
			> 0.5 * Math.min(height, other.rect[3] - other.rect[1]));
}

// The rest of a formula's row can come over as a line of its own, carrying
// words — "ν_k(X, v) := #{closed k-walks based at v}," after "p_k(X) = ∑". It
// stands on the formula's baseline and starts just after a piece of it, well
// in from the margin: where no line of prose ever starts.
function carriesFormulaOn(line, rows, measure) {
	const m = measure.get(line.col);
	if (line.tabular || !m || line.rect[0] < m.left + 3 * line.size) return false;
	const height = line.rect[3] - line.rect[1];
	// Measured against the formula's row as a whole: the pieces just before the
	// line — a summation sign, the limit under it — are each too thin or too
	// low to share its band, but together they span it.
	return rows.some((row) => row.col === line.col && row.rot === line.rot
		&& row.rect[2] <= line.rect[0] + 0.5 * line.size && line.rect[0] - row.rect[2] < 1.5 * line.size
		&& Math.min(row.rect[3], line.rect[3]) - Math.max(row.rect[1], line.rect[1]) > 0.7 * height);
}

// A line of running text can be crowded with symbols — "corresponds to
// max{F(x, u, Du, D²u), |Du| − g(x)} = 0." — and score as a displayed formula.
// What such a line does not do is stand apart. A display is set off: indented
// or centred, or at least after a break. A line flush with the margin, straight
// under a full line of the same paragraph, is that paragraph carrying on. The
// line above has either no paragraph break after it or stops mid-expression, on
// a comma or an operator; each line put back can vouch for the next.
// Where each column's prose actually starts and stops, from its wide lines of
// text. The column itself can be wider, stretched by a formula overhanging the
// measure.
function proseMeasure(lines) {
	const byCol = new Map();
	for (const line of lines) {
		if (line.furniture || line.kind !== "text" || line.rot) continue;
		if (!byCol.has(line.col)) byCol.set(line.col, []);
		byCol.get(line.col).push(line);
	}
	const measure = new Map();
	for (const [col, prose] of byCol) {
		const wide = prose.filter((l) => l.rect[2] - l.rect[0] > 0.6 * ((col && col.right - col.left) || 1));
		if (wide.length >= 3) measure.set(col, { left: median(wide.map((l) => l.rect[0])), right: median(wide.map((l) => l.rect[2])) });
	}
	return measure;
}

function keepRunningLines(lines) {
	const measure = proseMeasure(lines);
	let previous = null;
	for (const line of lines) {
		if (line.furniture) continue;
		const m = measure.get(line.col);
		// A display is set in from the margin and does not begin with a word.
		// "where A = D²φ(x̂) ∈ S(N), N = N₁ + ⋯ + N_k." at the margin, just under
		// a formula, is the sentence after it — mostly symbols, but prose.
		if (m && line.kind === "display" && !line.rot && line.eqNumFrom < 0 && line.eqNumTo < 0
			&& Math.abs(line.rect[0] - m.left) <= 0.5 * line.size && opensWithWord(line)) {
			line.kind = "text";
		}
		if (m && previous && line.kind === "display" && previous.kind === "text" && previous.col === line.col
			&& !line.rot && !previous.rot && line.textWords >= 1
			&& line.eqNumFrom < 0 && line.eqNumTo < 0
			&& Math.abs(line.rect[0] - m.left) <= 0.5 * line.size
			&& previous.rect[2] >= m.right - 1.5 * line.size
			&& (!previous.paraEnd || /[,=+−(\[{]\s*$/u.test(previous.text))
			&& previous.rect[1] - line.rect[3] < 1.2 * line.size) {
			line.kind = "text";
		}
		previous = line;
	}
}

// "7.D.", "8", "10.", "A.1", "IV." opening a line: a section's number.
const SECTION_LABEL_RE = /^\s*(?:\d{1,3}(?:\.(?:\d{1,3}|[A-Z]))*\.?|[A-Z](?:\.\d{1,3})+\.?|[A-Z]\.|[IVXLC]{1,6}\.)\s+\S/u;

// A table of contents without page numbers or leaders: the entries run on with
// no paragraph breaks and no full stops, so nothing ends one before the next
// begins. What they do have is a section number at the head of each, on a line
// that stops well short of the measure — and three such lines in a row is a
// list of entries, where a numbered line or two inside a paragraph is not. A
// short line just after the run that starts no deeper than its entries do is
// the last entry of it ("APPENDIX ..."); a wrapped title, set in under its
// title, is not a new entry and carries on the one above.
function markContentsEntries(lines) {
	const measure = proseMeasure(lines);
	const flow = lines.filter((line) => !line.furniture && !line.rot);
	const short = (line) => {
		const m = measure.get(line.col);
		return !!m && line.kind === "text" && line.rect[2] < m.right - 3 * line.size;
	};
	const tight = (a, b) => a.col === b.col && a.rect[1] - b.rect[3] < 1.2 * b.size && a.rect[1] > b.rect[1];
	let i = 0;
	while (i < flow.length) {
		let j = i;
		while (j < flow.length && short(flow[j]) && SECTION_LABEL_RE.test(flow[j].text)
			&& (j === i || tight(flow[j - 1], flow[j]))) j++;
		if (j - i >= 3) {
			const deepest = maxBy(flow.slice(i, j), (line) => line.rect[0]);
			for (let k = i; k < j; k++) flow[k].entryStart = true;
			while (j < flow.length && short(flow[j]) && tight(flow[j - 1], flow[j])
				&& flow[j].rect[0] <= deepest + flow[j].size && /^\s*\p{Lu}/u.test(flow[j].text)) {
				flow[j].entryStart = true;
				j++;
			}
			i = j;
		} else {
			i = Math.max(i + 1, j);
		}
	}
}

// A formula can carry enough roman words — "T(x̂) = convex hull(UT(x̂))" — to
// fall short of looking like one. What it keeps is how it is set: centred, a
// relation in it, and space above and below it that no line of a paragraph has.
// A heading is centred and set off too, but carries no relation, and is set in
// bold or at a size of its own.
function promoteSetOffFormulas(lines, typicalGap) {
	const flow = lines.filter((line) => !line.furniture && !line.rot);
	for (let i = 1; i < flow.length - 1; i++) {
		const line = flow[i], above = flow[i - 1], below = flow[i + 1];
		if (line.kind !== "text" || line.tabular || line.bold || !line.hasRelation) continue;
		if (line.formulaFrac < 0.1 || line.textWords > 3 || !isCentred(line)) continue;
		if (above.col !== line.col || below.col !== line.col) continue;
		const room = typicalGap + 0.6 * line.size;
		if (above.rect[1] - line.rect[3] > room && line.rect[1] - below.rect[3] > room) line.kind = "display";
	}
}

// The line's first token is a word of prose: three letters or more, none of
// them from a formula font, and not an operator name like `max`.
function opensWithWord(line) {
	const m = /^\s*(\p{L}+)/u.exec(line.text);
	if (!m || m[1].length < 3 || MATH_WORDS.has(m[1].toLowerCase())) return false;
	let seen = 0;
	for (let i = 0; seen < m[1].length && i < line.glyphKinds.length; i++) {
		const kind = line.glyphKinds[i];
		if (!kind) continue;
		if (kind & 4) return false;
		seen++;
	}
	return true;
}

// The glyphs a tall delimiter is built from: the brace, bracket and parenthesis
// pieces, or the ordinary bracket characters a math font sets at size.
const DELIMITER_PIECE_RE = /^[\s{}()[\]|‖\u239b-\u23b3\u27e8\u27e9]+$/u;
// A delimiter that opens: what a cases formula's branches stand to the right of.
const OPENER_PIECE_RE = /^[{([⟨|‖\u239b-\u239d\u23a1-\u23a3\u23a7-\u23aa]$/u;

// A cases formula sets its branches beside a tall brace, and a branch can carry
// words — "otherwise", "if x is odd", a type name in a program — enough to read
// as prose and cut the formula in two. The brace says otherwise: nothing but a
// formula stands beside one, within its height. A brace is found as the column
// of delimiter pieces it is built from, and it has to be at least two lines
// tall and share its height with a line already read as a formula, so that a
// bracket set large inside a sentence reaches nothing.
function absorbBraceRows(lines) {
	const pieces = lines.filter((line) => line.blank || (!line.furniture && DELIMITER_PIECE_RE.test(line.text)));
	const spans = [];
	for (const piece of pieces.sort((p, q) => q.rect[3] - p.rect[3])) {
		const span = spans.find((sp) => sp.col === piece.col && sp.rot === piece.rot
			&& piece.rect[0] < sp.right + piece.size && piece.rect[2] > sp.left - piece.size
			&& piece.rect[3] >= sp.bottom - 0.5 * piece.size);
		if (span) {
			span.left = Math.min(span.left, piece.rect[0]);
			span.right = Math.max(span.right, piece.rect[2]);
			span.bottom = Math.min(span.bottom, piece.rect[1]);
			span.members.add(piece);
		} else {
			spans.push({ col: piece.col, rot: piece.rot, left: piece.rect[0], right: piece.rect[2],
				bottom: piece.rect[1], top: piece.rect[3], size: piece.size, members: new Set([piece]) });
		}
	}
	// A small brace is one glyph, and it arrives on the line of its first branch
	// with a box that covers only its top (see hangsBelowBaseline). Its extent
	// comes back from the formula it opens: centred on the axis of the piece set
	// just to its left, it reaches as far below that axis as it stands above.
	for (const line of lines) {
		if (line.furniture || !line.hangingOpeners || !line.hangingOpeners.length) continue;
		for (const opener of line.hangingOpeners) {
			let lead = null;
			for (const other of lines) {
				if (other === line || other.furniture || other.kind !== "display" || !other.standingGlyphs) continue;
				if (other.col !== line.col || other.rot !== line.rot) continue;
				if (other.rect[2] > opener.left + other.size || other.rect[2] < opener.left - 3 * other.size) continue;
				if (other.rect[3] > opener.top + 0.5 * other.size || other.rect[3] < opener.top - 3 * other.size) continue;
				// On the delimiter's own row: a brace set as one glyph is small,
				// its top at most a couple of ems above the axis it is centred
				// on. A piece of the row below — a denominator, the next line
				// of the formula — would put the axis far too low and stretch
				// the brace down into whatever follows.
				const rise = opener.top - (other.standingBaseline + 0.25 * other.size);
				if (rise <= 0 || rise > 2 * other.size) continue;
				if (!lead || other.rect[2] > lead.rect[2]) lead = other;
			}
			if (!lead) continue;
			const axis = lead.standingBaseline + 0.25 * lead.size;
			spans.push({ col: line.col, rot: line.rot, left: opener.left, right: opener.right,
				bottom: 2 * axis - opener.top, top: opener.top, size: lead.size, members: new Set([line]) });
		}
	}
	for (const span of spans) {
		if (span.top - span.bottom < 2 * span.size) continue;
		const beside = lines.filter((line) => !line.furniture && !span.members.has(line) && !line.flow && !line.inline
			&& line.tableRow === undefined
			&& line.col === span.col && line.rot === span.rot && !line.tabular
			// A branch is never a full line of text.
			&& !(line.col && line.rect[2] - line.rect[0] > 0.8 * (line.col.right - line.col.left))
			&& (line.rect[1] + line.rect[3]) / 2 > span.bottom && (line.rect[1] + line.rect[3]) / 2 < span.top);
		if (!beside.some((line) => line.kind === "display")) continue;
		for (const line of beside) line.kind = "display";
		for (const piece of span.members) if (!piece.furniture) piece.kind = "display";
	}
}

// Once a row is known to carry a displayed formula, everything standing in it
// belongs to that formula — the tail after a summation sign, the limits above
// and below, the numerator of a fraction. Judging each piece on its own cannot
// work: the numerator of `1/|R(X)|` is the single character "1", which has no
// letters to read as variables and no symbols to read as operators, and scores
// as prose however it is measured. What settles it is where the piece stands.
//
// Absorbing one piece widens the row, which can bring another within reach, so
// this runs until nothing more moves. A line is only taken if it sits *inside*
// the row horizontally — a line of prose reaches well past a formula's span —
// and a line carrying several real words is prose whatever it overlaps.
function absorbDisplayRows(lines) {
	let rows = displayRows(lines);
	if (!rows.length) return;
	// The body type of the page. Anything set well below it is script type —
	// an index, an exponent, the set an infimum is taken over — and script
	// type is part of a formula even when it is spelled out in words, as
	// "a(·) admissible from x" under an inf is. A sentence is never set in it.
	const bodySize = median(lines.filter((line) => !line.furniture).map((line) => line.size)) || 10;
	const measure = proseMeasure(lines);
	let candidates = lines.filter((line) => !line.furniture && line.kind !== "display"
		&& !line.flow && !line.inline && line.tableRow === undefined);
	const maxPasses = Math.min(lines.length, 32);
	for (let pass = 0; pass < maxPasses && candidates.length; pass++) {
		let absorbed = false;
		const remaining = [];
		for (const line of candidates) {
			// Position alone reaches a line above or below the row, which is right
			// for a fraction's numerator and wrong for the tail of a sentence. So
			// a piece must either carry no words — an operator name like `min`
			// does not count as one — or be set in script type.
			if (line.flow === false) {
				// Off the flow, words are no evidence of prose: only where it stands.
			} else if (carriesFormulaOn(line, rows, measure)) {
				line.kind = "display";
				absorbed = true;
				continue;
			}
			if (line.flow === undefined && line.textWords > 0 && line.size >= 0.85 * bodySize && !interleaved(line, lines)) {
				remaining.push(line);
				continue;
			}
			const height = line.rect[3] - line.rect[1];
			const width = line.rect[2] - line.rect[0];
			if (height <= 0) continue;
			const centre = (line.rect[1] + line.rect[3]) / 2;
			let took = false;
			for (const row of rows) {
				if (row.col !== line.col || row.rot !== line.rot) continue;
				// Horizontally inside the row, not merely touching it.
				const inside = Math.min(row.rect[2], line.rect[2]) - Math.max(row.rect[0], line.rect[0]);
				if (inside < 0.7 * Math.min(width, row.rect[2] - row.rect[0])) continue;
				// Standing in the row's band, or half a line clear of it.
				if (centre < row.rect[1] - 0.8 * height || centre > row.rect[3] + 0.8 * height) continue;
				line.kind = "display";
				absorbed = true;
				took = true;
				break;
			}
			if (!took) remaining.push(line);
		}
		if (!absorbed) break;
		candidates = remaining;
		rows = displayRows(lines);
	}
}

// --- blocks ----------------------------------------------------------------

// "(4) record ...", "3. Gibbs measures ...", "(iii) every ..." — a line opening
// with a list or section label starts something new. Without this an item that
// ends on a semicolon runs straight into the next one: the layout sees no
// indent between them so it marks no paragraph break, and a semicolon is not a
// full stop, so nothing else separates them either.
// A bullet is a label too: "• One has V_β = {0} for every β < α.", and so is
// a dash set apart from the word it heads, "-  A confidence score C(x),".
const LIST_LABEL_RE = /^\s*(?:[([]?\s*(?:\d{1,3}|[ivxlcdm]{1,5}|\p{L})\s*[).\]]\s+|[•◦▪▸‣]\s*|[-–]\s+(?=\p{L}+\s+\p{L}{2}))\S/iu;
const CLAUSE_END_RE = /[.;:!?\u2026]["'\u201d\u2019)\]]*\s*$/;

// A bibliography entry's key. Keys come numbered, "[12]", or made of the
// authors' names and a year, "[ABLM24]", "[Lê20]" — followed by an author's
// name or initial. "[GG24] for a general criterion" is a citation in a
// sentence, and "[Du]V" a formula. After a numbered key the surname's comma
// must lead on to a name: a book that numbers its paragraphs opens them
// "(24) Accordingly, when they…".
const BIB_KEY_RE = /^\s*(?:[[(]\d{1,3}[\])](?=\s*\p{Lu}[\p{L}'’-]*(?:,\s*(?:\p{Lu}[\p{L}'’-]*[.,]|\p{Lu}\.|&)|\.)|\s*\p{Lu}\.)|\[[\p{L}\p{N}ˆ^'’+-]{2,12}\](?=\s+\p{Lu}|\p{Lu}\.))/u;

// "(see also M." / "G. Crandall": a name's initials broken across a line. The
// second line opens with a capital and a stop, which is also what a lettered
// list item looks like; the first ending on a lone initial is what it is not.
function continuesInitials(before, after) {
	return /(?:^|[\s(])\p{Lu}\.\s*$/u.test(before) && /^\s*\p{Lu}\.\s+\p{Lu}/u.test(after);
}

// --- tables ---------------------------------------------------------------------
//
// A table is found the way a reader finds one: rows of cells, one under the
// next, whose gaps line up into columns. Within each column of the page:
//
// - lines standing side by side are a visual row, and a row is split into cells
//   at gaps of about an em — the space a table leaves between its columns, and
//   three word spaces;
// - a table is a run of rows of several cells in one size of type, one after
//   another at a table's spacing, allowing short rows between them —
//   "Published", "(A)", the lines of a stacked cell — and stopping at a line
//   of prose, at a caption, or at a gap wider than a row's;
// - text whose nearest caption is a figure's — a plot's ticks and legend, a
//   diagram's boxes — is no table;
// - its columns are the gutters that most of those rows leave white; a run
//   with none, or of fewer than three rows, or whose rows are formulas — a
//   matrix, an aligned derivation — is no table;
// - a visual row filling fewer than half the columns with text, none of its
//   cells running across a gutter and not naming itself in the first column,
//   belongs to the nearer of the rows either side of it: a cell's wrapped
//   line, a header's second line. A row of one cell spanning the table — a
//   group's heading — is a row of its own;
// - the lines of a cell stacked beside cells of a different number of lines,
//   which the page hands over down the column, are one row;
// - each row is read as one thing and highlighted as a band across the table.
const sameSize = (a, b) => Math.max(a, b) <= 1.35 * Math.min(a, b);

function detectTables(lines, cols) {
	let nextId = 1, nextTable = 1;
	for (const col of cols) {
		// Contents entries line up like a table's rows, and are read by rules
		// of their own (see markContentsEntries).
		// A row's label set apart at the left — "(A)" beside the rows it heads —
		// reads to the page's other rules as an equation's number, and is kept.
		const label = (l) => EQ_LABEL_RE.test(l.text.trim());
		const own = lines.filter((l) => l.col === col && (!l.furniture || label(l)) && !l.rot && !l.blank && !l.contents);
		if (own.length < 3) continue;
		const colWidth = (col.right - col.left) || 1;
		const size = median(own.map((l) => l.size)) || 10;

		const rows = [];
		for (const line of [...own].sort((a, b) => b.rect[3] - a.rect[3])) {
			const h = line.rect[3] - line.rect[1];
			// A table is set in one size of type; a figure's labels beside a
			// column of prose are not in a row with its lines.
			// And side by side with every line of the row, not only with the
			// row as it has grown: a label set between two rows overlaps both,
			// and would otherwise chain them into one.
			const overlap = (a, b) => Math.min(a.rect[3], b.rect[3]) - Math.max(a.rect[1], b.rect[1]);
			const row = rows.find((r) => overlap(r, line) > 0.5 * Math.min(h, r.rect[3] - r.rect[1])
				&& r.lines.every((m) => overlap(m, line) > 0) && sameSize(r.size, line.size));
			if (row) {
				row.lines.push(line);
				row.rect = [Math.min(row.rect[0], line.rect[0]), Math.min(row.rect[1], line.rect[1]), Math.max(row.rect[2], line.rect[2]), Math.max(row.rect[3], line.rect[3])];
			} else {
				rows.push({ lines: [line], rect: line.rect.slice(), size: line.size });
			}
		}
		rows.sort((a, b) => b.rect[3] - a.rect[3]);
		for (const row of rows) {
			const cells = row.lines.flatMap((l) => l.tightCells.map((c) => c.slice())).sort((a, b) => a[0] - b[0]);
			const merged = [];
			for (const c of cells) {
				const last = merged[merged.length - 1];
				if (last && c[0] - last[1] <= 0.8 * size) last[1] = Math.max(last[1], c[1]);
				else merged.push(c);
			}
			row.cells = merged;
		}

		const caption = (row) => row.lines.some((l) => /^\s*(?:Table|TABLE|Tab\.|Figure|FIGURE|Fig\.)\s*\d/.test(l.text));
		// A line of prose running the measure: its gaps are word spaces, which
		// justification stretches to an em at most — not a gulf between cells.
		const widestGap = (l) => Math.max(0, ...l.tightCells.slice(1).map((c, k) => c[0] - l.tightCells[k][1]));
		// So are a paragraph's lines when a figure stands beside them, and the
		// figure's labels fall level with them: long lines of words, set one
		// under another on a common margin, running from the column's edge —
		// and words, where a table's rows set tight are mostly figures.
		// (The layout can join a label and the prose level with it into one
		// line, so it is the line's stretches of words that are compared.)
		const paragraph = new Set();
		const stretches = [];
		for (const l of own) {
			const glyphs = l.text.replace(/\s/g, "");
			if ((glyphs.match(/\p{L}/gu) || []).length < 0.6 * glyphs.length) continue;
			for (const c of l.tightCells) {
				if (c[1] - c[0] >= 15 * l.size && (c[0] <= col.left + l.size || c[1] >= col.right - l.size)) stretches.push({ l, c });
			}
		}
		for (const s of stretches) {
			const beside = (t) => t.l !== s.l && Math.abs(t.c[0] - s.c[0]) <= s.l.size
				&& Math.abs(t.l.rect[1] - s.l.rect[1]) <= 1.8 * Math.max(s.l.size, t.l.size);
			if (stretches.some(beside)) paragraph.add(s.l);
		}
		const prose = (row) => row.lines.some((l) => paragraph.has(l)
			|| (l.flow && l.rect[2] - l.rect[0] >= 0.8 * colWidth && widestGap(l) < 1.5 * size));
		const multi = (row) => row.cells.length >= 2 && !prose(row) && !caption(row);
		const short = (row) => row.rect[2] - row.rect[0] < 0.6 * colWidth && !prose(row) && !caption(row);

		// Short rows between rows of cells — a cell's wrapped line, a stacked
		// cell's lines set half a line off its neighbours' — belong to the
		// table if a row of cells follows close under them.
		// So does a group's heading across the table — "Top Leaderboard Systems
		// (Dec 10th, 2018)" — however long, set within the rows either side.
		const within = (row, a, b) => !prose(row) && !caption(row) && row.lines.length === 1
			&& row.rect[0] >= Math.min(a.rect[0], b.rect[0]) - size && row.rect[2] <= Math.max(a.rect[2], b.rect[2]) + size;
		const leadsToRow = (k) => {
			for (let m = k; m < Math.min(rows.length, k + 6); m++) {
				if (m > k && (rows[m - 1].rect[1] - rows[m].rect[3] > 1.6 * size || !sameSize(rows[k].size, rows[m].size))) return false;
				if (m > k && multi(rows[m])) {
					return rows.slice(k, m).every((r) => short(r) || (k > 0 && within(r, rows[k - 1], rows[m])));
				}
				if (multi(rows[m])) return false;
			}
			return false;
		};
		let i = 0;
		while (i < rows.length) {
			if (!multi(rows[i])) { i++; continue; }
			const run = [rows[i]];
			let j = i;
			while (j + 1 < rows.length) {
				const next = rows[j + 1], prev = rows[j];
				if (prev.rect[1] - next.rect[3] > 1.6 * size || !sameSize(run[0].size, next.size)) break;
				if (multi(next) || leadsToRow(j + 1)) {
					run.push(next);
					j++;
				} else {
					break;
				}
			}
			// A last row's cell can wrap too, onto a line set tight under it.
			while (j + 1 < rows.length && short(rows[j + 1]) && sameSize(run[0].size, rows[j + 1].size)
				&& rows[j].rect[1] - rows[j + 1].rect[3] <= 0.6 * size) {
				run.push(rows[j + 1]);
				j++;
			}
			i = j + 1;
			const said = captionOf(run, lines, size);
			const table = tableOf(run, colWidth, size, col, said === "table");
			if (!table || said === "figure") continue;
			const tableId = nextTable++;
			// A label set between two rows — "DeBERTa XXL" beside the rows it
			// names, "(A)" level with the middle of its group — is read with one
			// of them, but its band stays the row's own: stretched over the label,
			// it would lie over the neighbouring row's band.
			const groupOf = new Map();
			table.rows.forEach((group, g) => { for (const r of group) for (const l of r.lines) groupOf.set(l, g); });
			const straddles = (l) => {
				if (l.tightCells.length !== 1) return false;
				for (const [m, g] of groupOf) {
					if (g !== groupOf.get(l) && Math.min(l.rect[3], m.rect[3]) - Math.max(l.rect[1], m.rect[1]) > 0.2 * (m.rect[3] - m.rect[1])) return true;
				}
				return false;
			};
			const boxes = [];
			for (const group of table.rows) {
				const id = nextId++;
				const members = group.flatMap((r) => r.lines);
				const core = members.filter((l) => !straddles(l));
				const own = core.length ? core : members;
				const top = maxBy(own, (l) => l.rect[3]), bottom = minBy(own, (l) => l.rect[1]);
				// One box for the whole row, shared by its lines.
				const box = [table.left, bottom, table.right, top];
				boxes.push(box);
				for (const r of group) {
					for (const line of r.lines) {
						line.tableRow = id;
						line.tableId = tableId;
						// A cell's label is read with its row, not dropped as a number.
						line.furniture = false;
						// Nor is a row that opens with a number a contents entry.
						line.entryStart = false;
						line.eqNumFrom = -1;
						line.eqNumTo = -1;
						line.tabular = true;
						line.kind = "text";
						line.flow = false;
						line.inline = false;
						line.tableBox = box;
						line.tableColumn = table.columnOf(line.rect[0]);
					}
				}
			}
			// A label the layout ran into its row's line still reaches into the
			// next row; neighbouring bands meet halfway rather than overlap.
			boxes.sort((a, b) => b[3] - a[3]);
			for (let k = 1; k < boxes.length; k++) {
				const upper = boxes[k - 1], lower = boxes[k];
				if (lower[3] > upper[1] && lower[3] < upper[3] && upper[1] > lower[1]) {
					const mid = (lower[3] + upper[1]) / 2;
					upper[1] = mid;
					lower[3] = mid;
				}
			}
		}
	}
	// Read a table's rows together and in order, and a row's cells together,
	// whatever order the layout hands them over in: a table read down its
	// columns would otherwise scatter each row, and a line the layout slips in
	// between two cells would cut a row in two. The table takes the place of
	// its first line.
	const byTable = new Map();
	for (const l of lines) {
		if (l.tableId === undefined) continue;
		if (!byTable.has(l.tableId)) byTable.set(l.tableId, []);
		byTable.get(l.tableId).push(l);
	}
	if (!byTable.size) return;
	// Within a row, column by column across the table, and a column's lines
	// downwards: a name, then the affiliation and address set under it.
	for (const members of byTable.values()) {
		members.sort((a, b) => (a.tableRow - b.tableRow) || (a.tableColumn - b.tableColumn) || (b.rect[3] - a.rect[3]) || (a.rect[0] - b.rect[0]));
	}
	const ordered = [];
	for (const l of lines) {
		if (l.tableId === undefined) { ordered.push(l); continue; }
		const members = byTable.get(l.tableId);
		if (members) { ordered.push(...members); byTable.delete(l.tableId); }
	}
	lines.splice(0, lines.length, ...ordered);
}

// A plot's tick labels and legend, a diagram's boxes, fall into rows and
// columns too. What a block of text is, its caption says: the caption reached
// first going up or down from it, past the figure's other labels but not past
// a line of prose. A figure's text is not a table.
const CAPTION_RE = /^\s*(?:(Table|TABLE|Tab\.)|Figure|FIGURE|Fig\.)\s*[\dA-Z]/;
function captionOf(run, lines, size) {
	const left = minBy(run, (r) => r.rect[0]), right = maxBy(run, (r) => r.rect[2]);
	const inRun = new Set(run.flatMap((r) => r.lines));
	const near = lines.filter((l) => !inRun.has(l) && !l.blank && l.rect[0] < right && l.rect[2] > left);
	const words = (l) => l.textWords >= 4 && Math.max(0, ...l.tightCells.slice(1).map((c, k) => c[0] - l.tightCells[k][1])) < 1.5 * l.size;
	let best = null, bestReach = Infinity;
	for (const down of [true, false]) {
		let edge = down ? run[run.length - 1].rect[1] : run[0].rect[3];
		const start = edge, seen = new Set();
		for (;;) {
			const next = near.filter((l) => !seen.has(l) && (down
				? l.rect[3] <= edge + 0.5 * size && edge - l.rect[3] <= 4 * Math.max(size, l.size)
				: l.rect[1] >= edge - 0.5 * size && l.rect[1] - edge <= 4 * Math.max(size, l.size)))
				.sort((p, q) => (down ? q.rect[3] - p.rect[3] : p.rect[1] - q.rect[1]));
			if (!next.length) break;
			const line = next[0];
			// A caption of several lines is met by its last line going up; its
			// first says what it is.
			let head = line;
			if (!down && words(line)) {
				for (let k = 0; k < 6 && !CAPTION_RE.test(head.text); k++) {
					const above = lines.find((l) => l !== head && l.rect[1] > head.rect[1] && l.rect[1] - head.rect[3] < 0.6 * head.size
						&& l.rect[0] < head.rect[2] && l.rect[2] > head.rect[0]);
					if (!above) break;
					head = above;
				}
			}
			const m = CAPTION_RE.exec(head.text);
			if (m) {
				const reach = Math.abs((down ? line.rect[3] : line.rect[1]) - start);
				// A caption set close under another block — "Table 18" under its
				// table, over this figure — is that block's.
				const beyond = down ? null : lines.filter((l) => l.rect[0] < head.rect[2] && l.rect[2] > head.rect[0]
					&& l.rect[1] >= head.rect[3] - 0.1 * size).reduce((d, l) => Math.min(d, l.rect[1] - head.rect[3]), Infinity);
				if (reach < bestReach && !(beyond !== null && (beyond < reach || beyond < 2 * size))) { bestReach = reach; best = m; }
				break;
			}
			if (words(line)) break;
			seen.add(line);
			edge = down ? Math.min(edge, line.rect[1]) : Math.max(edge, line.rect[3]);
		}
	}
	return !best ? null : best[1] ? "table" : "figure";
}

// Zotero reports no weight; the font's name does — "NimbusRomNo9L-Medi".
const BOLD_FONT_RE = /bold|medi|black|heavy|demi|cmbx/i;
const setBold = (line) => /\p{L}{2,}/u.test(line.text) && BOLD_FONT_RE.test(line.font || "");

// A table its caption names can have formulas for cells — a regression's
// terms, "Treatment × Week₋₁₃" — and is still a table.
function tableOf(run, colWidth, size, col, named = false) {
	const multiRows = run.filter((r) => r.cells.length >= 2);
	if (run.length < 3 || multiRows.length < 2) return null;
	// Rows of words and figures, not formula: at least two rows with two cells
	// of words or figures in them — figures even in a line read as formula,
	// "3×3, 64", but not a big operator's glyph that happens to map to "1". (A
	// formula's pieces set beside a line of prose — an integral sign and its
	// limits next to "it follows that" — make rows of cells too.)
	const figures = (l) => l.hangTop === null && (l.text.match(/\d/g) || []).length >= 0.4 * l.text.replace(/\s/g, "").length;
	const runningProse = (l) => l.flow && l.textWords >= 3 && l.tightCells.length <= 1;
	const wordCells = (r) => r.lines.reduce((n, l) => n
		+ (!runningProse(l) && (l.kind !== "display" || figures(l)) ? l.tightCells.length : 0), 0);
	if (multiRows.filter((r) => wordCells(r) >= 2).length < 2 && !named) return null;
	// A list set with hanging labels — a bibliography's keys, numbered notes —
	// has a column of labels and a column of running text, which runs to the
	// margin row after row. A table's cells stop short of it.
	const running = multiRows.filter((r) => r.rect[2] >= col.right - size
		&& r.lines.some((l) => l.textWords >= 4)).length;
	if (running >= 0.6 * multiRows.length) return null;
	const left = minBy(run, (r) => r.rect[0]), right = maxBy(run, (r) => r.rect[2]);
	if (right - left < 0.4 * colWidth) return null;
	// A matrix or an aligned derivation is laid out the same way; its rows are
	// formulas, a table's are words and figures.
	let glyphs = 0, formula = 0;
	for (const r of run) for (const l of r.lines) {
		const n = l.to - l.from + 1;
		glyphs += n;
		formula += n * l.formulaFrac;
	}
	if (formula > 0.35 * glyphs && !named) return null;
	// ...and whose lines were already read as a formula. (An integral sign can
	// arrive as the digit "1", which no measure of formula glyphs counts.) A
	// table of figures with a ± in its cells is read as formula line by line,
	// but its cells are figures, not formula.
	let displayed = 0;
	for (const r of run) for (const l of r.lines) if (l.kind === "display") displayed += l.to - l.from + 1;
	if (displayed > 0.5 * glyphs && formula > 0.15 * glyphs && !named) return null;
	// Gutters: stretches that nearly all rows of several cells leave white.
	const width = Math.min(Math.ceil(right - left) + 1, 5000);
	const count = new Uint16Array(width);
	for (const r of multiRows) {
		for (const c of r.cells) {
			for (let x = Math.max(0, Math.floor(c[0] - left)); x <= Math.min(width - 1, Math.ceil(c[1] - left)); x++) count[x]++;
		}
	}
	const allowed = Math.ceil(0.2 * multiRows.length);
	const gutters = [];
	let start = -1;
	for (let x = 0; x < width; x++) {
		const white = count[x] <= allowed;
		if (white && start < 0) start = x;
		if ((!white || x === width - 1) && start >= 0) {
			if (start > 0 && !white && x - start >= 0.6 * size) gutters.push([left + start, left + x]);
			start = -1;
		}
	}
	if (!gutters.length) return null;
	// The columns a cell falls in, and whether it runs across a gutter.
	const columnOf = (x) => gutters.filter((g) => (g[0] + g[1]) / 2 <= x).length;
	const spans = (c) => gutters.some((g) => c[0] < g[0] && c[1] > g[1]);
	const occupied = (r) => new Set(r.cells.map((c) => columnOf((c[0] + c[1]) / 2))).size;
	const columns = gutters.length + 1;
	// What a continuation line holds is text — a wrapped cell's second line, a
	// header's — or a lone short label. A sparse row of figures, a row that
	// fills in only the columns that changed, is a row of its own.
	const cellText = (r, c) => r.lines.filter((l) => l.rect[0] < c[1] && l.rect[2] > c[0]).map((l) => l.text).join(" ");
	const textual = (r) => {
		const words = r.cells.filter((c) => /\p{L}{2,}/u.test(cellText(r, c))).length;
		return words >= 0.5 * r.cells.length || (r.cells.length === 1 && r.rect[2] - r.rect[0] < 4 * size);
	};
	// A row that names itself in the first column and gives a value beside it
	// — "Warmup Ratio 0.1" under "Optimizer AdamW" — is a row, however sparse.
	const labelled = (r) => occupied(r) >= 2 && r.cells.some((c) => columnOf((c[0] + c[1]) / 2) === 0);
	// Nor is a group's heading, which heads the rows under it rather than
	// carrying on one: set in the middle of the table — "Published", "Ours" —
	// or with the rows under it set in from it — "Fine-tuning approach".
	const centre = (left + right) / 2;
	const heading = (r, k) => r.lines.length === 1 && occupied(r) === 1
		&& (Math.abs((r.rect[0] + r.rect[2]) / 2 - centre) <= size
			// or set in bold over rows that are not — "Conditional"
			|| (setBold(r.lines[0]) && k + 1 < run.length && !run[k + 1].lines.every(setBold))
			|| (k + 1 < run.length && r.lines.some((l) => /\p{L}{2,}/u.test(l.text)) && run[k + 1].cells[0][0] >= r.rect[0] + 0.5 * size
				&& run[k + 1].cells[0][0] <= r.rect[0] + 3 * size
				&& columnOf(run[k + 1].cells[0][0]) === columnOf(r.rect[0])));
	const partial = run.map((r, k) => occupied(r) <= columns / 2 && !r.cells.some(spans) && textual(r) && !labelled(r) && !heading(r, k));
	// Rows of several cells need to agree with the gutters found from them.
	if (multiRows.filter((r) => !r.cells.some(spans)).length < 2) return null;

	const owner = run.map((_, k) => k);
	const find = (k) => (owner[k] === k ? k : (owner[k] = find(owner[k])));
	for (let k = 0; k < run.length; k++) {
		if (!partial[k]) continue;
		const above = k > 0 ? run[k - 1].rect[1] - run[k].rect[3] : Infinity;
		const below = k + 1 < run.length ? run[k].rect[1] - run[k + 1].rect[3] : Infinity;
		// Text wraps downwards, so a part row belongs to the row above it unless
		// the row below is plainly closer — as it is to the first lines of a
		// bracketed cell whose label sits level with its middle line.
		const target = below < 0.7 * above ? k + 1 : k - 1;
		if (target < 0 || target >= run.length) continue;
		const a = find(k), b = find(target);
		if (a !== b) owner[a] = b;
	}
	// A cell of several lines stacked one over another — a bracketed block of
	// layers — is one cell however its lines fall into rows, and the page's
	// content says so: it hands the cell's lines over one after another down
	// the column, then goes back up for the next cell to the right. A table set
	// row by row goes across instead, and down only from a row's end to the
	// next row's start.
	const rowOf = new Map();
	run.forEach((r, k) => { for (const l of r.lines) rowOf.set(l, k); });
	const stream = [...rowOf.keys()].sort((a, b) => a.from - b.from);
	const overlaps = (a, b) => Math.min(a.rect[2], b.rect[2]) - Math.max(a.rect[0], b.rect[0]) > 0.5 * Math.min(a.rect[2] - a.rect[0], b.rect[2] - b.rect[0]);
	const oneCell = (l) => l.tightCells.length === 1;
	// A list of settings written out column by column has as many lines in
	// each column as rows; cells of several lines each, stacked beside cells
	// of a different number, leave the columns at odds.
	const unevenColumns = (a, b) => {
		const counts = new Map();
		for (let k = a; k <= b; k++) {
			for (const l of run[k].lines) {
				const c = columnOf((l.rect[0] + l.rect[2]) / 2);
				counts.set(c, (counts.get(c) || 0) + 1);
			}
		}
		const n = b - a + 1;
		return [...counts.values()].some((m) => m >= 2 && m < n);
	};
	for (let s = 0; s < stream.length;) {
		let e = s;
		while (e + 1 < stream.length && oneCell(stream[e]) && oneCell(stream[e + 1])
			&& rowOf.get(stream[e + 1]) > rowOf.get(stream[e]) && overlaps(stream[e], stream[e + 1])) e++;
		const after = stream[e + 1];
		const cell = stream.slice(s, e + 1);
		// (A label of two lines in the first column — "DeBERTa XXL / LoRA" —
		// names the rows beside it; it does not make them one.)
		if (e > s && after && rowOf.get(after) < rowOf.get(stream[e])
			&& columnOf((stream[s].rect[0] + stream[s].rect[2]) / 2) > 0
			&& after.rect[0] >= minBy(cell, (l) => l.rect[2]) - 0.5 * size
			&& unevenColumns(rowOf.get(stream[s]), rowOf.get(stream[e]))) {
			for (let k = rowOf.get(stream[s]); k < rowOf.get(stream[e]); k++) {
				const a = find(k), b = find(k + 1);
				if (a !== b) owner[a] = b;
			}
		}
		s = e + 1;
	}
	// A header set in two lines — "Dev" and "Test" over "EM F1 EM F1" — is
	// one row: a heading spanning columns, and the headings of those columns
	// set tight under it, words rather than figures.
	const allWords = (r) => r.lines.every((l) => /\p{L}{2,}/u.test(l.text) && !/(?:^|\s)[\d.,±%()+\-−]*\d[\d.,±%()+\-−]*(?=\s|$)/u.test(l.text));
	const under = (r, top) => top.cells.some((t) => r.cells.filter((c) => Math.abs((c[0] + c[1]) / 2 - (t[0] + t[1]) / 2) <= (t[1] - t[0]) / 2 + size).length >= 2);
	for (let k = 1; k < run.length && allWords(run[k - 1]) && allWords(run[k])
		&& run[k - 1].rect[1] - run[k].rect[3] <= 0.5 * size && under(run[k], run[k - 1]); k++) {
		const a = find(k), b = find(k - 1);
		if (a !== b) owner[a] = b;
	}
	const byRoot = new Map();
	run.forEach((r, k) => {
		const root = find(k);
		if (!byRoot.has(root)) byRoot.set(root, []);
		byRoot.get(root).push(r);
	});
	return { left, right, columnOf, rows: [...byRoot.values()] };
}

// The gap that normally separates two lines of one paragraph. Measured within
// a column, so a column break does not count as a gap.
function typicalLineGap(lines) {
	const gaps = [];
	for (let i = 1; i < lines.length; i++) {
		const a = lines[i - 1], b = lines[i];
		if (a.col !== b.col || a.furniture || b.furniture) continue;
		const gap = a.rect[1] - b.rect[3];
		if (gap > -2 && gap < 40) gaps.push(gap);
	}
	return median(gaps);
}

// Group lines into things a sentence may live inside. Display equations are
// their own blocks (they are their own unit of attention); prose blocks end
// where Zotero's layout analysis says a paragraph ends.
//
// That analysis has one gap worth filling. Zotero removes the paragraph break
// before any one-line paragraph whose first glyph shares a font with the
// paragraph above — which is exactly a run-in section heading, since "1.2." is
// set in the same roman as the body text. The heading arrives glued to the end
// of the previous paragraph. The vertical gap is what gives it away, so a jump
// well beyond the page's normal line spacing ends a block whatever Zotero said.
function linesToBlocks(lines, typicalGap, mergeDisplay) {
	const blocks = [];
	let cur = null;
	let previous = null;
	for (let i = 0; i < lines.length; i++) {
		const ln = lines[i];
		if (ln.furniture) { cur = null; continue; }
		let next = null;
		for (let j = i + 1; j < lines.length && !next; j++) {
			if (!lines[j].furniture) next = lines[j];
		}
		// Folding equations into their sentence means the sentence has to
		// survive the formula. A displayed formula is set off with blank space
		// and the layout puts a paragraph break either side of it, so both of
		// the reasons a block would end have to be suspended where a formula
		// meets the prose — otherwise the sentence is cut into the part before
		// the formula, the formula, and the part after, which is the opposite
		// of what the setting asks for.
		// Text set at another angle is its own thing entirely.
		if (cur && previous && previous.rot !== ln.rot) cur = null;
		// A row of cells is one thing and the row under it is another, whatever
		// the layout says about paragraphs — table rows carry no full stops
		// and often no paragraph breaks either.
		const inRow = ln.tableRow !== undefined && previous && previous.tableRow === ln.tableRow;
		if (cur && !inRow && (ln.tabular || previous && previous.tabular)) cur = null;
		// Cells of one table row are one line; the row after it is another.
		if (cur && previous && previous.tableRow !== ln.tableRow) cur = null;
		// An entry of a contents list begins a block of its own, and so does an
		// entry of a bibliography.
		if (cur && (ln.entryStart || (/^\s*\[/.test(ln.text) && BIB_KEY_RE.test(ln.text)
			&& previous && (previous.paraEnd || /\.\s*$/.test(previous.text))))) cur = null;
		// A line may open with a bracketed number without being a list item:
		// "(16) equals 1 for every closed path" is a cross-reference carrying a
		// sentence over. What tells them apart is the line before — an item
		// ends on a full stop or a semicolon, a sentence carried over ends
		// mid-clause.
		if (cur && previous && LIST_LABEL_RE.test(ln.text) && !continuesInitials(previous.text, ln.text)
			&& (previous.paraEnd || CLAUSE_END_RE.test(previous.text))) {
			cur = null;
		}
		const bridgeBefore = mergeDisplay && (ln.kind === "display" || (previous && previous.kind === "display"));
		const bridgeAfter = mergeDisplay && (ln.kind === "display" || (next && next.kind === "display"));

		if (!bridgeBefore && !inRow && cur && previous && previous.col === ln.col
			&& previous.rect[1] - ln.rect[3] > typicalGap + 0.6 * ln.size) {
			cur = null;
		}
		previous = ln;
		if (ln.kind === "display" && !mergeDisplay) {
			const last = blocks[blocks.length - 1];
			// Measured against everything the block already covers, not against
			// the piece added last. The pieces of a formula do not arrive in
			// reading order — a summation sign is followed by its upper limit,
			// set high above the line, and then its lower limit, set well below
			// it — so comparing neighbours puts a gulf between those two and
			// cuts the formula in half. An align environment stacks several
			// rows the same way.
			// Measured against the larger of the two type sizes. A summation
			// sign is set far bigger than the limits hung beneath it, so a
			// limit's own size is the wrong ruler for the distance between
			// them: judged by that, the limit is a paragraph away.
			const reach = last ? 1.6 * Math.max(last.size, ln.size) : 0;
			if (last && last.kind === "display" && last.col === ln.col
				&& last.rect[1] - ln.rect[3] < reach
				&& ln.rect[1] - last.rect[3] < reach) {
				last.lines.push(ln);
				last.size = Math.max(last.size, ln.size);
				last.rect = [
					Math.min(last.rect[0], ln.rect[0]), Math.min(last.rect[1], ln.rect[1]),
					Math.max(last.rect[2], ln.rect[2]), Math.max(last.rect[3], ln.rect[3]),
				];
			} else {
				blocks.push({ kind: "display", lines: [ln], col: ln.col, size: ln.size, rect: ln.rect.slice() });
			}
			cur = null;
			continue;
		}
		if (!cur) { cur = { kind: "text", lines: [], tableRow: ln.tableRow, tabular: ln.tabular }; blocks.push(cur); }
		cur.lines.push(ln);
		const rowContinues = ln.tableRow !== undefined && next && next.tableRow === ln.tableRow;
		// The layout ends a paragraph wherever it cut a line at a tall glyph;
		// the piece carrying the line on is no new paragraph.
		const reach = (l) => (l.hangTop !== null && l.textWords === 0 ? [Math.min(l.rect[1], l.hangTop - 2 * l.size), l.rect[3]] : [l.rect[1], l.rect[3]]);
		const lineContinues = next && next.inline && next.col === ln.col && next.rect[0] >= ln.rect[2] - ln.size
			&& Math.min(reach(next)[1], reach(ln)[1]) - Math.max(reach(next)[0], reach(ln)[0]) > -0.3 * ln.size;
		if (ln.paraEnd && !bridgeAfter && !rowContinues && !lineContinues) cur = null;
	}
	return blocks;
}

// Layout analysis breaks a paragraph wherever the geometry jumps — including
// at the foot of a column, where the sentence plainly carries on. Rejoin two
// prose blocks when the first stops mid-sentence and the second picks up in
// lower case. Requiring lower case is what keeps headings out of this.
function joinContinuations(blocks, typicalGap) {
	for (let i = blocks.length - 1; i > 0; i--) {
		const b = blocks[i], a = blocks[i - 1];
		if (a.kind !== "text") continue;
		if (a.lines[0] && b.lines[0] && a.lines[0].rot !== b.lines[0].rot) continue;
		// A table row is complete in itself, and the lead-in to a table stops
		// on a colon without the header being the rest of its sentence.
		if (a.tabular || b.tabular || a.tableRow !== undefined || b.tableRow !== undefined) continue;
		const at = a.lines.map((l) => l.text).join(" ").trim();
		const bt = (b.lines[0] || { text: "" }).text.trim();
		if (!at || !bt) continue;
		// A colon or semicolon does not end a sentence, so a block that stops on
		// one is still open; only a full stop counts as finished here.
		if (/[.!?…][\s"'”’)\]]*$/.test(at)) continue;
		// Stopping on a relation or an operator means the expression is cut in
		// half. That is what a hanging indent does to a list item — "hence
		// c5(X) =" / "12 and ..." — and the second half, being short and full
		// of symbols, is easily taken for a formula standing on its own. Prose
		// introducing a real displayed formula stops on a word, a comma or a
		// colon, never on an equals sign, so this is the one case where a
		// formula may be pulled back into the sentence before it.
		const openExpression = /[=+×÷<>≤≥≈≡∼∈∉⊂⊆→↦−–—-]\s*$/u.test(at);
		// A list item is its own thing, whatever the lead-in before it ended on.
		if ((LIST_LABEL_RE.test(bt) && !continuesInitials(at, bt)) || (b.lines[0] && b.lines[0].entryStart) || (/^\s*\[/.test(bt) && BIB_KEY_RE.test(bt) && /\.\s*$/.test(at))) continue;
		// A hanging indent is a list item's own shape: the label sits out to the
		// left and everything after it is set in under it. So a line set in
		// under a block that *opens with a list label* is the rest of that
		// item, however it reads on its own. Asking that the block be a list
		// item is what keeps a displayed formula out — a formula is also set in
		// from the margin, by an amount no different from a deep hanging
		// indent, and nothing in the geometry alone tells the two apart.
		const head = a.lines[0], tail = a.lines[a.lines.length - 1], next = b.lines[0];
		// ...and it has to be the *next* line, at ordinary leading. A formula
		// displayed under a list item is set in from the label exactly as the
		// item's own continuation is, and reads as a formula just as that does;
		// what a continuation does not have is the space above it that sets a
		// display apart from the text.
		const tight = !!(next && tail
			&& tail.rect[1] - next.rect[3] <= typicalGap + 0.6 * next.size);
		// ...and it must not be centred. A numbered contribution reads as a list
		// item — "1. Correct fixed-size chains." — and a formula displayed
		// under one sits indented, at a gap the tall glyphs of the formula
		// itself make look small. Being set about the middle of the column is
		// what a display does and a continuation never does.
		// ...and the item must have a hanging indent at all. A run-in numbered
		// paragraph — "3. Gibbs measures with spectral potentials. In Section 5
		// we replace …" — opens with a label too, but its own next line is back
		// at the margin, and what is set in under it is a displayed formula.
		const hangs = a.lines.slice(1).every((l) => l.rect[0] > head.rect[0] + 0.5 * l.size);
		const indented = !!(next && head && tail && tight && hangs
			&& LIST_LABEL_RE.test(head.text)
			// (a line already read as prose is no display, however near the
			// middle its end happens to leave it)
			// (a formula may be centred as a whole while its first line is no
			// more than the numerator of a fraction at its left end — or the
			// other way about, when a number at the margin widens the whole)
			&& (next.flow || !(isCentred(next) || (b.kind === "display" && isCentred({ col: next.col, rect: b.rect }))))
			// (nor is a numbered line, which is a display wherever it stands)
			&& b.lines.every((l) => l.eqNumFrom < 0 && l.eqNumTo < 0)
			&& next.rect[3] < tail.rect[1]
			&& next.rect[0] > head.rect[0] + 0.5 * next.size);
		// The tail of a list item is short and full of symbols and is easily
		// taken for a formula of its own. It may be pulled back into the item
		// when the item stops mid-expression or when it is set in under it —
		// which a real displayed formula, set in much further, is not.
		if (b.kind !== "text" && !openExpression && !indented) continue;
		const unfinished = openExpression || indented || /[,([{:]\s*$/u.test(at);
		if (!unfinished && !/^\p{Ll}/u.test(bt)) continue;
		a.lines.push(...b.lines);
		blocks.splice(i, 1);
	}
	return blocks;
}

// --- block text ------------------------------------------------------------

// Flatten a block's glyphs into one string, keeping a char index for every
// position so a sentence range can be turned back into rectangles. Soft
// hyphens (flagged `ignorable` by Zotero) close up; footnote markers and
// equation numbers become spaces so they neither split a sentence nor get
// highlighted as part of one.
function buildBlockText(chars, lines) {
	let text = "";
	const map = [];
	const lineStarts = [];
	const push = (s, idx) => { text += s; for (let i = 0; i < s.length; i++) map.push(idx); };
	for (let li = 0; li < lines.length; li++) {
		const ln = lines[li];
		lineStarts.push(text.length);
		const stop = ln.eqNumFrom >= 0 ? ln.eqNumFrom - 1 : ln.to;
		let lastKept = -1;
		for (let i = ln.eqNumTo >= 0 ? ln.eqNumTo + 1 : ln.from; i <= stop; i++) {
			const ch = chars[i];
			if (ch.skip) continue;               // soft hyphen at a line break
			push(ch.marker ? " " : ch.c, ch.marker ? -1 : i);
			if (!ch.marker) lastKept = i;
			if (ch.space) push(" ", -1);
		}
		if (li < lines.length - 1) {
			// No space when the line ended on a hyphen Zotero told us to drop.
			const ended = chars[ln.to];
			if (!(ended && ended.skip) && lastKept >= 0) push(" ", -1);
		}
	}
	return { text, map, lineStarts };
}

// --- sentence boundaries ---------------------------------------------------

const TERMINATOR_RE = /[.!?…]/;
// “ closes a quotation in Russian and German („Warum?“), and „ opens one; ’
// opens an elided word as well as closing a quote: "’Tis iron".
const CLOSER_RE = /[.!?…'"’”“)\]}»›]/;
const OPENER_RE = /[\p{Lu}\p{N}"“„'‘’(\[«$—–§¶•†‡]/u;
// French sets a space inside its guillemets: "d’en parler ! » Ça devait".
const SPACED_CLOSER_RE = /^[ \u00a0\u202f\u2009][»›]/;

// The alphabetic token ending just before `i`, dots included, so "w.r.t" and
// "i.e" come back whole rather than as "t" and "e".
function prevToken(text, i) {
	let j = i, out = "";
	while (j > 0) {
		const c = text[j - 1];
		if (/\p{L}/u.test(c)) { out = c + out; j--; continue; }
		if (c === "." && out && j - 1 > 0 && /\p{L}/u.test(text[j - 2])) { out = "." + out; j--; continue; }
		break;
	}
	return out;
}

// "Math. Phys. 86", "J. Funct. Anal. 120": up to three capitalised
// abbreviations and then a number, none of them a cross-reference.
function journalRun(text, at) {
	let k = at;
	for (let n = 0; n < 3; n++) {
		const m = /^\s*(\p{Lu}\p{Ll}{0,8})\.\s*/u.exec(text.slice(k, k + 16));
		if (!m || REFERENCE_WORDS.has(m[1].toLowerCase())) return false;
		k += m[0].length;
		if (/^\d/.test(text.slice(k, k + 1))) return true;
	}
	return false;
}

// Whether position `i` sits inside a bracket that opened shortly before it
// and closes shortly after, with nothing but the bracket's own text between.
function insideBrackets(text, i) {
	const pairs = { "(": ")", "[": "]" };
	let open = null;
	for (let k = i - 1, depth = 0; k >= 0 && i - k <= 80; k--) {
		const c = text[k];
		if (c === ")" || c === "]") depth++;
		else if (c === "(" || c === "[") {
			if (depth === 0) { open = c; break; }
			depth--;
		}
	}
	if (!open) return false;
	for (let k = i + 1, depth = 0; k < text.length && k - i <= 40; k++) {
		const c = text[k];
		if (c === "(" || c === "[") depth++;
		else if (c === ")" || c === "]") {
			if (depth === 0) return c === pairs[open];
			depth--;
		}
	}
	return false;
}

// Decide whether the terminator at `i` (whose closing quotes and brackets run
// to `end`) really ends a sentence. Everything here is a reason to say no; the
// last few lines are the only ways to say yes.
function isBoundary(text, i, end, math, lineStarts) {
	const ch = text[i];

	// Inside a formula: a subscript dot, a decimal, "f.g" in a diagram chase.
	// The glyph itself may come from a text font even in maths, so a period
	// flanked by formula on both sides counts as formula too.
	if (math[i] || (math[i - 1] && math[end])) return false;

	// A sentence ends and another begins with a space between them. Without
	// one this is an identifier — "math.PR", a file name, a version — however
	// much the character after it looks like the start of a sentence.
	if (end < text.length && !/\s/.test(text[end])) return false;

	let j = end;
	while (j < text.length && /\s/.test(text[j])) j++;
	const atEnd = j >= text.length;
	const next = atEnd ? "" : text[j];

	// A stop straight after another is part of one run — an ellipsis — which
	// was judged at its first stop.
	if (ch === "." && text[i - 1] === ".") return false;

	if (ch === ".") {
		// 3.14, Section 2.1, version 1.0 — a period between two digits.
		if (/\d/.test(text[i - 1] || "") && /\d/.test(text[i + 1] || "")) return false;
	}

	// A lower-case word after the period means the sentence did not stop —
	// unless it is a formula variable, as in "... is finite. f(x) denotes ...".
	if (!atEnd && /\p{Ll}/u.test(next) && !math[j]) return false;
	// "«Что он нашел?» — спросил Робин": a dash and a lower-case word after
	// a quoted question name who asked it, in the same sentence.
	if (/^[—–]\s*\p{Ll}/u.test(text.slice(j, j + 4))) return false;

	// "..." only closes a sentence when something new starts after it.
	if (ch === "…" || text.slice(i, i + 3) === "..." || text.slice(Math.max(0, i - 2), i + 1) === "...") {
		if (!atEnd && !/\p{Lu}/u.test(next)) return false;
		// "Bach, Mozart, ... Beethoven": what a sentence does not end on is a
		// comma before the gap.
		if (/[,;:]\s*$/.test(text.slice(Math.max(0, i - 4), i))) return false;
	}

	// Inside brackets that close soon after: "(1 Pet. 5:5)", "[see Ch. 3.
	// Also p. 9]" — a citation or an aside, not the end of the sentence
	// around it.
	// (An aside that is a sentence of its own, "(See Section 8.2.)", closes
	// its bracket straight after the stop, and ends there.)
	if (insideBrackets(text, i) && !/[)\]]/.test(text.slice(i + 1, end))) return false;

	if (ch === ".") {
		const tok = prevToken(text, i);
		const low = tok.toLowerCase();
		if (ABBREV_NEVER.has(low)) return false;
		const before = text.slice(Math.max(0, i - 12), i);
		if (RU_ABBREV_NEVER_RE.test(before)) return false;
		if (RU_ABBREV_MAYBE_RE.test(before) && (/^[[(\d]/.test(next) || (!atEnd && !OPENER_RE.test(next)))) return false;
		if (RU_ABBREV_NUMBER_RE.test(before) && /^\d/.test(next)) return false;
		if (RU_DATE_RE.test(before) && !atEnd) {
			const word = /^[\s"“„«]*(\p{L}+)/u.exec(text.slice(j, j + 24));
			if (!word || !RU_SENTENCE_OPENERS.has(word[1].toLowerCase())) return false;
		}
		// A short capitalised abbreviation before a number is a reference —
		// "Ps. 146:5", "Phys. 86, no. 1" — where the number is part of one:
		// followed by a colon, or by more of a citation. A stop before a bare
		// number is a stop: "He was due to Ito. 3 years later", "in May. 5
		// people came".
		if (/^\p{Lu}\p{Ll}{0,3}$/u.test(tok) && /^\d+\s*[:,;–—-]/.test(next + text.slice(j + 1, j + 8))) return false;
		// A journal's name is a run of abbreviations ending in its volume —
		// "Comm. Math. Phys. 86" — and none of them ends the sentence. A
		// cross-reference that opens one — "Fig. 7 shows" — is not such a run.
		if (journalRun(text, end)) return false;
		// A journal's initial carries its volume: "… Math. J. 55 (1987)".
		if (/^\p{Lu}$/u.test(tok) && /^\d/.test(next)) return false;
		// ...and so is a stop before a journal's initial and its volume:
		// "Duke Math. J. 55", "Astrophys. J. 714".
		if (/^\s*\p{Lu}\.\s*\d/u.test(text.slice(end, end + 12))) return false;
		if (ABBREV_MAYBE.has(low) && !atEnd && !OPENER_RE.test(next)) return false;
		// "Zhou et al. [149] is robust", "Breuleux et al. (2011) and refined":
		// a citation follows the abbreviation; a new sentence does not open
		// with a reference.
		if (ABBREV_MAYBE.has(low) && /^[[(\d]/.test(next)) return false;
		// An abbreviation for something numbered — "no. 5", "p. 12", "Jan. 5".
		if (ABBREV_NUMBER.has(low) && /^\d/.test(next)) return false;
		// A dotted acronym: "U.S. National Science Foundation", "P.O. Box 9010".
		if (/^\p{Lu}(?:\.\p{Lu})+$/u.test(tok)) return false;

		// Author initials: "J. R. R. Tolkien". A single capital is an initial
		// when another initial follows it or one precedes it — which leaves
		// "... in Appendix A. We now ..." free to end a sentence.
		// "Василий I. Наступление": a Latin capital after a Cyrillic name is a
		// numeral, and the English list of sentence openers knows no Russian.
		const numeral = /^[IVX]$/.test(tok) && /\p{Script=Cyrillic}{2,}\s+$/u.test(text.slice(Math.max(0, i - 30), i - 1));
		if (/^\p{Lu}$/u.test(tok) && !numeral) {
			if (/^\s*\p{Lu}\./u.test(text.slice(end, end + 6))) return false;
			// "…grateful to M. Gubinelli and to H. Weber": a lone initial
			// before a name. A sentence opening after "Appendix A." starts on
			// a word a sentence starts with, not on a surname.
			const word = /^\s*(\p{Lu}\p{Ll}{2,})/u.exec(text.slice(end, end + 20));
			if (word && !SENTENCE_OPENERS.has(word[1].toLowerCase())) return false;
			if (/\p{Lu}\.\s*$/u.test(text.slice(Math.max(0, i - 6), i - 1))) return false;
			// "Crandall and R. Newcomb": a single initial after a surname and
			// "and". Points named by capitals — "joins A and C. Then" — have a
			// capital, not a name, before the "and".
			if (!math[i - 1] && /\p{Lu}\p{Ll}{2,}\s+(?:and|&)\s+$/u.test(text.slice(Math.max(0, i - 40), i - 1))
				&& /^\s*\p{Lu}\p{Ll}/u.test(text.slice(end))) return false;
		}

		// "1.", "(a)", "2.3.1." or "A.1." opening a list item or a run-in
		// section heading, judged by sitting at the very start of a visual
		// line. Appendices number their sections with a letter, so a segment
		// is a letter or a small number either way. The dotted form is why the
		// window reaches past a couple of characters: in "2.3.1." the final
		// period is six characters in.
		for (const ls of lineStarts) {
			if (i < ls || i - ls > 8) continue;
			if (/^[\s([]*(?:(?:\p{L}|\d{1,3})(?:\.(?:\p{L}|\d{1,3})){0,3}|[ivxlcdm]{1,4})$/iu.test(text.slice(ls, i))) return false;
		}
	}

	if (atEnd) return true;
	if (OPENER_RE.test(next)) return true;
	if (math[j]) return true;          // the next sentence opens with a formula
	return false;
}

// Split a block into [start, end) ranges. `math[k]` says whether the glyph at
// text position k came from a formula; `lineStarts` are the text offsets where
// each visual line begins.
function splitSentences(text, math, lineStarts) {
	// A bibliography entry is one unit: it is full of initials, abbreviated
	// journal names and years, and none of those breaks are worth having.
	if (BIB_KEY_RE.test(text)) return [[0, text.length]];
	// ...and so is one numbered "47." rather than keyed, known by what a
	// reference carries and a numbered list item does not: a year and pages.
	if (/^\s*\d{1,3}\.\s/.test(text) && /\b(?:1[89]|20)\d{2}\b/.test(text)
		&& /\d+\s*[–-]\s*\d+|\bpp\.|preprint|to appear/i.test(text)) return [[0, text.length]];

	const out = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (!TERMINATOR_RE.test(text[i])) continue;
		let end = i + 1;
		for (;;) {
			while (end < text.length && CLOSER_RE.test(text[end])) end++;
			if (!SPACED_CLOSER_RE.test(text.slice(end, end + 2))) break;
			end += 2;
		}
		if (!isBoundary(text, i, end, math, lineStarts)) continue;
		out.push([start, end]);
		start = end;
		while (start < text.length && /\s/.test(text[start])) start++;
		i = end - 1;
	}
	if (start < text.length && /\S/.test(text.slice(start))) out.push([start, text.length]);
	if (!out.length) return [[0, text.length]];
	// A caption's label — "Fig. 3.", "Table 2." — is not a sentence of its
	// own: it reads with the sentence it labels.
	for (let k = out.length - 2; k >= 0; k--) {
		if (CAPTION_LABEL_RE.test(text.slice(out[k][0], out[k][1]))) out.splice(k, 2, [out[k][0], out[k + 1][1]]);
	}
	return mergeTiny(text, out);
}

const CAPTION_LABEL_RE = /^\s*(?:fig(?:ure)?s?|tab(?:le)?|scheme|chart|plate|algorithm|listing|box|exhibit|рис(?:унок)?|табл(?:ица)?)\.?\s*(?:[a-z]{0,2}\d+(?:[.-]\d+)*[a-z]?|[ivxlc]+)[.:]\s*$/iu;

// A fragment with nothing to read in it — a stray ")." left by a bad guess
// upstream — belongs to its neighbour rather than being a stop of its own.
// Digits count as something to read: a section number like "1.2." holds no
// letters at all, and swallowing it into the sentence above would drag the
// highlight onto the heading below.
const contentLength = (s) => (s.match(/[\p{L}\p{N}]/gu) || []).length;

// "1.", "(2)", "iii." — an enumeration's label and nothing else.
const LABEL_ONLY_RE = /^\s*[([]?\s*(?:\d{1,3}|[ivxlcdm]{1,5}|\p{L})\s*[).\]]\s*$/iu;

function mergeTiny(text, ranges) {
	const out = [];
	for (const r of ranges) {
		const scrap = text.slice(r[0], r[1]);
		// A label is the head of what follows it, not the tail of what came
		// before: "We prove three things. 1. The map is open." reads as two
		// sentences and a numbered one, never as "things. 1.".
		if (LABEL_ONLY_RE.test(scrap)) { out.push(r); continue; }
		if (contentLength(scrap) < 2 && out.length) out[out.length - 1][1] = r[1];
		else out.push(r);
	}
	// A label keeps the piece after it; alone at the end it joins the piece
	// before it, there being nothing else to join.
	for (let k = out.length - 1; k >= 0; k--) {
		if (!LABEL_ONLY_RE.test(text.slice(out[k][0], out[k][1]))) continue;
		if (k + 1 < out.length) { out[k + 1][0] = out[k][0]; out.splice(k, 1); }
		else if (k > 0) { out[k - 1][1] = out[k][1]; out.splice(k, 1); }
	}
	// A leading scrap has no predecessor to join, so it leads the next piece.
	if (out.length > 1 && contentLength(text.slice(out[0][0], out[0][1])) < 2) {
		out[1][0] = out[0][0];
		out.shift();
	}
	return out;
}

// --- rectangles ------------------------------------------------------------

// Turn a run of char indices into the boxes to paint. A new box starts at a
// line break and at any wide horizontal gap, so a sentence never paints over
// the blank channel before an equation number or across a column gutter.
function rectsForChars(chars, idx) {
	const out = [];
	let run = null;
	const flush = () => { if (run) out.push(run.rect); run = null; };
	for (let k = 0; k < idx.length; k++) {
		const i = idx[k];
		const ch = chars[i];
		if (!ch || ch.skip || /^\s+$/.test(ch.c)) continue;
		if (ch.irect[2] - ch.irect[0] <= 0 && run) continue;   // a combining mark
		if (run && i === run.last) continue;   // same glyph reached twice
		if (run) {
			const prev = chars[run.last];
			const gap = ch.rect[0] - prev.rect[2];
			// A footnote marker is left out of the text but not out of the
			// line: stepping over one must not put a hole in the highlight.
			let skipped = true;
			for (let j = run.last + 1; j < i; j++) {
				const between = chars[j];
				if (!(between.marker || between.skip || /^\s*$/.test(between.c))) { skipped = false; break; }
			}
			// The line ended if the layout said so, or if any glyph stepped over
			// said so: a line broken at a hyphen carries the flag on the hyphen,
			// which is dropped from the text.
			let ended = prev.lineEnd;
			for (let j = run.last + 1; j < i && !ended; j++) if (chars[j].lineEnd) ended = true;
			// ...and a step to another band is a new line whatever the flags
			// say: the bottom of one column to the top of the next.
			// A hanging glyph's baseline is wherever TeX hung it from, not the line's.
			const step = hangsBelowBaseline(ch) || hangsBelowBaseline(prev) ? 0 : Math.abs(ch.baseline - prev.baseline);
			const broke = ended || i <= run.last || !skipped || ch.rot !== prev.rot
				|| (ch.rot === 0 && step > 0.6 * Math.max(prev.size, ch.size, 4))
				// A gulf between cells breaks a line; less does not. A glyph
				// that maps to no character at all — `≍` in "N_n ≍ n⁹" — leaves a
				// hole wider than a word space in the middle of a sentence.
				|| gap > 2.5 * Math.max(prev.size, ch.size, 4) || gap < -prev.size;
			if (broke) flush();
		}
		if (!run) run = { rect: [ch.irect[0], ch.irect[1], ch.irect[2], ch.irect[3]], last: i };
		else {
			const r = run.rect, s = ch.irect;
			r[0] = Math.min(r[0], s[0]); r[1] = Math.min(r[1], s[1]);
			r[2] = Math.max(r[2], s[2]); r[3] = Math.max(r[3], s[3]);
			run.last = i;
		}
	}
	flush();
	return out;
}

// Which column a unit sits in. A unit that starts just outside every tightened
// column — a hanging indent, a bullet — takes the nearest one rather than
// sorting to the front of the page.
function colIndexFor(left, cols) {
	for (let i = 0; i < cols.length; i++) {
		if (left >= cols[i].left - 1 && left <= cols[i].right + 1) return i;
	}
	let best = 0, bestDist = Infinity;
	for (let i = 0; i < cols.length; i++) {
		const d = Math.min(Math.abs(left - cols[i].left), Math.abs(left - cols[i].right));
		if (d < bestDist) { bestDist = d; best = i; }
	}
	return best;
}

// --- one page, start to finish --------------------------------------------

// The whole pipeline, kept free of Zotero so test.js can drive it directly.
// Every granularity is derived from the same block text and the same index
// map, so a word, a line, a sentence and a paragraph all agree about what
// counts as text — the equation number that was dropped for one is dropped for
// all of them. Computing the four together costs a fraction of a millisecond
// and means switching granularity never re-reads the page.
const GRANULARITIES = ["word", "line", "sentence", "paragraph"];

// The single rectangle a displayed formula occupies. Maths is set in two
// dimensions — a fraction draws its numerator then moves back and down for the
// denominator, a summation hangs its limits above and below — so following the
// glyphs produces a ragged row of boxes with holes between them. One area is
// both what the formula is and the only shape that cannot come out ragged.
// How far a formula's band reaches up and down. It covers everything standing
// on the row — including the pieces of a brace, which carry no text but plainly
// belong to the formula — and then stops short of the lines above and below.
// A tall formula's box genuinely overlaps its neighbours' boxes, because a
// fraction reaches into the white space above the line; what it must not do is
// cover their glyphs.
function displayBand(block, lines) {
	let bottom = block.rect[1], top = block.rect[3];
	// A brace reaches past the row on both sides — that is what makes it a
	// brace — so a piece counts as standing on the row if it comes within a
	// line of it. Taking one in extends the reach, which can bring the next
	// one in, so this repeats until nothing more is found.
	const reach = block.size || 10;
	const members = new Set(block.lines);
	for (let pass = 0; pass < 8; pass++) {
		let grew = false;
		for (const line of lines) {
			if (!line.blank || line.col !== block.col) continue;
			if (line.rect[2] < block.rect[0] || line.rect[0] > block.rect[2]) continue;
			if (line.rect[1] > top + reach || line.rect[3] < bottom - reach) continue;
			members.add(line);
			if (line.rect[1] < bottom) { bottom = line.rect[1]; grew = true; }
			if (line.rect[3] > top) { top = line.rect[3]; grew = true; }
		}
		if (!grew) break;
	}
	// A big delimiter or operator is centred on the maths axis, a quarter of an
	// em above the baseline of the row it encloses — which is what gives back
	// the ink its box leaves out (see hangsBelowBaseline): it reaches as far
	// below the axis as its top stands above it. Its top is exact, with none of
	// the room a letter's box keeps above the letter, so it is given some.
	//
	// Each glyph is centred on the axis of its own row: a formula set over two
	// rows has two axes, and measuring a brace on the top row against the
	// bottom row's axis stretches it into the text below. The row is the line
	// of the formula whose axis the glyph's top stands a little above — no
	// more than a couple of ems, which is as tall as a single glyph gets.
	//
	// Which lines are neighbours is settled before the band is stretched, so
	// that a stretch too far cannot make the line it lands on look like part
	// of the formula.
	const core = [bottom, top];
	for (const line of members) {
		if (line.hangTop === null) continue;
		let row = null;
		for (const other of block.lines) {
			if (!other.standingGlyphs) continue;
			const rise = line.hangTop - (other.standingBaseline + 0.25 * other.size);
			if (rise <= 0 || rise > 2 * other.size) continue;
			if (!row || other.standingGlyphs > row.standingGlyphs) row = other;
		}
		if (!row) continue;
		const axis = row.standingBaseline + 0.25 * row.size;
		top = Math.max(top, line.hangTop + 0.12 * row.size);
		bottom = Math.min(bottom, 2 * axis - line.hangTop);
	}
	for (const line of lines) {
		if (line.blank || line.furniture || line.col !== block.col) continue;
		if (block.lines.includes(line)) continue;
		// A line whose middle falls inside the row is standing *on* it — an
		// equation number, the full stop after a fraction — and is no
		// neighbour to stop short of. Judging by the middle rather than the
		// edges matters at both ends: a tall formula overlaps the box of the
		// line above it, and a line level with the formula overlaps the
		// formula's own numerator and denominator.
		const middle = (line.rect[1] + line.rect[3]) / 2;
		if (middle >= core[0] && middle <= core[1]) continue;
		if (middle > core[1]) top = Math.min(top, line.rect[1]);
		else bottom = Math.max(bottom, line.rect[3]);
	}
	// Formula lines hemmed in by pieces of another formula can be clamped down
	// to nothing — a highlight one hairline tall. Its own glyphs are a better
	// answer than that.
	const own = block.rect[3] - block.rect[1];
	if (top - bottom < 0.6 * own) return [block.rect[1], block.rect[3]];
	return [bottom, top];
}

function boundingArea(chars, idx, col, band) {
	let box = null;
	for (const i of idx) {
		const ch = chars[i];
		if (!ch || ch.skip || !ch.c.trim()) continue;
		const r = ch.irect;
		if (!box) box = [r[0], r[1], r[2], r[3]];
		else {
			box[0] = Math.min(box[0], r[0]); box[1] = Math.min(box[1], r[1]);
			box[2] = Math.max(box[2], r[2]); box[3] = Math.max(box[3], r[3]);
		}
	}
	if (!box) return [];
	// A displayed formula is marked across the full width of the text rather
	// than hugging its glyphs. A formula's outline is ragged — limits under a
	// summation sign, a fraction wider than the line it sits on — and a band
	// that traces it reads as a shape rather than a mark on the page.
	if (col) { box[0] = col.left; box[2] = col.right; }
	if (band) { box[1] = band[0]; box[3] = band[1]; }
	return [box];
}

// Fold away boxes that sit on top of one another. Inline maths is set in two
// dimensions just as displayed maths is — a fraction in the middle of a
// sentence hands back a box for the numerator and an identical one for the
// denominator — and one box is both cheaper and, since a group is composited
// once, exactly as correct. Boxes on one line share a band exactly, so they
// only ever have to be compared along x, and a real gap (the channel before an
// equation number) is far too wide to be closed by this.
function mergeBoxes(rects) {
	if (rects.length < 2) return rects;
	// Boxes are gathered into visual rows by how much they overlap vertically,
	// not by an exact match on their extent. An exponent arrives as its own
	// piece with its own raised extent, and leaving it on its own band draws a
	// box higher than the rest of the line — a step in the middle of an
	// otherwise flat highlight. Two consecutive lines of prose barely overlap,
	// so they stay the separate rows they are.
	const rows = [];
	for (const r of rects) {
		const height = r[3] - r[1];
		let row = null;
		for (const candidate of rows) {
			const overlap = Math.min(candidate.band[1], r[3]) - Math.max(candidate.band[0], r[1]);
			if (overlap >= 0.5 * Math.min(height, candidate.band[1] - candidate.band[0])) {
				row = candidate;
				break;
			}
		}
		if (!row) { row = { band: [r[1], r[3]], items: [] }; rows.push(row); }
		else {
			row.band[0] = Math.min(row.band[0], r[1]);
			row.band[1] = Math.max(row.band[1], r[3]);
		}
		row.items.push(r);
	}

	const out = [];
	for (const row of rows) {
		row.items.sort((p, q) => p[0] - q[0]);
		let cur = null;
		for (const r of row.items) {
			if (cur && r[0] <= cur[2]) { cur[2] = Math.max(cur[2], r[2]); continue; }
			if (cur) out.push(cur);
			cur = [r[0], row.band[0], r[2], row.band[1]];
		}
		if (cur) out.push(cur);
	}
	return out;
}

function rangeToUnit(chars, text, map, a, b, kind, wholeArea, col, band) {
	// One glyph can stand behind several characters: Zotero normalises the
	// "ffi" ligature to a three-character string but keeps it as a single
	// glyph with a single rect. Those characters all map to the same index,
	// and it must only be counted once — a box per character would stack three
	// of them on one glyph, and a multiply blend paints that darker than the
	// rest of the line.
	const idx = [];
	for (let k = a; k < b; k++) {
		const i = map[k];
		if (i >= 0 && i !== idx[idx.length - 1]) idx.push(i);
	}
	if (!idx.length) return null;
	const rects = mergeBoxes(wholeArea ? boundingArea(chars, idx, col, band) : rectsForChars(chars, idx));
	if (!rects.length) return null;
	// The unit's own line height. Padding is measured against this rather than
	// the box, because a displayed formula's box spans every row it occupies
	// and would otherwise be padded by a multiple of its whole height.
	// The size of the type, not the height of the line's band. A line carrying
	// a fraction has a band three times its type size, and room measured
	// against that swallows the line above.
	const sizes = [];
	for (const i of idx) {
		const ch = chars[i];
		if (ch && !ch.skip && ch.c.trim()) sizes.push(ch.size);
	}
	return {
		kind,
		em: percentile(sizes, 0.75) || (rects[0][3] - rects[0][1]) || 1,
		text: text.slice(a, b).trim(),
		rects,
		top: maxBy(rects, (r) => r[3]),
		left: minBy(rects, (r) => r[0]),
	};
}

function lineRanges(text, lineStarts) {
	const out = [];
	for (let i = 0; i < lineStarts.length; i++) {
		const a = lineStarts[i];
		const b = i + 1 < lineStarts.length ? lineStarts[i + 1] : text.length;
		if (/\S/.test(text.slice(a, b))) out.push([a, b]);
	}
	return out;
}

function wordRanges(text) {
	const out = [];
	const re = /\S+/gu;
	let m;
	while ((m = re.exec(text)) !== null) out.push([m.index, m.index + m[0].length]);
	return out;
}

// Everything from raw glyphs to classified lines. Shared with the diagnostics
// dump, so what a report describes is exactly what the segmentation saw.
function analysePage(rawChars, viewBox, opts = {}) {
	const chars = materialize(rawChars);
	// Counted before charsToLines stitches fragments together, so a report can
	// show how badly the layout cut the page up in the first place.
	let fragments = 0;
	for (const ch of chars) if (ch.lineEnd) fragments++;
	const lines = chars.length ? charsToLines(chars) : [];
	if (!lines.length) return { chars, lines, cols: [], fragments };

	const cols = detectColumns(lines, viewBox);
	assignColumns(lines, cols);
	markFurniture(lines, viewBox);
	markEquationNumbers(lines);      // before classifying: a label scores a line
	for (const ln of lines) {
		if (!ln.furniture) ln.kind = classifyLine(ln);
	}
	const unmeasured = classifyByFlow(lines, cols);
	if (unmeasured.length) {
		promoteSetOffFormulas(unmeasured, typicalLineGap(unmeasured));
		keepRunningLines(unmeasured);
	}
	markContentsEntries(lines);
	// Tables before formulas are grown: a cell that is off the flow and set
	// beside a formula cell would otherwise be taken into the formula.
	detectTables(lines, cols);
	absorbBraceRows(lines);
	absorbDisplayRows(lines);
	return { chars, lines, cols, fragments };
}

// A plain-text account of how a page was read: what each line was taken for,
// and the numbers and font names behind that. Every wrong call so far has come
// down to one of these, and guessing at them from a screenshot has cost more
// than one round of being wrong.
function describePage(rawChars, viewBox, opts = {}) {
	const { chars, lines, cols, fragments } = analysePage(rawChars, viewBox, opts);
	const out = [
		`viewBox ${viewBox.map((n) => Math.round(n)).join(" ")}   mergeDisplay ${!!opts.mergeDisplay}`,
		`fragments ${fragments} -> lines ${lines.length}`,
		`columns ${cols.map((c) => `${Math.round(c.left)}..${Math.round(c.right)}` + (cols.length > 1 ? ` y ${Math.round(c.bottom)}..${Math.round(c.top)}` : "")).join("   ") || "(none)"}`,
		"",
		"--- lines ---",
	];
	for (const ln of lines) {
		const fonts = new Map();
		for (let i = ln.from; i <= ln.to; i++) {
			const font = chars[i].font || "(unnamed)";
			fonts.set(font, (fonts.get(font) || 0) + 1);
		}
		const top = [...fonts].sort((a, b) => b[1] - a[1]).slice(0, 3)
			.map(([font, n]) => `${font}(${n})`).join(" ");
		out.push(
			`${(ln.furniture ? "dropped" : ln.kind).padEnd(8)}`
			+ ` x ${Math.round(ln.rect[0])}..${Math.round(ln.rect[2])}`
			+ ` y ${Math.round(ln.rect[1])}..${Math.round(ln.rect[3])}`
			+ ` size ${ln.size.toFixed(1)} math ${ln.mathFrac.toFixed(2)} var ${ln.variableFrac.toFixed(2)}`
			+ ` words ${ln.textWords} rel ${ln.hasRelation ? "y" : "n"} eqnum ${ln.eqNumFrom >= 0 ? "y" : ln.eqNumTo >= 0 ? "left" : "n"}`
			+ ` para ${ln.paraEnd ? "y" : "n"}`
			+ (ln.hangTop !== null ? ` hang ${Math.round(ln.hangTop)}` : "")
			+ (ln.tableRow !== undefined ? ` row ${ln.tableRow}` : ln.tabular ? " tabular" : "")
			+ (ln.flow ? " flow" : ln.inline ? " inline" : ""),
			`         fonts ${top}`,
			`         text  ${JSON.stringify(ln.text.slice(0, 90))}`,
		);
	}

	// What all that turned into, which is the half a screenshot does show —
	// having both in one place is what makes a report worth pasting.
	out.push("", "--- units (sentence) ---");
	for (const unit of segmentPage(rawChars, viewBox, { ...opts, only: "sentence" }).sentence) {
		// The boxes as well as the text: where a highlight is drawn is half of
		// what can go wrong, and it cannot be read off the lines above.
		const boxes = unit.rects
			.map((r) => `[${r.map((n) => Math.round(n)).join(",")}]`)
			.join(" ");
		out.push(
			`${unit.kind.padEnd(8)} em ${unit.em.toFixed(1)}  ${JSON.stringify(unit.text.slice(0, 92))}`,
			`         ${boxes}`,
		);
	}
	return out.join("\n");
}

// `opts.only` names the one step size wanted. The reader only ever keeps the
// units it is stepping by, and building all four — every word boxed on the
// page, then thrown away — is most of the work past the analysis itself.
function segmentPage(rawChars, viewBox, opts = {}) {
	const out = { word: [], line: [], sentence: [], paragraph: [] };
	const wanted = opts.only && GRANULARITIES.includes(opts.only) ? [opts.only] : GRANULARITIES;
	const { chars, lines, cols } = analysePage(rawChars, viewBox, opts);
	if (!lines.length) return out;

	const gap = typicalLineGap(lines);
	const blocks = joinContinuations(linesToBlocks(lines, gap, !!opts.mergeDisplay), gap);
	for (const block of blocks) {
		const { text, map, lineStarts } = buildBlockText(chars, block.lines);
		const lineOf = new Map();
		for (const ln of block.lines) for (let i = ln.from; i <= ln.to; i++) lineOf.set(i, ln);
		if (!/\p{L}|\p{N}/u.test(text)) continue;
		const math = map.map((i) => i >= 0 && chars[i].math);
		// A formula and a table row are each one thing to read, and the full
		// stops in them are not the ends of sentences: a contents entry's dot
		// leader is a row of them, and splitting there hands its page number
		// to the entry below.
		const whole = block.kind === "display" || block.tabular || block.tableRow !== undefined;
		const ranges = {
			word: () => wordRanges(text),
			line: () => lineRanges(text, lineStarts),
			sentence: () => (whole ? [[0, text.length]] : splitSentences(text, math, lineStarts)),
			paragraph: () => [[0, text.length]],
		};
		// The same for every step size: where the block sits and how tall a
		// formula's band is.
		const oneThing = block.kind === "display" || block.tableRow !== undefined || block.tabular;
		// Only a formula is widened to the measure; a table row keeps to the
		// row it occupies.
		// A table row found as part of a table is marked across the table.
		const tableBox = block.tableRow !== undefined && block.lines[0] && block.lines[0].tableBox;
		const measure = block.kind === "display" ? (block.lines[0] && block.lines[0].col)
			: tableBox ? { left: tableBox[0], right: tableBox[2] } : null;
		const band = block.kind === "display" ? displayBand(block, lines) : tableBox ? [tableBox[1], tableBox[3]] : null;
		for (const g of wanted) {
			// A displayed formula and a row of table cells are both read as one
			// thing, so both are highlighted as the one area they occupy — a
			// box per cell leaves the row in pieces with the column gaps cut
			// out of it. Stepping word by word still wants the tokens boxed
			// individually, and at line size a cell is a line of its own.
			const wholeArea = oneThing && g !== "word" && g !== "line";
			for (const [a, b] of ranges[g]()) {
				const unit = rangeToUnit(chars, text, map, a, b, block.kind, wholeArea, measure, band);
				if (!unit) continue;
				// Asked for when a phrase is being cut out of the unit: where
				// its words are, and how to draw any run of them. The glyphs
				// stay with the closure, so this is never cached.
				if (opts.words) {
					unit.words = wordRanges(text.slice(a, b)).map(([x, y]) => [a + x, a + y]);
					unit.cut = (x, y) => rangeToUnit(chars, text, map, x, y, block.kind, false, measure, band);
				}
				// Reading order is by region, and regions can share an x range — the
				// left column above a figure and the left column below it. The
				// region is the one the unit starts in, not its block's: where a
				// sentence carries on from the foot of one column to the top of
				// the next the layout puts no paragraph break, and a block can
				// run through two whole columns (#2). Within its region a unit
				// goes by the part of it that is there — a sentence starting at
				// the foot of a column sorts at the foot, not at the top of the
				// column it ends in.
				let first = null;
				for (let k = a; k < b && !first; k++) if (map[k] >= 0) first = lineOf.get(map[k]) || null;
				const home = (first && first.col) || (block.lines[0] && block.lines[0].col);
				const region = cols.indexOf(home);
				if (region >= 0) {
					unit.col = region;
					const own = unit.rects.filter((r) => (r[0] + r[2]) / 2 >= home.left && (r[0] + r[2]) / 2 <= home.right
						&& (r[1] + r[3]) / 2 >= home.bottom && (r[1] + r[3]) / 2 <= home.top);
					if (own.length) unit.order = maxBy(own, (r) => r[3]);
				}
				out[g].push(unit);
			}
		}
	}
	// Reading order: down a column, then on to the next one.
	for (const g of wanted) {
		for (const u of out[g]) if (u.col === undefined) u.col = colIndexFor(u.left, cols);
		out[g].sort((u, v) => (u.col - v.col) || ((v.order ?? v.top) - (u.order ?? u.top)));
		for (const u of out[g]) delete u.order;
	}
	return out;
}

// --- reader plumbing -------------------------------------------------------

// Everything below this line talks to Zotero.

const Cu = typeof Components !== "undefined" ? Components.utils : null;

// reader -> live state. Keyed by the reader object so two tabs stay independent.
const sessions = new Map();
// itemID -> Map(pageIndex -> units). A PDF's text never changes, so a page
// analysed once stays analysed for the session.
const pageCache = new Map();
const CACHE_PAGES = 60;   // pages, per document and per step size
const CACHE_WORD_PAGES = 15;  // a page's words outnumber its sentences twenty to one
const CACHE_DOCS = 4;     // documents whose analysis is kept at all

const pageLimit = () => (granularity() === "word" ? CACHE_WORD_PAGES : CACHE_PAGES);

let onRenderToolbar;  // kept so shutdown can unregister it
let prefPane;

function viewerOf(reader) {
	const win = reader && reader._internalReader && reader._internalReader._primaryView
		&& reader._internalReader._primaryView._iframeWindow;
	const app = win && win.PDFViewerApplication;
	if (!app || !app.pdfDocument) return null;
	return { win, app, doc: win.document, pdf: app.pdfDocument, viewer: app.pdfViewer };
}

// pdf.js builds a page view for every page as soon as the document loads, so
// this resolves even for pages that have never been scrolled into sight. Xrays
// are waived because all we read off the viewport are numbers.
function pageViewOf(v, pageIndex) {
	try {
		const pv = Cu.waiveXrays(v.viewer.getPageView(pageIndex));
		if (!pv || !pv.div || !pv.viewport) return null;
		return pv;
	} catch (e) {
		return null;
	}
}

// Looked up rather than held. A session that kept a reference to its map would
// go on using it after the analysis was invalidated — the map would still be
// there, just no longer the one `pageCache` hands out — so a setting that
// changes how pages are read would appear to do nothing on every page already
// visited.
function cacheFor(reader) {
	const key = reader && reader.itemID;
	if (key == null) return new Map();       // odd reader shape: don't share a key
	let m = pageCache.get(key);
	if (m) {
		pageCache.delete(key);               // re-insert: Map order is the LRU order
	} else {
		m = new Map();
	}
	pageCache.set(key, m);
	// Pages are capped per document, but a reading session opens many
	// documents, and without this the analysis of every one of them is held
	// for as long as Zotero runs.
	while (pageCache.size > CACHE_DOCS) pageCache.delete(pageCache.keys().next().value);
	return m;
}

const cacheOf = (session) => cacheFor(session.reader);

// Analyse one page, or hand back the analysis we already have. A page being
// fetched is remembered as a promise, so a prefetch and a keypress that want
// the same page share one trip to the worker instead of racing for it.
// Keyed by step size as well as page. Analysing a page works out all four
// sizes in one pass, but keeping all four costs about ten times what keeping
// one does — a page's words outnumber its sentences twenty to one — and the
// step size is changed rarely. So only the size in use is kept; changing it
// costs one re-read of each page revisited.
const cacheKey = (pageIndex) => `${pageIndex}:${granularity()}`;
const sizeOfKey = (key) => String(key).slice(String(key).indexOf(":") + 1);

function unitsAt(session, pageIndex) {
	const key = cacheKey(pageIndex);
	const cached = cacheOf(session).get(key);
	if (cached) return Promise.resolve(cached);
	let pending = session.inflight.get(key);
	if (!pending) {
		pending = computeUnits(session, pageIndex, key);
		session.inflight.set(key, pending);
		const done = () => { if (session.inflight.get(key) === pending) session.inflight.delete(key); };
		pending.then(done, done);
	}
	return pending;
}

async function computeUnits(session, pageIndex, key) {
	const v = viewerOf(session.reader);
	if (!v) return [];
	let units = [];
	try {
		const data = Cu.waiveXrays(await v.pdf.getPageData(Cu.cloneInto({ pageIndex }, v.win)));
		if (data && data.chars) {
			// The size asked for when the page was queued, not the one in force
			// when the worker answered: the two differ when the reader changes
			// it mid-flight, and the answer is filed under the former.
			const g = sizeOfKey(key);
			const all = segmentPage(data.chars, data.viewBox || [0, 0, 612, 792], { mergeDisplay: !!pref("mergeDisplay"), only: g });
			units = all[g] || all.sentence || [];
		}
	} catch (e) {
		Zotero.debug(`Sentence Focus: page ${pageIndex + 1} unreadable - ` + e);
	}
	const cache = cacheOf(session);
	cache.set(key, units);
	// Map iterates in insertion order, so the oldest page goes first.
	while (cache.size > pageLimit()) cache.delete(cache.keys().next().value);
	return units;
}

// A page's units read again with their words, for cutting a phrase out of
// one. The glyphs come back with them, so only the page being trimmed is kept,
// and only beside the units it was asked for; segmentation is deterministic,
// so the two lists line up unit for unit.
async function detailedUnits(session, units) {
	const kept = session.trimSource;
	if (kept && kept.units === units) return kept.detailed;
	const v = viewerOf(session.reader);
	if (!v) return null;
	const key = cacheKey(session.pageIndex);
	const g = sizeOfKey(key);
	let detailed = null;
	try {
		const data = Cu.waiveXrays(await v.pdf.getPageData(Cu.cloneInto({ pageIndex: session.pageIndex }, v.win)));
		if (data && data.chars) {
			const all = segmentPage(data.chars, data.viewBox || [0, 0, 612, 792], { mergeDisplay: !!pref("mergeDisplay"), only: g, words: true });
			detailed = all[g] || null;
		}
	} catch (e) {
		Zotero.debug(`Sentence Focus: page ${session.pageIndex + 1} unreadable - ` + e);
	}
	if (!detailed || detailed.length !== units.length) return null;
	session.trimSource = { units, detailed };
	return detailed;
}

// --- painting --------------------------------------------------------------

// The wrapper deliberately has no box of its own. A positioned wrapper forms a
// stacking context, and that isolates the highlight's mix-blend-mode from the
// page canvas underneath — the blend then falls back to ordinary alpha, which
// lays a wash over the glyphs and leaves them muddy instead of leaving the ink
// alone. `display: contents` makes the boxes paint as direct children of the
// page div. Zotero draws its own annotation overlay this way for exactly the
// same reason; the page div is `position: relative`, so the boxes still
// measure against the page.
const CSS = `
.sfz-layer{display:contents}
.sfz-veil{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:3}
.sfz-veil.sfz-blend{mix-blend-mode:var(--sfz-blend)}
.sfz-dim-strip{position:fixed;background:#000;pointer-events:none;z-index:2147483646}
`;

// A highlighter darkens paper and lightens ink, so the blend has to follow the
// page rather than the OS theme: Zotero's reader recolours the PDF itself, and
// `prefers-color-scheme` inside the viewer says nothing about that. Read the
// background actually behind the glyphs instead.
//
// The page element itself is often transparent, with the white coming from a
// wrapper further out — and `rgba(0, 0, 0, 0)` read as a colour is black,
// which would pick the dark-page blend and wash every glyph out. So skip any
// fully transparent background and keep climbing; assume paper if nothing
// opaque turns up.
function pageLuminance(v, el) {
	for (let node = el, depth = 0; node && depth < 6; node = node.parentElement, depth++) {
		try {
			const bg = v.win.getComputedStyle(node).backgroundColor;
			const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?/i.exec(bg || "");
			if (!m) continue;
			if (m[4] !== undefined && Number(m[4]) === 0) continue;
			return (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255;
		} catch (e) { /* keep climbing */ }
	}
	return 1;
}

function blendFor(v, pv) {
	if (!pref("behind")) return "normal";
	return pageLuminance(v, pv.div) < 0.5 ? "screen" : "multiply";
}

// Held weakly: a strong reference to an injected <style> would keep the whole
// document of a reader the user closed an hour ago.
const injectedStyles = [];

function injectStyle(doc, id, css) {
	if (!doc || doc.getElementById(id)) return;
	const el = doc.createElement("style");
	el.id = id;
	el.textContent = css;
	(doc.head || doc.documentElement).append(el);
	if (typeof WeakRef !== "function") return;
	// The list itself is the only thing that grows with the number of readers
	// ever opened, so the spent references are swept out now and then.
	if (injectedStyles.length > 50) {
		for (let i = injectedStyles.length - 1; i >= 0; i--) {
			if (!injectedStyles[i].deref()) injectedStyles.splice(i, 1);
		}
	}
	injectedStyles.push(new WeakRef(el));
}

function dropInjectedStyles() {
	for (const ref of injectedStyles) {
		const el = ref.deref();
		if (el) { try { el.remove(); } catch (e) { /* document already gone */ } }
	}
	injectedStyles.length = 0;
}

function injectCSS(doc) {
	injectStyle(doc, "sfz-style", CSS);
}

// pdf.js already carries the page's PDF-points-to-pixels matrix. Reusing it
// and then expressing the result as a percentage of the page box means the
// highlight tracks zooming and page rotation without recomputing anything.
function toPercent(rect, vp) {
	const t = vp && vp.transform;
	if (!t || t.length < 6) return { left: 0, top: 0, width: 0, height: 0 };
	const W = vp.width || 1, H = vp.height || 1;
	const px = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
	const a = px(rect[0], rect[1]);
	const b = px(rect[2], rect[3]);
	return {
		left: Math.min(a[0], b[0]) / W * 100,
		top: Math.min(a[1], b[1]) / H * 100,
		width: Math.abs(a[0] - b[0]) / W * 100,
		height: Math.abs(a[1] - b[1]) / H * 100,
	};
}

function clearPaint(session) {
	if (session.dim) {
		try { session.dim(); } catch (e) { /* its window went with the tab */ }
		session.dim = null;
	}
	for (const el of session.painted) {
		try { el.remove(); } catch (e) { /* page already torn down */ }
	}
	session.painted = [];
}

// Dimming is a veil over the view, not a mark on a page. The sheet inside the
// page has the sentence cut out of it, but it stops where the page does, and a
// veil that leaves the next page at full brightness is not hiding anything. So
// everything around that page — the pages above and below, and the margins
// beside them — is covered by four strips fixed to the window, which follow it
// as it is scrolled.
function dimAround(session, v, pv, alpha) {
	const doc = v.doc, win = v.win;
	const strips = [];
	for (let i = 0; i < 4; i++) {
		const el = doc.createElement("div");
		el.className = "sfz-dim-strip";
		el.style.opacity = String(alpha);
		doc.body.append(el);
		strips.push(el);
	}
	const place = () => {
		const page = pv.div.getBoundingClientRect();
		const W = win.innerWidth || 0, H = win.innerHeight || 0;
		// Scrolled away from the ruler altogether: there is nothing on screen
		// for the veil to be pointing at, and covering a page being looked at
		// deliberately only makes it unreadable. It comes back on the way back.
		const away = page.bottom <= 0 || page.top >= H;
		for (const el of strips) el.style.display = away ? "none" : "";
		if (away) return;
		const top = Math.max(0, Math.min(H, page.top));
		const bottom = Math.max(0, Math.min(H, page.bottom));
		const set = (el, x, y, w, h) => {
			el.style.left = `${x}px`;
			el.style.top = `${y}px`;
			el.style.width = `${Math.max(0, w)}px`;
			el.style.height = `${Math.max(0, h)}px`;
		};
		set(strips[0], 0, 0, W, top);
		set(strips[1], 0, bottom, W, H - bottom);
		set(strips[2], 0, top, page.left, bottom - top);
		set(strips[3], page.right, top, W - page.right, bottom - top);
	};
	place();
	// The page moves under the window on every scroll; measuring once a frame
	// is enough to keep the strips on it without doing it on every event.
	let queued = false;
	const follow = () => {
		if (queued) return;
		queued = true;
		win.requestAnimationFrame(() => { queued = false; place(); });
	};
	const container = doc.getElementById("viewerContainer");
	if (container) container.addEventListener("scroll", follow, { passive: true });
	win.addEventListener("resize", follow);
	session.dim = () => {
		if (container) container.removeEventListener("scroll", follow);
		win.removeEventListener("resize", follow);
		for (const el of strips) {
			try { el.remove(); } catch (e) { /* the document went first */ }
		}
	};
}

// The step size the user is reading at. Read from the pref each time so a
// change takes effect without rebuilding anything.
function granularity() {
	const g = String(pref("granularity"));
	return GRANULARITIES.includes(g) ? g : "sentence";
}

function currentUnit(session) {
	return spanned(cacheOf(session).get(cacheKey(session.pageIndex)), session, session.pageIndex);
}

// The annotating panel can grow the ruler over several units, as Zotero's
// read-aloud popup grows a highlight: `session.span` holds the first and last
// of them, around the one the ruler was on. While it lasts the ruler's unit is
// the whole run, so the paint and the annotation both follow it. A span stays
// on its own page or section: an annotation cannot cross one.
function spanned(units, session, where) {
	const unit = units && units[session.unitIndex];
	if (!unit) return unit;
	const [start, end] = spanBounds(session, where);
	// A phrase cut out of the run (see trimRun) stands in for all of it.
	const trim = session.trim;
	if (trim && trim.units === units && trim.start === start && trim.end === end) return trim.unit;
	if (end <= start) return unit;
	return joinUnits(units.slice(start, end + 1), session.kind === "dom") || unit;
}

// The first and last unit the ruler covers: the span, or the one it is on.
function spanBounds(session, where) {
	const span = session.span, at = session.unitIndex;
	if (!span || span.where !== where || span.end <= span.start || at < span.start || at > span.end) return [at, at];
	return [span.start, span.end];
}

// Several units in a row, read and marked as one.
function joinUnits(part, dom) {
	const first = part[0], last = part[part.length - 1];
	if (!first || !last) return null;
	if (part.length === 1) return first;
	const text = part.map((u) => u.text).join(" ");
	return dom
		? { ...first, text, endNode: last.endNode, endOffset: last.endOffset, b: last.b }
		: { ...first, text, rects: part.flatMap((u) => u.rects) };
}

// What is left of a run of words once `cutStart` have been taken off the
// front and `cutEnd` off the back, gathered back into the units they came
// from: { k, a, b } for each unit still in it. Null once nothing would be.
function keptWords(words, cutStart, cutEnd) {
	const kept = words.slice(cutStart, words.length - cutEnd);
	if (!kept.length || cutStart < 0 || cutEnd < 0) return null;
	const pieces = [];
	for (const w of kept) {
		const last = pieces[pieces.length - 1];
		if (last && last.k === w.k) last.b = w.b;
		else pieces.push({ k: w.k, a: w.a, b: w.b });
	}
	return pieces;
}

// The words of a unit, as offsets into the text it was cut from. A PDF unit
// carries them only when its page was read for them (see detailedUnits).
function unitWords(unit, dom) {
	if (!unit) return [];
	if (!dom) return unit.words || [];
	if (!unit.block) return [];
	return wordRanges(unit.block.text.slice(unit.a, unit.b)).map(([x, y]) => [unit.a + x, unit.a + y]);
}

function cutUnit(unit, a, b, dom) {
	if (dom) return unit.block ? domPiece(unit.block, a, b) : null;
	return unit.cut ? unit.cut(a, b) : null;
}

// Cut a phrase out of the run of units the ruler covers, taking whole words
// off either end; `cut` is how many from each. Nothing cut, the run is itself
// again. Returns false when there is not that much to cut.
function trimRun(session, units, detailed, where, cut) {
	const dom = session.kind === "dom";
	const [start, end] = spanBounds(session, where);
	if (!cut.start && !cut.end) { session.trim = null; return true; }
	const words = [];
	for (let k = start; k <= end; k++) for (const [a, b] of unitWords(detailed[k], dom)) words.push({ k, a, b });
	const kept = keptWords(words, cut.start, cut.end);
	if (!kept) return false;
	const pieces = kept.map((p) => cutUnit(detailed[p.k], p.a, p.b, dom)).filter(Boolean);
	const unit = joinUnits(pieces, dom);
	if (!unit) return false;
	session.trim = { units, start, end, cutStart: cut.start, cutEnd: cut.end, unit };
	return true;
}

// Zotero's rule for ⌘← and ⌘→: grow away from where it started, and going the
// other way first takes back what was added on that side.
function growSpan(span, direction, count) {
	let { base, start, end } = span;
	if (direction < 0) {
		if (end > base) end--;
		else if (start > 0) start--;
		else return null;
	} else if (start < base) start++;
	else if (end < count - 1) end++;
	else return null;
	return { ...span, base, start, end };
}

const SVG_NS = "http://www.w3.org/2000/svg";

// The highlight styles, in one place: the reader menu builds its chips from
// this list, and test.js checks the preferences pane offers the same set.
const STYLES = [
	["tint", "Tint", "A flat wash with square edges."],
	["rounded", "Rounded", "The same wash, with the corners taken off."],
	["soft", "Soft", "Feathered edges that fade out instead of stopping."],
	["marker", "Marker", "A chisel-tip stroke: slanted ends and a soft edge."],
	["underline", "Underline", "A rule under each line; nothing covers the text."],
	["dim", "Dim rest", "Veils everything else in the view instead of marking the unit."],
];
const STYLE_NAMES = new Set(STYLES.map(([value]) => value));

function styleName() {
	const name = String(pref("style"));
	return STYLE_NAMES.has(name) ? name : DEFAULTS.style;
}

// How the ruler is drawn: the settings, unless the annotating panel is open
// on it, in which case it is drawn as the mark will be — the chosen colour, as
// a wash or an underline — so the result is seen before it is made, the way
// Zotero's read-aloud popup shows it.
const PREVIEW_STRENGTH = 0.45;
function lookOf(session) {
	const preview = session && session.preview;
	if (preview) {
		return {
			style: preview.type === "underline" ? "underline" : "tint",
			color: solidColor(preview.color),
			strength: PREVIEW_STRENGTH,
		};
	}
	return settingsLook();
}

function settingsLook() {
	return {
		style: styleName(),
		color: solidColor(String(pref("color"))),
		strength: Math.min(0.95, Math.max(0.05, (Number(pref("opacity")) || DEFAULTS.opacity) / 100)),
	};
}

// Every look the ruler is drawn in, underneath first. A preview is a mark on
// the unit and says nothing about the rest of the page, so a veil the reader
// chose stays down under it: lifting it for as long as the panel is open
// makes the whole page flash on and off around every annotation.
function looksOf(session) {
	const look = lookOf(session);
	if (look.style === "dim" || !(session && session.preview) || styleName() !== "dim") return [look];
	return [settingsLook(), look];
}

let idSeq = 0;
const uniqueId = (prefix) => `${prefix}-${++idSeq}`;

// The drawing units are square: x runs 0..100 across the page and y runs
// 0..100*aspect down it. A corner radius, a blur and a slant are then the same
// size in both directions — with a viewBox of 0 0 100 100 on a taller-than-wide
// page they would all come out visibly squashed. Proportions do not change with
// zoom, so expressing everything this way still scales for free.
function pageAspect(pv) {
	const width = pv.viewport.width || 0;
	const height = pv.viewport.height || 0;
	const aspect = height / width;
	return (isFinite(aspect) && aspect > 0) ? aspect : 1.294;   // US Letter
}

function toUserBox(rect, vp, aspect) {
	const p = toPercent(rect, vp);
	return { x: p.left, y: p.top * aspect, w: p.width, h: p.height * aspect };
}

// Room around the marked text, measured in line heights so it grows with the
// type rather than with the page. A displayed formula gets a good deal more of
// it sideways: it is set off from the prose by blank space to begin with, and a
// box drawn tight against the outermost glyph reads as a clamp rather than a
// highlight.
const PADDING = {
	text: { x: 0.20, y: 0.06 },
	display: { x: 0.60, y: 0.08 },
};

function padBoxes(boxes, em, isDisplay, scale) {
	const pad = isDisplay ? PADDING.display : PADDING.text;
	const x = em * pad.x * scale;
	const y = em * pad.y * scale;
	return boxes.map((b) => ({ x: b.x - x, y: b.y - y, w: b.w + 2 * x, h: b.h + 2 * y }));
}

// Every box of a unit is drawn into ONE <svg>, filled opaque, and the strength
// and blend are applied to that group as a whole. This is what makes a unit a
// single wash of colour: maths is set in two dimensions, so a sentence
// containing a fraction hands over boxes that sit on top of one another, and
// boxes composited one at a time would darken wherever they overlap — a
// stronger patch on exactly the glyph the reader is trying to look at. Drawn
// as a group, overlapping boxes of the same opaque colour are idempotent.
// A session goes on being referred to by whatever it queued before it was
// stopped: a page still being analysed, a move waiting its turn. None of it
// may touch the page afterwards.
const live = (session) => !!session && sessions.get(session.reader) === session;

function paint(session, scroll, insist) {
	if (!live(session)) return;
	clearPaint(session);
	const v = viewerOf(session.reader);
	if (!v) { stopSession(session.reader); return; }   // tab closed under us
	const unit = currentUnit(session);
	if (!unit) return;
	const pv = pageViewOf(v, session.pageIndex);
	if (!pv) return;
	injectCSS(v.doc);

	const aspect = pageAspect(pv);
	const raw = unit.rects.map((r) => toUserBox(r, pv.viewport, aspect));
	// The page matrix is a rotation and a uniform scale, so one box's diagonal
	// against its own diagonal in points converts the unit's line height into
	// drawing units whatever the page rotation is.
	const first = unit.rects[0];
	const pointsDiagonal = Math.hypot(first[2] - first[0], first[3] - first[1]) || 1;
	const em = (unit.em || 1) * (Math.hypot(raw[0].w, raw[0].h) / pointsDiagonal);
	const scale = Math.max(0, Number(pref("padding")) || 0) / 100;
	const boxes = padBoxes(raw, em, unit.kind === "display", scale);

	for (const { style, strength, color } of looksOf(session)) {
		// A rule two pixels tall carries far less colour than a wash over a
		// whole line, so the same setting has to push it harder to read as the
		// same weight on the page.
		const alpha = style === "underline" ? Math.min(0.95, strength * 1.7) : strength;
		const svg = v.doc.createElementNS(SVG_NS, "svg");
		svg.setAttribute("class", "sfz-veil" + (style === "dim" ? "" : " sfz-blend"));
		svg.setAttribute("viewBox", `0 0 100 ${100 * aspect}`);
		svg.setAttribute("preserveAspectRatio", "none");
		svg.style.opacity = String(alpha);
		if (style !== "dim") svg.style.setProperty("--sfz-blend", blendFor(v, pv));
		drawHighlight(v.doc, svg, style, boxes, color, 100 * aspect);

		// The wrapper exists only so one remove() clears the whole highlight;
		// it has no box of its own, so the svg still measures against the page
		// div.
		const layer = v.doc.createElement("div");
		layer.className = "sfz-layer";
		layer.append(svg);
		pv.div.append(layer);
		session.painted.push(layer);
		if (style === "dim") dimAround(session, v, pv, alpha);
	}

	if (scroll) ensureVisible(v, pv, unit, insist);
	noteSpot(session);
}

function drawHighlight(doc, svg, style, boxes, color, pageHeight) {
	if (style === "dim") { paintDim(doc, svg, boxes, pageHeight, color); return; }

	const lineHeight = median(boxes.map((b) => b.h)) || 1;
	// Feathering is one filter over the whole group, so neighbouring boxes melt
	// into each other rather than each growing its own halo.
	const spread = style === "soft" ? lineHeight * 0.22 : style === "marker" ? lineHeight * 0.06 : 0;
	const target = spread ? blurGroup(doc, svg, spread) : svg;
	// Blur eats into the shape from both sides, so a feathered box starts
	// slightly larger and ends up covering what it was asked to cover.
	const grow = style === "soft" ? spread * 1.15 : 0;
	const fill = style === "marker" ? inkGradient(doc, svg, color) : color;

	for (const box of boxes) {
		const b = grow
			? { x: box.x - grow, y: box.y - grow, w: box.w + 2 * grow, h: box.h + 2 * grow }
			: box;
		if (style === "underline") {
			const thickness = Math.max(0.08, b.h * 0.13);
			addBox(doc, target, b.x, b.y + b.h - thickness, b.w, thickness, fill, thickness / 2);
		} else if (style === "marker") {
			addStroke(doc, target, b, fill);
		} else {
			// Enough to read as rounded, not so much that the lines of a
			// wrapped sentence stop touching: rounding each one right off
			// leaves a scalloped edge down the side of the paragraph.
			const radius = style === "tint" ? 0 : Math.min(b.h * 0.28, b.w / 2);
			addBox(doc, target, b.x, b.y, b.w, b.h, fill, radius);
		}
	}
}

// Ink from a marker pen is not flat: it runs lighter where the tip lifts and
// pools a little lower down. A gentle vertical gradient is enough to suggest
// it. Safe inside the group because strokes on different lines never overlap.
function inkGradient(doc, svg, color) {
	const id = uniqueId("sfz-ink");
	const gradient = doc.createElementNS(SVG_NS, "linearGradient");
	gradient.setAttribute("id", id);
	gradient.setAttribute("x1", "0");
	gradient.setAttribute("y1", "0");
	gradient.setAttribute("x2", "0");
	gradient.setAttribute("y2", "1");
	for (const [offset, opacity] of [["0", "0.72"], ["0.4", "1"], ["1", "0.9"]]) {
		const stop = doc.createElementNS(SVG_NS, "stop");
		stop.setAttribute("offset", offset);
		stop.setAttribute("stop-color", color);
		stop.setAttribute("stop-opacity", opacity);
		gradient.append(stop);
	}
	const defs = doc.createElementNS(SVG_NS, "defs");
	defs.append(gradient);
	svg.append(defs);
	return `url(#${id})`;
}

function addBox(doc, parent, x, y, width, height, fill, radius) {
	const rect = doc.createElementNS(SVG_NS, "rect");
	rect.setAttribute("x", x);
	rect.setAttribute("y", y);
	rect.setAttribute("width", Math.max(0, width));
	rect.setAttribute("height", Math.max(0, height));
	rect.setAttribute("fill", fill);
	if (radius > 0) {
		rect.setAttribute("rx", radius);
		rect.setAttribute("ry", radius);
	}
	parent.append(rect);
	return rect;
}

// A chisel-tip marker leaves a stroke with slanted ends. The parallelogram is
// centred on the box, so the slant leans without dragging the colour off the
// words at either end.
function addStroke(doc, parent, b, color) {
	const lean = b.h * 0.42 / 2;
	const overshoot = b.h * 0.08;
	const x1 = b.x - overshoot, x2 = b.x + b.w + overshoot;
	const points = [
		[x1 + lean, b.y],
		[x2 + lean, b.y],
		[x2 - lean, b.y + b.h],
		[x1 - lean, b.y + b.h],
	];
	const poly = doc.createElementNS(SVG_NS, "polygon");
	poly.setAttribute("points", points.map((p) => p.join(",")).join(" "));
	poly.setAttribute("fill", color);
	parent.append(poly);
	return poly;
}

function blurGroup(doc, svg, spread) {
	const id = uniqueId("sfz-blur");
	const filter = doc.createElementNS(SVG_NS, "filter");
	filter.setAttribute("id", id);
	// Room for the blur to spread; the default filter region would clip it.
	filter.setAttribute("x", "-20%");
	filter.setAttribute("y", "-60%");
	filter.setAttribute("width", "140%");
	filter.setAttribute("height", "220%");
	const blur = doc.createElementNS(SVG_NS, "feGaussianBlur");
	blur.setAttribute("stdDeviation", String(Math.max(0.04, spread)));
	filter.append(blur);
	const defs = doc.createElementNS(SVG_NS, "defs");
	defs.append(filter);
	svg.append(defs);
	const group = doc.createElementNS(SVG_NS, "g");
	group.setAttribute("filter", `url(#${id})`);
	svg.append(group);
	return group;
}

// Dimming needs the negative of the unit, so the veil is masked: white keeps
// the wash, the unit's boxes are punched out in black. The veil is neutral
// rather than the accent colour — dimming takes contrast away from the rest of
// the page, and a black wash does that on light or dark paper alike.
function paintDim(doc, svg, boxes, pageHeight) {
	const id = uniqueId("sfz-mask");
	const mask = doc.createElementNS(SVG_NS, "mask");
	mask.setAttribute("id", id);
	mask.setAttribute("maskUnits", "userSpaceOnUse");
	mask.setAttribute("x", "0");
	mask.setAttribute("y", "0");
	mask.setAttribute("width", "100");
	mask.setAttribute("height", String(pageHeight));
	addBox(doc, mask, 0, 0, 100, pageHeight, "white");
	for (const b of boxes) addBox(doc, mask, b.x, b.y, b.w, b.h, "black", Math.min(b.h * 0.3, 0.7));
	const defs = doc.createElementNS(SVG_NS, "defs");
	defs.append(mask);
	svg.append(defs);
	addBox(doc, svg, 0, 0, 100, pageHeight, "#000").setAttribute("mask", `url(#${id})`);
}

function solidColor(hex) {
	const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex).trim());
	return m ? `#${m[1]}` : DEFAULTS.color;
}

// Where the unit sits on screen, worked out from the page box and the same
// percentages the highlight uses — so it is right whatever the style is, and
// right for the dim style, which paints no boxes to measure.
function unitClientBox(pv, unit) {
	const page = pv.div.getBoundingClientRect();
	if (!page.height) return null;
	let top = Infinity, bottom = -Infinity;
	for (const r of unit.rects) {
		const b = toPercent(r, pv.viewport);
		top = Math.min(top, page.top + b.top / 100 * page.height);
		bottom = Math.max(bottom, page.top + (b.top + b.height) / 100 * page.height);
	}
	return top === Infinity ? null : { top, bottom };
}

// Scrolling is deliberately reluctant. Nudging the page on every step makes
// the text crawl under a stationary ruler, which is the opposite of what a
// reading ruler is for, so the default only scrolls when the unit has gone off
// screen entirely. When it does scroll it leaves a margin above: landing a
// sentence flush against the top edge gives the eye nothing to lead into.
function ensureVisible(v, pv, unit, insist) {
	// `insist` is the jump key: it scrolls whatever the setting says, because
	// being asked to go to the ruler is not the same as following it.
	const mode = insist ? "always" : String(pref("autoScroll"));
	if (mode === "never") return;
	const container = v.doc.getElementById("viewerContainer");
	if (!container) return;
	const box = unitClientBox(pv, unit);
	const view = container.getBoundingClientRect();
	if (!box || !view.height) return;
	if (mode !== "always" && box.top >= view.top && box.bottom <= view.bottom) return;

	const margin = Math.min(80, Math.max(0, Number(pref("scrollMargin")) || 0)) / 100 * view.height;
	// A unit taller than the space below the margin is pinned to the margin
	// anyway: showing its start beats centring something that cannot fit.
	container.scrollTop += box.top - (view.top + margin);
}

// --- navigation ------------------------------------------------------------

// Moves are queued rather than run as they arrive. Each one reads the current
// index and writes the next, so two overlapping moves — a held-down key while
// a page is still being analysed — would otherwise both step off the same
// starting point and land together.
function enqueue(session, fn) {
	session.queue = session.queue
		.then(fn)
		.catch((e) => Zotero.debug("Sentence Focus: " + ((e && e.stack) || e)));
	return session.queue;
}

function pageCount(session) {
	const v = viewerOf(session.reader);
	return v ? v.pdf.numPages : 0;
}

// Walk to the next/previous sentence, crossing into neighbouring pages and
// stepping over any that hold no text at all (plates, scans without an OCR
// layer). Bounded so a run of empty pages cannot spin.
async function move(session, delta) {
	if (!live(session)) return false;
	const total = pageCount(session);
	if (!total) return false;
	let page = session.pageIndex;
	let units = await unitsAt(session, page);
	let i = session.unitIndex + delta;
	let hops = 0;
	while ((i < 0 || i >= units.length) && hops++ < 64) {
		page += delta > 0 ? 1 : -1;
		if (page < 0 || page >= total) return false;
		units = await unitsAt(session, page);
		i = delta > 0 ? 0 : units.length - 1;
	}
	if (!units.length || i < 0 || i >= units.length || !live(session)) return false;
	session.pageIndex = page;
	session.unitIndex = i;
	paint(session, true);
	prefetch(session);
	return true;
}

// Keep the neighbouring pages warm so crossing a page boundary is not the one
// move that stutters.
function prefetch(session) {
	const total = pageCount(session);
	for (const p of [session.pageIndex + 1, session.pageIndex - 1]) {
		if (p >= 0 && p < total && !cacheOf(session).has(cacheKey(p))) {
			Promise.resolve().then(() => unitsAt(session, p)).catch(() => {});
		}
	}
}

// The first sentence at or below the top of what the reader is showing, so
// switching the ruler on picks up where the eye already is.
function pickVisible(session, units) {
	const v = viewerOf(session.reader);
	const pv = v && pageViewOf(v, session.pageIndex);
	const container = v && v.doc.getElementById("viewerContainer");
	if (!pv || !container || !units.length) return 0;
	const pageBox = pv.div.getBoundingClientRect();
	if (!pageBox.height) return 0;
	const cut = (container.getBoundingClientRect().top - pageBox.top) / pageBox.height * 100;
	for (let i = 0; i < units.length; i++) {
		const top = minBy(units[i].rects, (r) => toPercent(r, pv.viewport).top);
		if (top >= cut - 1) return i;
	}
	return units.length - 1;
}

async function focusPage(session, pageIndex, which) {
	if (!live(session)) return;
	const units = await unitsAt(session, pageIndex);
	if (!live(session)) return;
	session.pageIndex = pageIndex;
	if (!units.length) { clearPaint(session); return; }
	session.unitIndex = which === "visible" ? pickVisible(session, units)
		: which === "last" ? units.length - 1 : 0;
	paint(session, which !== "visible");
	prefetch(session);
}

// A click puts the ruler where the reader is looking. The point is measured as
// a fraction of the page box, which is the same space the highlight boxes are
// already in, so no extra coordinate maths is needed.
async function focusAtPoint(session, pageEl, clientX, clientY) {
	const v = viewerOf(session.reader);
	if (!v || !live(session)) return;
	const pageIndex = Number(pageEl.dataset.pageNumber) - 1;
	if (!Number.isInteger(pageIndex) || pageIndex < 0) return;
	const pv = pageViewOf(v, pageIndex);
	if (!pv) return;
	const box = pageEl.getBoundingClientRect();
	if (!box.width || !box.height) return;
	const x = (clientX - box.left) / box.width * 100;
	const y = (clientY - box.top) / box.height * 100;

	const units = await unitsAt(session, pageIndex);
	if (!units.length || !live(session)) return;
	let best = -1, bestScore = Infinity;
	for (let i = 0; i < units.length; i++) {
		for (const r of units[i].rects) {
			const b = toPercent(r, pv.viewport);
			// Distance to the box, with a vertical bias: clicking in the gap
			// between two lines should take the line, not the far column.
			const dx = Math.max(b.left - x, 0, x - (b.left + b.width));
			const dy = Math.max(b.top - y, 0, y - (b.top + b.height));
			const score = dy * 6 + dx;
			if (score < bestScore) { bestScore = score; best = i; }
		}
	}
	if (best < 0 || bestScore > 12) return;   // clicked well away from any text
	session.pageIndex = pageIndex;
	session.unitIndex = best;
	paint(session, false);
	prefetch(session);
}

// --- session lifecycle -----------------------------------------------------

function isTypingTarget(target) {
	const el = target && target.closest && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
	return !!el;
}

// `[` and `]` by the character typed, not the key's place: a layout that puts
// them elsewhere — Option-5/6 on a German Mac, AltGr-8/9 on a German PC —
// still steps, and a key in the `]` place that types `[` steps back. The
// modifiers that typed the bracket are part of the character, so what comes
// back says which were held *besides* those. Only a key that types a letter of
// another alphabet — х and ъ on a Russian layout — is read by its place, as
// the annotate panel's letters are; ü on a German one is a letter, not a step.
function bracketStep(e) {
	const key = e.key || "";
	const placed = e.code === "BracketRight" ? 1 : e.code === "BracketLeft" ? -1 : 0;
	const held = { meta: !!e.metaKey, ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey };
	if (key === "]" || key === "[") {
		const delta = key === "]" ? 1 : -1;
		if (placed) return { delta, ...held };
		// AltGr arrives as Ctrl+Alt on Windows; on a Mac Option is plain Alt.
		const altGr = !!(e.getModifierState && e.getModifierState("AltGraph"));
		return { delta, meta: held.meta, ctrl: altGr ? false : held.ctrl, alt: false, shift: false };
	}
	const foreign = /^\p{L}$/u.test(key) && !/\p{Script=Latin}/u.test(key);
	return { delta: foreign ? placed : 0, ...held };
}

// One keyboard handler for both kinds of session: the step keys, and the key
// that offers to annotate what the ruler is on. While that popup is open it
// has the keyboard to itself — `[` and `]` are letters to it, not steps.
function sessionKey(session, e, step) {
	if (isTypingTarget(e.target)) return;
	if (annotateKeyPressed(e)) {
		e.preventDefault();
		e.stopPropagation();
		toggleAnnotate(session);
		return;
	}
	if (annotateOpenFor(session)) return;
	if (jumpKeyPressed(e)) {
		e.preventDefault();
		e.stopPropagation();
		enqueue(session, () => jumpToMark(session));
		return;
	}
	if (copyKeyPressed(e)) {
		// Only when it copied something: with nothing to copy the key is the
		// reader's, and taking it would break copying from the sidebar.
		if (copyCurrent(session)) { e.preventDefault(); e.stopPropagation(); }
		return;
	}
	const { delta, meta, ctrl, alt, shift } = bracketStep(e);
	if (!delta || meta || ctrl || alt || shift) return;
	e.preventDefault();
	e.stopPropagation();
	enqueue(session, async () => {
		if (await step(session, delta) && delta > 0) countRead(session.reader);
	});
}

// `[` and `]` are the same keys line_focus uses and collide with nothing in
// the reader. They are taken on the way down, in both the reader document and
// the nested pdf.js one, because whichever has focus is where the key lands.
// `restore` says what happens to a saved place. "scroll" (a document being
// reopened) goes there. "note" (the button or the key) puts the ruler back
// there without moving the page — you may have turned it on to read what is
// in front of you — and says where it is if that is out of sight. "quiet" is
// for a caller about to move the ruler somewhere else anyway.
function startSession(reader, doc, btn, restore = "note") {
	const v = viewerOf(reader);
	if (!v) {
		const dv = domViewOf(reader);
		if (dv) return startDomSession(reader, doc, btn, dv, restore);
		Zotero.debug("Sentence Focus: no document view in this tab");
		return null;
	}
	const session = {
		reader, btn,
		pageIndex: Math.max(0, (v.viewer.currentPageNumber || 1) - 1),
		unitIndex: 0,
		painted: [],
		handlers: [],
		inflight: new Map(),
		queue: Promise.resolve(),
	};

	const onKey = (e) => sessionKey(session, e, move);
	const onClick = (e) => {
		if (!clickOpens(e)) return;
		const pageEl = e.target && e.target.closest && e.target.closest(".page");
		if (!pageEl) return;
		// A drag that selected text also ends in a click; leave that alone.
		try {
			const sel = v.win.getSelection();
			if (sel && !sel.isCollapsed) return;
		} catch (err) { /* no selection API here */ }
		enqueue(session, () => focusAtPoint(session, pageEl, e.clientX, e.clientY));
	};
	// pdf.js recycles page elements as they scroll out of the buffer, taking
	// the highlight with them. Repaint when the focused page comes back.
	const onRendered = (ev) => {
		const idx = (ev && ev.pageNumber ? ev.pageNumber - 1 : -1);
		if (idx === session.pageIndex && !session.painted.some((el) => el.isConnected)) paint(session, false);
	};

	const docs = [doc, v.doc].filter((d, i, a) => d && a.indexOf(d) === i);
	for (const d of docs) {
		d.addEventListener("keydown", onKey, true);
		session.handlers.push(() => d.removeEventListener("keydown", onKey, true));
	}
	v.doc.addEventListener("click", onClick, true);
	session.handlers.push(() => v.doc.removeEventListener("click", onClick, true));
	try {
		v.app.eventBus.on("pagerendered", onRendered);
		session.handlers.push(() => { try { v.app.eventBus.off("pagerendered", onRendered); } catch (e) { /* gone */ } });
	} catch (e) {
		Zotero.debug("Sentence Focus: no event bus - " + e);
	}
	// Belt and braces: whether or not the event bus reached us, a scroll that
	// finds the highlight gone puts it back. Checking one flag per scroll event
	// costs nothing, and a lost ruler is the one bug that would be obvious.
	const container = v.doc.getElementById("viewerContainer");
	if (container) {
		const onScroll = () => {
			if (session.painted.length && !session.painted.some((el) => el.isConnected)) paint(session, false);
		};
		container.addEventListener("scroll", onScroll, { passive: true });
		session.handlers.push(() => container.removeEventListener("scroll", onScroll));
	}

	// Closing the tab unloads its documents. Letting go of the session there
	// rather than at the next sweep is what lets the tab's reader — and with it
	// its reading count — be collected as soon as the tab is gone.
	const onUnload = () => stopSession(reader);
	for (const d of docs) {
		const win = d.defaultView;
		if (!win) continue;
		win.addEventListener("unload", onUnload, { once: true });
		session.handlers.push(() => { try { win.removeEventListener("unload", onUnload); } catch (e) { /* gone */ } });
	}

	sessions.set(reader, session);
	followReadAloud(session);
	const spot = spotFor(reader);
	enqueue(session, () => (spot && spot.kind === "pdf"
		? restorePdfSpot(session, spot, restore)
		: focusPage(session, session.pageIndex, "visible")));
	return session;
}

// `keepOn` says whether the ruler would still be running if it were up to the
// user: a tab closing, Zotero quitting or the plugin updating leaves it on, so
// it comes back with the document; the button and the key turn it off for good.
function stopSession(reader, keepOn = true) {
	const session = sessions.get(reader);
	if (!session) return;
	sessions.delete(reader);
	try {
		if (session.spotTimer && reader._iframeWindow) reader._iframeWindow.clearTimeout(session.spotTimer);
	} catch (e) { /* its window went with the tab */ }
	try { saveSpot(session, keepOn); } catch (e) { /* nothing worth keeping */ }
	if (openMenuPanel && openMenuPanel.reader === reader) closeMenu();
	if (annotatePanel && annotatePanel.reader === reader) closeAnnotate();
	try { session.clear ? session.clear() : clearPaint(session); } catch (e) { /* its document is unloading */ }
	for (const off of session.handlers) {
		try { off(); } catch (e) { /* document already gone */ }
	}
	try { setButtonState(session.btn, false); } catch (e) { /* its toolbar went with the tab */ }
}

function setButtonState(btn, on) {
	if (!btn) return;
	btn.setAttribute("aria-pressed", on ? "true" : "false");
	btn.style.opacity = on ? "1" : ".65";
	btn.title = `Sentence focus — click to turn ${on ? "off" : "on"}, `
		+ "[ and ] to step, right-click for settings";
}

function toggle(reader, doc, btn) {
	closeMenu();
	sweepClosedReaders();
	if (sessions.has(reader)) { stopSession(reader, false); return; }
	const session = startSession(reader, doc, btn);
	setButtonState(btn, !!session);
}

// --- EPUB and web snapshots --------------------------------------------------
//
// An EPUB comes as text already: no glyphs to assemble into lines, no columns
// to find, no formulas to tell from prose. Zotero's EPUB view renders each
// section of the book into a container of its own inside one document, and
// the text is read straight from that document, a block at a time — a
// paragraph, a heading, a list item, a table cell — and split into sentences by
// the same rules as a PDF's text. A saved web page is the same thing with a
// single section.
//
// The highlight is the browser's own: a CSS custom highlight over the unit's
// DOM range. It follows the text through reflow, a change of font size, page
// turns and scrolling without anything being redrawn, and it paints under the
// glyphs, so the ink always stays on top.

// A block's text, gathered from its text nodes. White space collapses the way
// the page shows it, and every character of the result remembers the node and
// offset it came from, so a range of the text is a range of the document.
// `pieces` are { text, node, math } in document order; a line break is a piece
// with no node.
function blockText(pieces) {
	let text = "";
	const nodes = [], offsets = [], math = [];
	for (const piece of pieces) {
		const s = piece.text;
		for (let k = 0; k < s.length; k++) {
			const white = /\s/.test(s[k]);
			if (white && (!text.length || text[text.length - 1] === " ")) continue;
			text += white ? " " : s[k];
			nodes.push(piece.node || null);
			offsets.push(k);
			math.push(piece.math ? 1 : 0);
		}
	}
	while (text.endsWith(" ")) {
		text = text.slice(0, -1);
		nodes.pop(); offsets.pop(); math.pop();
	}
	return { text, nodes, offsets, math };
}

// The units of one block, as offsets into its text. Lines depend on how the
// text is laid out and are found in the document instead (see epubLines).
function textUnits(text, math, granularity) {
	if (!/\S/.test(text)) return [];
	if (granularity === "paragraph") return [[0, text.length]];
	if (granularity === "word") return wordRanges(text);
	return splitSentences(text, math, [0]);
}

// Elements whose text is not read: not shown, or not prose. A formula is read
// whole, as one piece, however many sentences its glyphs seem to hold.
const EPUB_SKIP = new Set(["script", "style", "noscript", "template", "rt", "rp", "title"]);
const EPUB_BLOCKS = new Set(["address", "article", "aside", "blockquote", "body", "replaced-body", "caption",
	"dd", "div", "dl", "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
	"header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th",
	"thead", "tr", "ul"]);
const EPUB_BLOCK_DISPLAYS = new Set(["block", "list-item", "table-cell", "table", "flex", "grid", "table-caption", "flow-root"]);

// An element the book's own stylesheet hides — a page-number span, a nav, a
// screen-reader note — carries no text a reader can step onto, and its words
// have no place in the sentence around it.
function isHidden(el, win, style) {
	if (style === null || !win || !el.isConnected) return false;
	try {
		const s = style !== undefined ? style : win.getComputedStyle(el);
		return s.display === "none" || s.visibility === "hidden" || s.visibility === "collapse";
	} catch (e) {
		return false;
	}
}

function isBlockElement(el, win, style) {
	const name = (el.localName || "").toLowerCase();
	if (EPUB_BLOCKS.has(name)) return true;
	// A book's own stylesheet can make a span a paragraph; asked only of what is
	// in the document, since a section not on screen has no computed style.
	if (style === null || !win || !el.isConnected) return false;
	try {
		const s = style !== undefined ? style : win.getComputedStyle(el);
		return EPUB_BLOCK_DISPLAYS.has(s.display);
	} catch (e) {
		return false;
	}
}

// Every block of a section, in reading order, each as its text and the map
// back to the document. A block's text runs until another block starts or
// ends: a paragraph with a list inside it is three blocks — before, the list,
// after.
function collectBlocks(root, win) {
	const blocks = [];
	let pieces = [];
	let heading = false;
	const flush = () => {
		if (pieces.length) {
			const b = blockText(pieces);
			b.heading = heading;
			if (/\S/.test(b.text)) blocks.push(b);
		}
		pieces = [];
	};
	const walk = (node, inMath) => {
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3) {
				if (child.nodeValue) pieces.push({ text: child.nodeValue, node: child, math: inMath });
				continue;
			}
			if (child.nodeType !== 1) continue;
			const name = (child.localName || "").toLowerCase();
			if (EPUB_SKIP.has(name)) continue;
			let style = null;
			if (win && child.isConnected) {
				try { style = win.getComputedStyle(child); } catch (e) { style = null; }
			}
			if (isHidden(child, win, style)) continue;
			if (name === "br") { pieces.push({ text: " " }); continue; }
			const math = inMath || name === "math" || name === "svg" || name.startsWith("mjx-");
			const block = isBlockElement(child, win, style);
			const was = heading;
			if (block) { flush(); heading = /^h[1-6]$/.test(name); }
			walk(child, math);
			if (block) { flush(); heading = was; }
		}
	};
	walk(root, false);
	flush();
	return blocks;
}

// A unit is kept as the nodes and offsets it runs between; its Range is made
// when it is shown.
function blockUnits(block, granularity) {
	// A heading is read whole: "Chapter One. The Beginning" is one title.
	const g = block.heading && granularity === "sentence" ? "paragraph" : granularity;
	return textUnits(block.text, block.math, g).map(([a, b]) => domPiece(block, a, b))
		.filter((u) => u.startNode && u.endNode);
}

// A stretch of a block's text as a unit. The block and the offsets stay on it,
// so a phrase can be cut out of it a word at a time.
function domPiece(block, a, b) {
	return {
		kind: "text",
		text: block.text.slice(a, b),
		startNode: block.nodes[a], startOffset: block.offsets[a],
		endNode: block.nodes[b - 1], endOffset: block.offsets[b - 1] + 1,
		block, a, b,
	};
}

// The EPUB or snapshot view of a reader, or null. Asked of the reader's type
// first: a PDF's view is a document too, before pdf.js has finished loading.
function domViewOf(reader) {
	if (!reader || reader.type === "pdf") return null;
	const view = reader._internalReader && reader._internalReader._primaryView;
	const win = view && view._iframeWindow;
	const doc = win && (view._iframeDocument || win.document);
	if (!doc || !doc.body || win.PDFViewerApplication) return null;
	return { view, win, doc };
}

// The roots of a book's sections, in spine order; a snapshot is one section.
// A section not on screen is still rendered, just not in the document.
function sectionRoots(dv) {
	const renderers = dv.view.renderers;
	if (renderers && renderers.length) return Array.from(renderers, (r) => r.body || r.container);
	return [dv.doc.body];
}

function sectionIndexOf(dv, node) {
	const el = node && (node.nodeType === 1 ? node : node.parentElement);
	const holder = el && el.closest && el.closest("[data-section-index]");
	return holder ? Number(holder.getAttribute("data-section-index")) : 0;
}

function blocksOf(session, section) {
	let blocks = session.blocks.get(section);
	// A section that was read while it was out of the document was read
	// without its styling: the book may set a span as a paragraph, and hidden
	// text is only hidden once it is in the document. Read it again now that
	// it is there.
	if (blocks && blocks.detached && sectionMounted(session, section)) blocks = null;
	if (!blocks) {
		const dv = domViewOf(session.reader);
		const root = dv && sectionRoots(dv)[section];
		blocks = root ? collectBlocks(root, dv.win) : [];
		blocks.detached = !sectionMounted(session, section);
		// A book still opening has no sections yet, and the body it does have
		// is not one: what is read from it now is not worth keeping.
		const loading = !dv || !dv.view.renderers || !dv.view.renderers.length;
		if (loading) return blocks;
		session.blocks.set(section, blocks);
		// A book's text never changes, but a long one has many sections: keep
		// the ones near where the reader is.
		while (session.blocks.size > 12) session.blocks.delete(session.blocks.keys().next().value);
	}
	return blocks;
}

function sectionMounted(session, section) {
	const dv = domViewOf(session.reader);
	const renderer = dv && dv.view.renderers && dv.view.renderers[section];
	return renderer ? !!renderer.mounted : true;   // a snapshot is always shown
}

function rangeOf(doc, unit) {
	const range = doc.createRange();
	range.setStart(unit.startNode, unit.startOffset);
	range.setEnd(unit.endNode, unit.endOffset);
	return range;
}

// Lines are where the layout broke the text, so they are read off the page:
// a block's words, cut where the next word starts back at the left or below.
// A section that is not in the document has no layout, and is stepped through
// a sentence at a time until it is shown.
function domLines(dv, blocks) {
	const out = [];
	for (const block of blocks) {
		const words = blockUnits(block, "word");
		let line = null, last = null;
		for (const word of words) {
			let rect = null;
			try { rect = rangeOf(dv.doc, word).getClientRects()[0] || null; } catch (e) { rect = null; }
			if (!rect) return null;
			// Back to the left and down is a wrap; so is the top of the next
			// column, which is further right but higher up the page.
			const height = last ? last.bottom - last.top : 0;
			const wraps = last && (rect.left < last.left - 1
				|| rect.top >= last.bottom - 0.25 * height
				|| rect.top <= last.top - 0.5 * height);
			if (!line || wraps) {
				line = { ...word, text: word.text };
				out.push(line);
			} else {
				line.endNode = word.endNode;
				line.endOffset = word.endOffset;
				line.b = word.b;
				line.text += " " + word.text;
			}
			last = rect;
		}
	}
	return out;
}

// What the text is set in, as far as a line is concerned: a change in any of
// it means the lines fell differently.
function layoutStamp(dv, section) {
	try {
		const root = sectionRoots(dv)[section];
		const box = root && root.getBoundingClientRect ? root.getBoundingClientRect() : null;
		const size = dv.win.getComputedStyle(dv.doc.documentElement).fontSize;
		return `${size}|${Math.round(box ? box.width : 0)}x${Math.round(box ? box.height : 0)}|${dv.win.innerWidth}x${dv.win.innerHeight}`;
	} catch (e) {
		return "";
	}
}

function domUnitsAt(session, section) {
	const g = granularity();
	const key = `${section}:${g}`;
	const dv0 = domViewOf(session.reader);
	if (!dv0) return [];
	if (g === "line") {
		const stamp = layoutStamp(dv0, section);
		if (session.stamps.get(key) !== stamp) {
			session.units.delete(key);
			session.stamps.set(key, stamp);
		}
	}
	let units = session.units.get(key);
	if (units) return units;
	const dv = dv0;
	const blocks = blocksOf(session, section);
	units = g === "line" ? domLines(dv, blocks) : null;
	if (!units) {
		units = blocks.flatMap((b) => blockUnits(b, g === "line" ? "sentence" : g));
		if (g === "line") return units;   // not laid out yet: not worth keeping
	}
	session.units.set(key, units);
	while (session.units.size > 24) session.units.delete(session.units.keys().next().value);
	return units;
}

// The highlight's look, as the pseudo-element the browser paints it with. Only
// colour and decoration can be styled there, so the shaped styles — rounded,
// soft, marker — come out as the plain tint.
function highlightCSS(session) {
	return looksOf(session).map(lookCSS).join("");
}

function lookCSS({ style, strength, color }) {
	const hex = color.slice(1);
	const [r, g, b] = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
	const colour = (a) => `rgb(${r} ${g} ${b} / ${a.toFixed(3)})`;
	if (style === "underline") {
		return `::highlight(sfz-unit){text-decoration:underline ${colour(Math.min(0.95, strength * 1.7))};`
			+ "text-decoration-thickness:.14em;text-underline-offset:.18em}";
	}
	if (style === "dim") {
		return `::highlight(sfz-dim){color:color-mix(in srgb,CanvasText ${Math.round((1 - strength) * 100)}%,Canvas)}`;
	}
	return `::highlight(sfz-unit){background-color:${colour(strength)}}`;
}

function setDomStyle(dv, css) {
	let el = dv.doc.getElementById("sfz-dom-style");
	if (!el) {
		injectStyle(dv.doc, "sfz-dom-style", css);
		return;
	}
	if (el.textContent !== css) el.textContent = css;
}

// Where the browser has no custom highlights (Zotero 7), boxes over the
// range's lines, placed in the document and moved along when the text does.
function paintDomBoxes(session, dv, range) {
	const layer = dv.doc.createElement("div");
	layer.className = "sfz-dom-layer";
	layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647";
	const { strength, color: colour } = lookOf(session);
	const place = () => {
		layer.replaceChildren();
		const sx = dv.win.scrollX, sy = dv.win.scrollY;
		for (const r of range.getClientRects()) {
			if (!r.width || !r.height) continue;
			const box = dv.doc.createElement("div");
			box.style.cssText = `position:absolute;left:${r.left + sx}px;top:${r.top + sy}px;width:${r.width}px;height:${r.height}px;`
				+ `background:${colour};opacity:${strength};mix-blend-mode:multiply;border-radius:2px`;
			layer.append(box);
		}
	};
	place();
	dv.doc.body.append(layer);
	session.painted.push(layer);
	// Turning a page moves the text without scrolling anything.
	const sections = dv.doc.querySelector(".sections") || dv.doc.body;
	const observer = new dv.win.MutationObserver(place);
	observer.observe(sections, { attributes: true, attributeFilter: ["style"] });
	dv.win.addEventListener("resize", place);
	session.unplace = () => { observer.disconnect(); dv.win.removeEventListener("resize", place); };
}

function clearDomPaint(session, dv = domViewOf(session.reader)) {
	if (session.unplace) { try { session.unplace(); } catch (e) { /* gone */ } session.unplace = null; }
	for (const el of session.painted) { try { el.remove(); } catch (e) { /* gone */ } }
	session.painted = [];
	if (!dv) return;
	try {
		const registry = dv.win.CSS && dv.win.CSS.highlights;
		if (registry) { registry.delete("sfz-unit"); registry.delete("sfz-dim"); }
	} catch (e) { /* document gone */ }
}

const currentDomUnit = (session) => spanned(session.units.get(`${session.section}:${granularity()}`), session, session.section);

// Put the ruler back on the unit it was on, in whatever the units are now:
// the one holding where it started, or the first one after it.
function reanchorDom(session, was) {
	if (!was || !was.startNode) return;
	const units = domUnitsAt(session, session.section);
	let at = units.findIndex((u) => u.startNode === was.startNode
		&& u.startOffset <= was.startOffset && u.endOffset > was.startOffset);
	if (at < 0) at = units.findIndex((u) => u.startNode === was.startNode && u.startOffset >= was.startOffset);
	if (at < 0) at = Math.min(session.unitIndex, units.length - 1);
	session.unitIndex = Math.max(0, at);
	paintDom(session, false);
}

function paintDom(session, scroll, insist) {
	const dv = domViewOf(session.reader);
	if (!dv) { stopSession(session.reader); return; }
	const unit = spanned(domUnitsAt(session, session.section), session, session.section);
	clearDomPaint(session, dv);
	if (!unit) return;
	let range;
	try { range = rangeOf(dv.doc, unit); } catch (e) { return; }
	if (scroll) revealDom(dv, range, insist);
	noteSpot(session);
	const registry = dv.win.CSS && dv.win.CSS.highlights;
	if (!registry || typeof dv.win.Highlight !== "function") {
		paintDomBoxes(session, dv, range);
		return;
	}
	setDomStyle(dv, highlightCSS(session));
	for (const { style } of looksOf(session)) {
		if (style === "dim") {
			const root = dv.doc.body;
			const before = dv.doc.createRange(), after = dv.doc.createRange();
			before.setStart(root, 0);
			before.setEnd(unit.startNode, unit.startOffset);
			after.setStart(unit.endNode, unit.endOffset);
			after.setEnd(root, root.childNodes.length);
			registry.set("sfz-dim", new dv.win.Highlight(before, after));
		} else {
			registry.set("sfz-unit", new dv.win.Highlight(range));
		}
	}
}

// The view knows how to bring a range into sight in either of its layouts —
// turning to the right page, or scrolling — so it is asked to.
function revealDom(dv, range, insist) {
	const mode = insist ? "always" : String(pref("autoScroll"));
	const flow = dv.view.flow;
	const section = sectionIndexOf(dv, range.startContainer);
	const renderer = dv.view.renderers && dv.view.renderers[section];
	// A section not in the document shows nothing, whatever the setting.
	const unmounted = renderer && !renderer.mounted;
	if (mode === "never" && !unmounted) return;
	try {
		if (flow && typeof flow.scrollIntoView === "function") {
			const margin = Math.min(80, Math.max(0, Number(pref("scrollMargin")) || 0)) / 100;
			const options = { block: "start", ifNeeded: mode !== "always", skipHistory: true,
				visibilityMargin: Math.round(margin * (dv.win.innerHeight || 0)) };
			flow.scrollIntoView(range, Cu ? Cu.cloneInto(options, dv.win) : options);
			return;
		}
		const rect = range.getBoundingClientRect();
		const height = dv.win.innerHeight;
		if (mode === "always" || rect.top < 0 || rect.bottom > height) {
			const margin = Math.min(80, Math.max(0, Number(pref("scrollMargin")) || 0)) / 100 * height;
			dv.win.scrollBy(0, rect.top - margin);
		}
	} catch (e) {
		Zotero.debug("Sentence Focus: could not scroll to the sentence - " + e);
	}
}

// In a paginated book a sentence can start at the foot of one page and end at
// the top of the next. Stepping on from it would turn the page and move on in
// the same keypress, and the rest of it would never be read under the ruler.
function continuesOverPage(dv, unit) {
	const flow = dv.view.flow;
	if (!unit || !flow || typeof flow.navigateToNextPage !== "function"
		|| !dv.doc.body.classList.contains("flow-mode-paginated")) return false;
	let rects;
	try { rects = Array.from(rangeOf(dv.doc, unit).getClientRects()).filter((r) => r.width || r.height); } catch (e) { return false; }
	if (!rects.length) return false;
	const vertical = !!flow._isVertical;
	const extent = vertical ? dv.win.innerHeight : dv.win.innerWidth;
	const shown = (r) => vertical ? r.top < extent && r.bottom > 0 : r.left < extent && r.right > 0;
	const beyond = (r) => (vertical ? r.top : r.left) >= extent;
	return rects.some(shown) && rects.some(beyond);
}

async function moveDom(session, delta) {
	const dv = domViewOf(session.reader);
	if (!dv) return false;
	if (delta > 0 && continuesOverPage(dv, currentDomUnit(session))) {
		dv.view.flow.navigateToNextPage();
		return false;   // the same sentence, not another one read
	}
	const total = sectionRoots(dv).length;
	let section = session.section;
	let units = domUnitsAt(session, section);
	let i = session.unitIndex + delta;
	let hops = 0;
	while ((i < 0 || i >= units.length) && hops++ < 256) {
		section += delta > 0 ? 1 : -1;
		if (section < 0 || section >= total) return false;
		units = domUnitsAt(session, section);
		i = delta > 0 ? 0 : units.length - 1;
	}
	if (!units.length || i < 0 || i >= units.length) return false;
	session.section = section;
	session.unitIndex = i;
	paintDom(session, true);
	// A section stepped into before it was laid out was read a sentence at a
	// time; now it is on screen, its lines can be found, and the ruler moves
	// to the line holding the sentence it landed on.
	if (granularity() === "line" && !session.units.has(`${section}:line`)) {
		const was = units[i];
		if (domUnitsAt(session, section) !== units) reanchorDom(session, was);
	}
	return true;
}

// The first unit that starts at or below the top of what is on screen.
function focusDomVisible(session) {
	const dv = domViewOf(session.reader);
	if (!dv) return;
	const start = dv.view.flow && dv.view.flow.startRange;
	let section = start ? sectionIndexOf(dv, start.startContainer) : session.section;
	if (!Number.isInteger(section) || section < 0) section = 0;
	let units = domUnitsAt(session, section);
	// A cover, an image-only title page: start at the next text there is.
	const total = sectionRoots(dv).length;
	while (!units.length && section + 1 < total) units = domUnitsAt(session, ++section);
	let index = 0;
	for (let k = 0; k < units.length; k++) {
		let visible;
		try {
			if (start) {
				visible = start.comparePoint(units[k].endNode, units[k].endOffset) >= 0;
			} else {
				const rect = rangeOf(dv.doc, units[k]).getBoundingClientRect();
				visible = rect.bottom > 0;
			}
		} catch (e) { visible = false; }
		if (visible) { index = k; break; }
	}
	session.section = section;
	session.unitIndex = index;
	paintDom(session, false);
}

function focusDomAtPoint(session, x, y) {
	const dv = domViewOf(session.reader);
	if (!dv || typeof dv.doc.caretPositionFromPoint !== "function") return;
	const caret = dv.doc.caretPositionFromPoint(x, y);
	if (!caret || !caret.offsetNode) return;
	const section = sectionIndexOf(dv, caret.offsetNode);
	const units = domUnitsAt(session, section);
	for (let k = 0; k < units.length; k++) {
		let inside = false;
		try {
			inside = rangeOf(dv.doc, units[k]).comparePoint(caret.offsetNode, caret.offset) === 0;
		} catch (e) { continue; }   // a node from another document or section
		if (inside) {
			session.section = section;
			session.unitIndex = k;
			paintDom(session, false);
			return;
		}
	}
}

function startDomSession(reader, doc, btn, dv, restore = "note") {
	const session = {
		kind: "dom", reader, btn,
		section: 0, unitIndex: 0,
		blocks: new Map(), units: new Map(), stamps: new Map(),
		handlers: [], painted: [], inflight: new Map(),
		queue: Promise.resolve(),
	};
	const onKey = (e) => sessionKey(session, e, moveDom);
	const onClick = (e) => {
		if (!clickOpens(e) || e.button !== 0) return;
		if (e.target && e.target.closest && e.target.closest("a[href]")) return;
		try {
			const sel = dv.win.getSelection();
			if (sel && !sel.isCollapsed) return;
		} catch (err) { /* no selection API here */ }
		const { clientX, clientY } = e;
		enqueue(session, () => focusDomAtPoint(session, clientX, clientY));
	};
	const docs = [doc, dv.doc].filter((d, i, a) => d && a.indexOf(d) === i);
	for (const d of docs) {
		d.addEventListener("keydown", onKey, true);
		session.handlers.push(() => d.removeEventListener("keydown", onKey, true));
	}
	dv.doc.addEventListener("click", onClick, true);
	session.handlers.push(() => dv.doc.removeEventListener("click", onClick, true));
	// Lines move when the text reflows: a resize, a change of font size.
	// Debounce so dragging a window/sidebar never triggers per-frame domLines().
	let dropTimer = null;
	const hasLineCache = () => {
		for (const key of session.units.keys()) if (key.endsWith(":line")) return true;
		return false;
	};
	const clearDropTimer = () => {
		if (dropTimer !== null) {
			try { dv.win.clearTimeout(dropTimer); } catch (e) { /* gone */ }
			dropTimer = null;
		}
	};
	const flushDropLines = () => {
		dropTimer = null;
		if (sessions.get(reader) !== session) return;
		if (!session.units.size) return;
		const inLineMode = granularity() === "line";
		if (!inLineMode && !hasLineCache()) return;
		const was = inLineMode ? currentDomUnit(session) : null;
		for (const key of [...session.units.keys()]) if (key.endsWith(":line")) session.units.delete(key);
		if (was) reanchorDom(session, was);
	};
	const dropLines = () => {
		if (!session.units.size) return;
		if (granularity() !== "line" && !hasLineCache()) return;
		clearDropTimer();
		try {
			dropTimer = dv.win.setTimeout(flushDropLines, 180);
		} catch (e) {
			flushDropLines();
		}
	};
	session.handlers.push(clearDropTimer);
	try {
		const observer = new dv.win.ResizeObserver(dropLines);
		observer.observe(dv.doc.body);
		session.handlers.push(() => observer.disconnect());
	} catch (e) {
		dv.win.addEventListener("resize", dropLines);
		session.handlers.push(() => dv.win.removeEventListener("resize", dropLines));
	}
	const onUnload = () => stopSession(reader);
	for (const d of docs) {
		const win = d.defaultView;
		if (!win) continue;
		win.addEventListener("unload", onUnload, { once: true });
		session.handlers.push(() => { try { win.removeEventListener("unload", onUnload); } catch (e) { /* gone */ } });
	}
	session.clear = () => clearDomPaint(session);
	sessions.set(reader, session);
	followReadAloud(session);
	const spot = spotFor(reader);
	enqueue(session, () => (spot && spot.kind === "dom"
		? restoreDomSpot(session, spot, restore)
		: focusDomVisible(session)));
	return session;
}

// --- annotating what the ruler marks ---------------------------------------

// Zotero's reader has already spent most of its keyboard: Ctrl-Alt-1/2/3 turn
// a selection into a highlight, underline or note, Alt-1..8 pick a colour and
// Alt with the arrows moves one, and the bare letters belong to read-aloud.
// Alt/Option with a letter is free there, and free in Zotero's window too.
// Cmd-Shift-H is the obvious mnemonic but macOS has taken it (Finder's Go →
// Home), so it is offered as an alternative rather than used by default.
const ANNOTATE_KEYS = [
	["alt-h", { code: "KeyH", mod: false, shift: false, alt: true }],
	["mod-shift-h", { code: "KeyH", mod: true, shift: true, alt: false }],
	["mod-shift-u", { code: "KeyU", mod: true, shift: true, alt: false }],
	["off", null],
];

function onMac() {
	try { return !!Zotero.isMac; } catch (e) { return false; }
}

function keyLabel(spec) {
	if (!spec) return "Off";
	const mac = onMac();
	let s = "";
	if (spec.mod) s += mac ? "⌘" : "Ctrl+";
	if (spec.shift) s += mac ? "⇧" : "Shift+";
	if (spec.alt) s += mac ? "⌥" : "Alt+";
	return s + (spec.code === "Backslash" ? "\\" : spec.code.replace(/^Key/, ""));
}

function annotateKeySpec() {
	const want = String(pref("annotateKey"));
	const found = ANNOTATE_KEYS.find(([value]) => value === want);
	return (found || ANNOTATE_KEYS[0])[1];
}

// The one modifier that means "the application's own shortcut" is Cmd on a
// Mac and Ctrl everywhere else; the other one must be up, or Ctrl-Cmd-Shift-H
// would fire a chord meant for Cmd-Shift-H as well.
function chordPressed(e, spec) {
	if (!spec) return false;
	const mac = onMac();
	const mod = mac ? e.metaKey : e.ctrlKey;
	const other = mac ? e.ctrlKey : e.metaKey;
	return e.code === spec.code && !!mod === spec.mod && !other
		&& !!e.shiftKey === spec.shift && !!e.altKey === spec.alt;
}

function annotateKeyPressed(e) {
	return chordPressed(e, annotateKeySpec());
}

// The reader copies a selection with Cmd/Ctrl-C and does nothing with the key
// when there is none — which is exactly when the ruler knows what you are
// reading. So the key is left alone whenever anything is selected, and copies
// the step otherwise.
function copyKeyPressed(e) {
	if (!pref("copyUnit")) return false;
	const mac = onMac();
	const mod = mac ? e.metaKey : e.ctrlKey;
	const other = mac ? e.ctrlKey : e.metaKey;
	return e.code === "KeyC" && !!mod && !other && !e.shiftKey && !e.altKey;
}

function hasSelection(session) {
	const view = session.kind === "dom" ? domViewOf(session.reader) : viewerOf(session.reader);
	try {
		const sel = view && view.win.getSelection();
		if (sel && sel.rangeCount && !sel.isCollapsed) return true;
	} catch (e) { /* no selection API in this view */ }
	// A PDF's selection lives in the reader rather than in the text layer.
	try {
		const ranges = session.reader._internalReader._primaryView._selectionRanges;
		return !!(ranges && ranges.length && !ranges[0].collapsed);
	} catch (e) {
		return false;
	}
}

function copyCurrent(session) {
	if (hasSelection(session)) return false;
	const target = annotationTarget(session);
	const text = target && target.text && target.text.trim();
	if (!text) return false;
	try {
		Zotero.Utilities.Internal.copyTextToClipboard(text);
	} catch (e) {
		Zotero.debug("Sentence Focus: could not copy - " + e);
		return false;
	}
	flash(session, "Copied", target.rect);
	return true;
}

// A word where the eye already is, gone before it is in the way. Copying is
// otherwise invisible: nothing is selected, so nothing changes on the page.
function flash(session, text, rect, ms = 750) {
	const doc = readerDoc(session);
	const win = doc && doc.defaultView;
	if (!win) return;
	injectStyle(doc, "sfz-annotate-style", ANNOTATE_CSS);
	const el = doc.createElement("div");
	el.className = "sfz-toast";
	el.textContent = text;
	doc.body.append(el);
	placeAnnotate(doc, el, rect);
	win.setTimeout(() => {
		el.classList.add("sfz-gone");
		win.setTimeout(() => { try { el.remove(); } catch (e) { /* its document went */ } }, 300);
	}, ms);
}

// Scrolling away from the ruler is easy — a page turn, a look at a figure, a
// jump from the sidebar. This brings the page back to wherever the ruler was
// left, without moving it. Alt/Option with a letter is free in the reader, and
// the bare backslash is there for keyboards where Alt-J is awkward.
const JUMP_KEYS = [
	["alt-j", { code: "KeyJ", mod: false, shift: false, alt: true }],
	["backslash", { code: "Backslash", mod: false, shift: false, alt: false }],
	["off", null],
];

function jumpKeySpec() {
	const want = String(pref("jumpKey"));
	const found = JUMP_KEYS.find(([value]) => value === want);
	return (found || JUMP_KEYS[0])[1];
}

function jumpKeyPressed(e) {
	return chordPressed(e, jumpKeySpec());
}

// Bringing the ruler back into sight is a paint with the scroll insisted on:
// it never moves the ruler, so the sentence you were reading is still the one
// marked when the page settles.
function jumpToMark(session) {
	if (session.kind === "dom") { paintDom(session, true, true); return; }
	const v = viewerOf(session.reader);
	if (!v) return;
	// A ruler pages away may be outside what pdf.js keeps rendered; asking the
	// viewer for its page first puts the page in view, then the paint places
	// the sentence within it.
	try {
		if (v.viewer.currentPageNumber !== session.pageIndex + 1) {
			v.viewer.currentPageNumber = session.pageIndex + 1;
		}
	} catch (e) { /* the viewer is between documents */ }
	paint(session, true, true);
}

// Turning the ruler on and off without reaching for the toolbar. Alt/Option-R
// for the ruler; there is no second choice because the key has to be listened
// for whether or not the ruler is running, and two keys that could be set to
// the same chord would both answer it.
const TOGGLE_KEYS = [
	["alt-r", { code: "KeyR", mod: false, shift: false, alt: true }],
	["off", null],
];

function toggleKeySpec() {
	const want = String(pref("toggleKey"));
	const found = TOGGLE_KEYS.find(([value]) => value === want);
	return (found || TOGGLE_KEYS[0])[1];
}

function toggleKeyPressed(e) {
	return chordPressed(e, toggleKeySpec());
}

// Trading places with read-aloud, one key each way. Like the toggle it answers
// with the ruler off — bringing the ruler to read-aloud turns it on — so it
// has no second choice either. Not T: on Windows and Linux Alt+T opens the
// Tools menu.
const READ_ALOUD_KEYS = [
	["alt-s", {
		ruler: { code: "KeyS", mod: false, shift: false, alt: true },
		voice: { code: "KeyS", mod: false, shift: true, alt: true },
	}],
	["off", null],
];

function readAloudKeySpec() {
	const want = String(pref("readAloudKey"));
	const found = READ_ALOUD_KEYS.find(([value]) => value === want);
	return (found || READ_ALOUD_KEYS[0])[1];
}

// "ruler" to bring the ruler to read-aloud, "voice" to send read-aloud to the
// ruler, null for any other key.
function readAloudKeyPressed(e) {
	const pair = readAloudKeySpec();
	if (!pair) return null;
	return chordPressed(e, pair.ruler) ? "ruler" : chordPressed(e, pair.voice) ? "voice" : null;
}

function readAloudKeyLabel(pair) {
	return pair ? `${keyLabel(pair.ruler)} / ${keyLabel(pair.voice)}` : "Off";
}

// The step keys belong to a running ruler and are taken down with it. This one
// has to answer when there is no ruler at all, so it is listened for from the
// moment the tab has a button. Both of the tab's documents get the listener:
// the toolbar's, and the one the pages are in, because a key lands in whichever
// has the focus. The second arrives with the document being opened, which can
// be later than the toolbar, so it is waited for.
const keyWatched = new WeakSet();
const keyWatchOffs = new Set();

function watchToggleKey(reader, doc) {
	if (keyWatched.has(reader)) return;
	keyWatched.add(reader);
	const seen = new Set();
	const onKey = (e) => {
		if (isTypingTarget(e.target)) return;
		const toggling = toggleKeyPressed(e);
		const trade = !toggling && readAloudKeyPressed(e);
		if (!toggling && !trade) return;
		// While the annotating panel is open the keyboard is its own.
		if (annotatePanel && annotatePanel.reader === reader) return;
		// With nothing to trade places with, the key is left to whoever else
		// wants it.
		if (trade === "ruler" && !readAloudPlace(reader)) return;
		if (trade === "voice" && !(readAloudOf(reader) && sessions.has(reader))) return;
		e.preventDefault();
		e.stopPropagation();
		if (toggling) toggleFromKey(reader);
		else if (trade === "ruler") rulerToReadAloudFromKey(reader);
		else readAloudToRuler(reader);
	};
	const attach = (d) => {
		if (!d || seen.has(d)) return;
		seen.add(d);
		d.addEventListener("keydown", onKey, true);
		const dWin = d.defaultView;
		const off = () => {
			keyWatchOffs.delete(off);
			try { d.removeEventListener("keydown", onKey, true); } catch (e) { /* gone */ }
			try { if (dWin) dWin.removeEventListener("unload", off); } catch (e) { /* gone */ }
		};
		keyWatchOffs.add(off);
		if (dWin) dWin.addEventListener("unload", off, { once: true });
	};
	attach(doc);
	// The view's document, as soon as there is one. Tried for a few seconds and
	// then left: a tab that never opens a document has no keys to catch.
	const win = doc.defaultView;
	let tries = 0;
	let findTimer = null;
	let findStopped = false;
	const stopFind = () => {
		findStopped = true;
		keyWatchOffs.delete(stopFind);
		if (findTimer !== null) {
			try { if (win) win.clearTimeout(findTimer); } catch (e) { /* gone */ }
			findTimer = null;
		}
		try { if (win) win.removeEventListener("unload", stopFind); } catch (e) { /* gone */ }
	};
	keyWatchOffs.add(stopFind);
	if (win) win.addEventListener("unload", stopFind, { once: true });
	const findView = () => {
		findTimer = null;
		if (stopped || findStopped) { stopFind(); return; }
		const v = viewerOf(reader) || domViewOf(reader);
		if (v && v.doc) { attach(v.doc); stopFind(); return; }
		if (++tries < 10 && win) findTimer = win.setTimeout(findView, 800);
		else stopFind();
	};
	findView();
}

function buttonOf(reader) {
	const session = sessions.get(reader);
	if (session && session.btn && session.btn.isConnected) return session.btn;
	const holder = toolbarSection(reader);
	return (holder && holder.querySelector("[data-sfz-button]")) || null;
}

function toggleFromKey(reader) {
	const btn = buttonOf(reader);
	let doc = btn && btn.ownerDocument;
	if (!doc) {
		try { doc = reader._iframeWindow.document; } catch (e) { return; }
	}
	toggle(reader, doc, btn);
}

function rulerToReadAloudFromKey(reader) {
	const btn = buttonOf(reader);
	let doc = btn && btn.ownerDocument;
	if (!doc) {
		try { doc = reader._iframeWindow.document; } catch (e) { return; }
	}
	rulerToReadAloud(reader, doc, btn);
}

// Zotero's eight annotation colours, in Zotero's order, so the digits here
// pick the same colour the reader's own Alt-1..8 do.
const ANNOTATION_COLORS = [
	["#ffd400", "Yellow"], ["#ff6666", "Red"], ["#5fb236", "Green"], ["#2ea8e5", "Blue"],
	["#a28ae5", "Purple"], ["#e56eee", "Magenta"], ["#f19837", "Orange"], ["#aaaaaa", "Grey"],
];
const ANNOTATION_TYPES = [["highlight", "Highlight"], ["underline", "Underline"]];

function annotateColor() {
	const c = String(pref("annotateColor")).toLowerCase();
	return ANNOTATION_COLORS.some(([hex]) => hex === c) ? c : ANNOTATION_COLORS[0][0];
}

function annotateType() {
	const t = String(pref("annotateType"));
	return t === "underline" ? "underline" : "highlight";
}

// The document the reader's toolbar lives in — where the popup is put, so that
// it can sit over the page without being clipped by the view's own iframe.
function readerDoc(session) {
	const btn = session.btn;
	if (btn && btn.ownerDocument) return btn.ownerDocument;
	try { return session.reader._iframeWindow.document; } catch (e) { return null; }
}

// A rect inside the view's iframe, moved into the coordinates of the document
// the popup is placed in.
function frameRect(win, rect) {
	if (!rect) return null;
	let dx = 0, dy = 0;
	try {
		const frame = win.frameElement;
		if (frame) {
			const box = frame.getBoundingClientRect();
			dx = box.left; dy = box.top;
		}
	} catch (e) { /* the frame is not reachable from here; assume no offset */ }
	return {
		left: rect.left + dx, right: rect.right + dx,
		top: rect.top + dy, bottom: rect.bottom + dy,
	};
}

function unitClientRect(pv, unit) {
	const page = pv.div.getBoundingClientRect();
	if (!page.height) return null;
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const r of unit.rects) {
		const b = toPercent(r, pv.viewport);
		left = Math.min(left, page.left + b.left / 100 * page.width);
		right = Math.max(right, page.left + (b.left + b.width) / 100 * page.width);
		top = Math.min(top, page.top + b.top / 100 * page.height);
		bottom = Math.max(bottom, page.top + (b.top + b.height) / 100 * page.height);
	}
	return left === Infinity ? null : { left, top, right, bottom };
}

function rangeClientRect(win, range) {
	try {
		const box = range.getBoundingClientRect();
		return box && box.height ? frameRect(win, box) : null;
	} catch (e) {
		return null;
	}
}

// What the annotation will be made from: whatever the user has selected, and
// failing that the unit the ruler is on. Both are resolved now rather than
// when the popup is answered — a selection can be lost to a stray click while
// the popup is open, and the ruler can be stepped from the sidebar. Once the
// panel has moved the ruler, `unitOnly` says the selection has been left
// behind.
function annotationTarget(session, unitOnly) {
	return session.kind === "dom" ? domAnnotationTarget(session, unitOnly) : pdfAnnotationTarget(session, unitOnly);
}

function pdfAnnotationTarget(session, unitOnly) {
	const v = viewerOf(session.reader);
	const view = session.reader._internalReader && session.reader._internalReader._primaryView;
	if (!v || !view) return null;

	const ranges = view._selectionRanges;
	if (!unitOnly && ranges && ranges.length && !ranges[0].collapsed) {
		// The reader keeps the text of its own selection: the text layer reads
		// differently, because it is glyph boxes rather than the page's words.
		let text = ranges.map((r) => r.text || "").join(" ").trim();
		let rect = null;
		try {
			const sel = v.win.getSelection();
			if (!text) text = String(sel);
			if (sel.rangeCount) rect = rangeClientRect(v.win, sel.getRangeAt(0));
		} catch (e) { /* the text layer is between renders */ }
		return {
			from: "selection", text, rect,
			make: (type, color) => view._getAnnotationFromSelectionRanges(ranges, type, color),
		};
	}

	const unit = currentUnit(session);
	if (!unit || !unit.rects.length) return null;
	const position = {
		pageIndex: session.pageIndex,
		rects: unit.rects.map((r) => [
			Math.min(r[0], r[2]), Math.min(r[1], r[3]),
			Math.max(r[0], r[2]), Math.max(r[1], r[3]),
		]),
	};
	const pv = pageViewOf(v, session.pageIndex);
	return {
		from: "unit",
		built: true,          // made here, so it has to be carried into the reader
		covers: (pos) => !!pos && pos.pageIndex === position.pageIndex
			&& rectsOverlap(Array.from(pos.rects || [], (r) => Array.from(r)), position.rects),
		text: unit.text,
		rect: pv ? frameRect(v.win, unitClientRect(pv, unit)) : null,
		make: (type, color) => {
			const meta = annotationMeta(session.reader, view, position);
			if (!meta) return null;
			return {
				type, color, text: unit.text,
				pageLabel: meta.pageLabel, sortIndex: meta.sortIndex,
				position,
			};
		},
	};
}

// Zotero works out where an annotation sorts in the sidebar, and what page
// label to show, from the page's own text. If it cannot — a page whose data
// has not been loaded — the position alone still sorts pages in order.
function annotationMeta(reader, view, position) {
	try {
		const meta = Cu.waiveXrays(view.getAnnotationMeta(cloneForReader(reader, position)));
		if (meta && meta.sortIndex) return { sortIndex: String(meta.sortIndex), pageLabel: String(meta.pageLabel || "") };
	} catch (e) {
		Zotero.debug("Sentence Focus: no annotation meta - " + e);
	}
	const top = Math.max(0, Math.round(position.rects[0][3]));
	return {
		sortIndex: [
			String(position.pageIndex).slice(0, 5).padStart(5, "0"),
			"000000",
			String(top).slice(0, 5).padStart(5, "0"),
		].join("|"),
		pageLabel: "",
	};
}

// The reader runs in a content window; a plain object made here is opaque to
// it until it is cloned across.
function cloneForReader(reader, obj) {
	try { return Cu.cloneInto(obj, reader._iframeWindow); } catch (e) { return obj; }
}

function domAnnotationTarget(session, unitOnly) {
	const dv = domViewOf(session.reader);
	if (!dv) return null;
	let range = null, from = "unit", text = "";
	if (!unitOnly) try {
		const sel = dv.win.getSelection();
		if (sel && sel.rangeCount && !sel.isCollapsed) {
			range = sel.getRangeAt(0).cloneRange();
			from = "selection";
			text = String(sel);
		}
	} catch (e) { /* no selection API in this view */ }
	if (!range) {
		const unit = currentDomUnit(session);
		if (!unit) return null;
		try { range = rangeOf(dv.doc, unit); } catch (e) { return null; }
		text = unit.text;
	}
	return {
		from, text,
		rect: rangeClientRect(dv.win, range),
		covers: (selector) => {
			if (!selector || !dv.view.toDisplayedRange) return false;
			const r = dv.view.toDisplayedRange(cloneForReader(session.reader, selector));
			// Each starts before the other ends.
			return !!r && r.compareBoundaryPoints(range.END_TO_START, range) < 0
				&& range.compareBoundaryPoints(range.END_TO_START, r) < 0;
		},
		make: (type, color) => {
			const annotation = dv.view.getAnnotationFromRange(range, type, color);
			if (!annotation) return null;
			return dv.view._finalizeAnnotation ? dv.view._finalizeAnnotation(annotation) : annotation;
		},
	};
}

// Whether two marks lie on the same words: their boxes share at least a third
// of the smaller one's area. A mark on the next sentence shares a line with
// this one, and lines above and below touch it, but neither covers it.
function rectsOverlap(p, q) {
	const area = (rs) => rs.reduce((n, r) => n + Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]), 0);
	let shared = 0;
	for (const r of p) {
		for (const t of q) {
			const w = Math.min(r[2], t[2]) - Math.max(r[0], t[0]);
			const h = Math.min(r[3], t[3]) - Math.max(r[1], t[1]);
			if (w > 0 && h > 0) shared += w * h;
		}
	}
	const least = Math.min(area(p), area(q));
	return least > 0 && shared >= least / 3;
}

// The highlights and underlines already on what the ruler is on — most often
// one a stray Enter has just made — so they can be taken off again from the
// panel, as Zotero's read-aloud popup lets them be. A selection has its own
// ways of reaching what is under it.
const MARK_TYPES = new Set(["highlight", "underline"]);
function marksUnder(session, target) {
	if (!target || target.from !== "unit" || !target.covers || isReadOnly(session.reader)) return [];
	let all = null;
	try { all = Cu.waiveXrays(annotationManager(session.reader))._annotations; } catch (e) { return []; }
	const out = [];
	for (const a of all || []) {
		try {
			if (!MARK_TYPES.has(a.type) || a.readOnly || a.isExternal) continue;
			if (target.covers(a.position)) out.push(String(a.id));
		} catch (e) { /* a mark the view cannot place */ }
	}
	return out;
}

// Through the reader rather than its annotation manager, so the popups and
// the selection let go of what is gone — and so taking off more than one asks
// first, as Zotero does everywhere else.
function deleteMarks(reader, ids) {
	try {
		return Number(reader._internalReader.deleteAnnotations(cloneForReader(reader, ids))) || 0;
	} catch (e) {
		Zotero.debug("Sentence Focus: could not delete annotations - " + e);
		return 0;
	}
}

function annotationManager(reader) {
	try {
		return reader._internalReader && reader._internalReader._annotationManager;
	} catch (e) {
		return null;
	}
}

function isReadOnly(reader) {
	const manager = annotationManager(reader);
	try { return !manager || !!manager._readOnly; } catch (e) { return false; }
}

// Make the annotation and hand it to Zotero, which saves it to the library and
// draws it. Selecting it afterwards is what opens the annotation popup, where
// a comment and tags can be typed — the same thing a click on a new highlight
// does.
function createAnnotation(session, target, type, color, withNote) {
	const reader = session.reader;
	const manager = annotationManager(reader);
	if (!manager) return null;
	const annotation = target.make(type, color);
	if (!annotation) return null;
	const saved = manager.addAnnotation(target.built ? cloneForReader(reader, annotation) : annotation);
	if (!saved) return null;
	if (withNote) openNotePane(reader, saved);
	return saved;
}

// Selecting the new annotation is what shows Zotero's own popup for a comment
// and tags — and, when the sidebar is open, focuses the comment box there
// instead. Two things this has to get right:
//
//  * the list of ids crosses into the reader's window, so it has to be cloned;
//    a chrome array reaches content as an opaque wrapper and `ids.length`
//    throws inside the reader, which left the annotation made and no popup.
//  * selecting closes any open popup as part of the render that follows, so
//    asking for the popup in the same tick has it closed again a moment later.
//    It is asked for after that render, and only while the annotation is still
//    the selected one.
function openNotePane(reader, annotation) {
	const id = annotation && annotation.id;
	if (!id) return;
	const inner = reader._internalReader;
	const win = reader._iframeWindow;
	try {
		inner.setSelectedAnnotations(cloneForReader(reader, [id]), true);
	} catch (e) {
		Zotero.debug("Sentence Focus: could not select the new annotation - " + e);
		return;
	}
	const open = () => {
		try {
			const view = inner._primaryView;
			const selected = view && view.selectedAnnotationIDs;
			if (!view || !view._openAnnotationPopup) return;
			if (selected && selected.length === 1 && selected[0] !== id) return;
			view._openAnnotationPopup();
		} catch (e) {
			Zotero.debug("Sentence Focus: could not open the annotation popup - " + e);
			return;
		}
		focusComment(5);
	};
	// Zotero focuses the comment 50ms after the selection — before this popup
	// exists, so its attempt finds nothing and the caret is left nowhere. The
	// field is asked for again here, until the render that draws it has run.
	// With the sidebar open the comment is edited there instead, which is
	// where Zotero's own code looks too.
	const focusComment = (tries) => {
		try {
			const doc = win.document;
			const el = doc.querySelector(".annotation-popup .comment .content")
				|| doc.querySelector(`[data-sidebar-annotation-id="${id}"] .comment .content`);
			if (el) {
				el.focus();
				if (doc.activeElement === el) return;
			}
		} catch (e) { /* between renders */ }
		if (tries > 0) win.setTimeout(() => focusComment(tries - 1), 80);
	};
	// The reader's own window, so the timer dies with the tab.
	if (win && win.setTimeout) win.setTimeout(open, 80);
	else open();
}

const ANNOTATE_CSS = `
.sfz-pop{position:fixed;z-index:100000;box-sizing:border-box;min-width:19em;max-width:23em;
 background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);
 border-radius:12px;box-shadow:0 14px 38px rgba(0,0,0,.30);padding:11px 12px 9px;
 font:13px system-ui,sans-serif;display:flex;flex-direction:column;gap:9px}
.sfz-pop:focus{outline:none}
.sfz-pop-title{font-weight:600;display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.sfz-pop-title span{color:GrayText;font-weight:400;font-size:11px}
.sfz-pop-quote{margin:0;color:GrayText;font-size:11.5px;line-height:1.35;font-style:italic;
 display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.sfz-dots{display:flex;gap:6px}
.sfz-dot{width:24px;height:24px;border-radius:50%;padding:0;cursor:pointer;
 border:2px solid transparent;box-shadow:inset 0 0 0 1px rgba(0,0,0,.20);
 transition:transform .12s ease,border-color .12s ease}
.sfz-dot:hover{transform:scale(1.12)}
.sfz-dot[aria-checked=true]{border-color:CanvasText;transform:scale(1.12)}
.sfz-seg{display:flex;gap:3px;padding:2px;border-radius:9px;
 background:color-mix(in srgb,CanvasText 9%,Canvas)}
.sfz-seg button{flex:1;border:0;background:transparent;color:inherit;font:inherit;
 padding:4px 8px;border-radius:7px;cursor:pointer}
.sfz-seg button[aria-pressed=true]{background:Canvas;font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.22)}
.sfz-acts{display:flex;gap:6px}
.sfz-act{flex:1;font:inherit;padding:5px 9px;border-radius:8px;cursor:pointer;white-space:nowrap;
 border:1px solid color-mix(in srgb,CanvasText 22%,Canvas);background:transparent;color:inherit}
.sfz-act.sfz-primary{background:Highlight;border-color:Highlight;color:HighlightText;font-weight:600}
.sfz-act.sfz-delete{flex:0 1 auto;color:color-mix(in srgb,#d64545 85%,CanvasText)}
.sfz-act[hidden]{display:none}
.sfz-pop button:focus-visible,.sfz-dot:focus-visible{outline:2px solid Highlight;outline-offset:2px}
.sfz-pop-hint{margin:0;color:GrayText;font-size:10.5px;line-height:1.6}
.sfz-pop-hint kbd{font:10.5px ui-monospace,monospace;padding:0 3px;border-radius:3px;
 border:1px solid color-mix(in srgb,CanvasText 28%,Canvas)}
.sfz-pop-note{margin:0;font-size:11px;color:color-mix(in srgb,#d64545 80%,CanvasText)}
.sfz-toast{position:fixed;z-index:100000;padding:4px 11px;border-radius:9px;
 background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);
 box-shadow:0 8px 22px rgba(0,0,0,.25);font:12px system-ui,sans-serif;pointer-events:none;
 opacity:1;transition:opacity .3s ease;max-width:24em;line-height:1.4}
.sfz-toast.sfz-gone{opacity:0}
`;

let annotatePanel = null;   // { el, reader, cleanup } of the single open popup

// The reader only acts on its own keys when they arrive from the view — that
// is how it tells a key meant for the page from one meant for the sidebar. A
// panel that closes leaving the focus on the reader's chrome therefore takes
// Zotero's keys with it, Cmd-Z among them, until the page is clicked. So the
// focus goes back to the view, which is what Zotero's own popups do too.
function closeAnnotate() {
	if (!annotatePanel) return;
	const panel = annotatePanel;
	annotatePanel = null;   // null first: a torn-down document makes cleanup throw
	try { panel.cleanup(); panel.el.remove(); } catch (e) { /* already gone */ }
	try { focusView(panel.reader); } catch (e) { /* the tab went with it */ }
}

function focusView(reader) {
	const inner = reader && reader._internalReader;
	const view = inner && (inner._lastView || inner._primaryView);
	if (view && typeof view.focus === "function") view.focus();
}

// Zotero reads ⌘[ and ⌘] (Ctrl on Linux) as back and forward, from a listener
// that runs before any of ours and pays no attention to a key being taken. It
// asks the reader for navigateBack and navigateForward as the key comes, so
// while the panel is open those are stood in for by nothing, and put back when
// it closes.
function holdNavigation(reader) {
	let inner;
	try { inner = Cu.waiveXrays(reader._internalReader); } catch (e) { return () => {}; }
	const held = [];
	for (const name of ["navigateBack", "navigateForward"]) {
		try {
			if (!inner || typeof inner[name] !== "function") continue;
			const own = Object.prototype.hasOwnProperty.call(inner, name);
			held.push([name, own, inner[name]]);
			inner[name] = Cu.exportFunction(() => {}, reader._iframeWindow);
		} catch (e) {
			Zotero.debug("Sentence Focus: could not hold " + name + " - " + e);
		}
	}
	return () => {
		for (const [name, own, was] of held) {
			try { if (own) inner[name] = was; else delete inner[name]; } catch (e) { /* the tab went */ }
		}
	};
}

const annotateOpenFor = (session) => !!annotatePanel && annotatePanel.reader === session.reader;

// The panel's letters and digits, by the key pressed rather than the character
// it types: on a Russian layout H types "р", and must still mean highlight.
// With ⌘, Ctrl or Alt held the key is someone else's.
function panelLetter(e) {
	if (e.metaKey || e.ctrlKey || e.altKey) return null;
	const m = /^(?:Key([HUN])|(?:Digit|Numpad)([1-8]))$/.exec(e.code || "");
	return m ? (m[1] ? m[1].toLowerCase() : m[2]) : null;
}

function toggleAnnotate(session) {
	if (annotateOpenFor(session)) { closeAnnotate(); return; }
	openAnnotate(session);
}

// A small panel that can be driven entirely from the keyboard: the colours are
// a radio group under the arrow keys and the digits, H and U choose the kind of
// mark, Enter makes it, N makes it and opens Zotero's own popup for a comment
// and tags.
function openAnnotate(session) {
	closeAnnotate();
	closeMenu();
	const doc = readerDoc(session);
	if (!doc) return;
	let target = annotationTarget(session);
	injectStyle(doc, "sfz-annotate-style", ANNOTATE_CSS);

	const make = (tag, cls, text) => {
		const el = doc.createElement(tag);
		if (cls) el.className = cls;
		if (text != null) el.textContent = text;
		return el;
	};
	const panel = make("div", "sfz-pop");
	panel.tabIndex = -1;
	panel.setAttribute("role", "dialog");
	panel.setAttribute("aria-label", "Annotate");

	const state = { color: annotateColor(), type: annotateType(), made: false };
	// The ruler shows the mark to be made while it is the ruler's unit that
	// will be marked; a selection shows itself.
	const repaint = () => (session.kind === "dom" ? paintDom(session, false) : paint(session, false));
	const preview = () => {
		const want = !blocked && target && target.from === "unit" ? { color: state.color, type: state.type } : null;
		const had = session.preview;
		if (!want && !had) return;
		if (want && had && want.color === had.color && want.type === had.type) return;
		session.preview = want;
		try { repaint(); } catch (e) { /* the view is between renders */ }
	};
	const title = make("div", "sfz-pop-title");
	const heading = make("strong", null, "Annotate");
	const what = make("span");
	title.append(heading, what);
	panel.append(title);

	// Nothing to mark, or nothing that may be marked: say so and stop there
	// rather than offering colours that would go nowhere.
	const blocked = !target ? "Nothing to annotate: select some text, or put the ruler on a sentence."
		: isReadOnly(session.reader) ? "This file is read-only, so it cannot be annotated." : "";
	if (blocked) panel.append(make("p", "sfz-pop-note", blocked));
	const quote = make("p", "sfz-pop-quote");
	panel.append(quote);
	const showTarget = () => {
		const span = session.span;
		const n = span ? span.end - span.start + 1 : 1;
		what.textContent = !target ? "" : target.from === "selection" ? "selection"
			: session.trim ? "phrase"
			: n > 1 ? `${n} ${granularity()}s` : granularity();
		quote.textContent = target && target.text ? `“${target.text.replace(/\s+/g, " ").slice(0, 160)}”` : "";
		quote.hidden = !quote.textContent;
	};
	showTarget();

	const dots = make("div", "sfz-dots");
	dots.setAttribute("role", "radiogroup");
	dots.setAttribute("aria-label", "Colour");
	const showColor = () => {
		for (const dot of dots.children) {
			const on = dot.dataset.color === state.color;
			dot.setAttribute("aria-checked", String(on));
			dot.tabIndex = on ? 0 : -1;
		}
	};
	const pickColor = (hex, focus) => {
		state.color = hex;
		showColor();
		preview();
		if (focus) {
			const dot = [...dots.children].find((d) => d.dataset.color === hex);
			if (dot) dot.focus();
		}
	};
	ANNOTATION_COLORS.forEach(([hex, name], i) => {
		const dot = make("button", "sfz-dot");
		dot.dataset.color = hex;
		dot.style.background = hex;
		dot.setAttribute("role", "radio");
		dot.title = `${name} (${i + 1})`;
		dot.setAttribute("aria-label", name);
		// Choosing is not deciding, with the mouse as with the keyboard: the
		// colour is picked here and the panel waits to be told what to do with
		// it, which is what leaves room for a note.
		dot.addEventListener("click", () => pickColor(hex, true));
		dots.append(dot);
	});
	showColor();
	if (!blocked) panel.append(dots);

	const seg = make("div", "sfz-seg");
	const primary = make("button", "sfz-act sfz-primary", "Highlight");
	const showType = () => {
		for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.type === state.type));
		primary.textContent = state.type === "underline" ? "Underline it" : "Highlight it";
		preview();
	};
	for (const [value, label] of ANNOTATION_TYPES) {
		const b = make("button", null, label);
		b.dataset.type = value;
		b.title = `${label} (${label[0].toLowerCase()})`;
		b.addEventListener("click", () => { state.type = value; showType(); });
		seg.append(b);
	}
	if (!blocked) panel.append(seg);

	const note = make("p", "sfz-pop-note");
	note.hidden = true;

	const apply = (withNote) => {
		if (blocked) { closeAnnotate(); return; }
		let saved = null;
		try {
			saved = createAnnotation(session, target, state.type, state.color, withNote);
		} catch (e) {
			Zotero.debug("Sentence Focus: annotation failed - " + ((e && e.stack) || e));
		}
		if (saved) {
			state.made = true;
			setPref("annotateColor", state.color);
			setPref("annotateType", state.type);
			closeAnnotate();
			return;
		}
		note.textContent = isReadOnly(session.reader)
			? "This file is read-only, so it cannot be annotated."
			: "Zotero would not take that as an annotation.";
		note.hidden = false;
	};

	const acts = make("div", "sfz-acts");
	primary.addEventListener("click", () => apply(false));
	const noteBtn = make("button", "sfz-act", "Add note…");
	noteBtn.title = "Make the annotation and open Zotero's popup for a comment and tags (n).";
	noteBtn.addEventListener("click", () => apply(true));
	// Offered only when there is something under the ruler to take off.
	const deleteBtn = make("button", "sfz-act sfz-delete", "Delete");
	let marks = [];
	const removeMarks = () => {
		if (blocked || !marks.length) return;
		const gone = deleteMarks(session.reader, marks);
		// Not read back: Zotero may not have let go of them yet.
		if (gone) { marks = []; deleteBtn.hidden = true; showHint(); }
		// Zotero's confirmation takes the focus with it.
		try { ([...dots.children].find((d) => d.tabIndex === 0) || panel).focus({ preventScroll: true }); } catch (e) { /* closed */ }
	};
	deleteBtn.addEventListener("click", removeMarks);
	acts.append(primary, noteBtn, deleteBtn);
	if (!blocked) { panel.append(acts); panel.append(note); }

	const hint = make("p", "sfz-pop-hint");
	const mod = onMac() ? "⌘" : "Ctrl+";
	const showHint = () => {
		hint.replaceChildren();
		if (blocked) { hint.append(make("kbd", null, "Esc"), doc.createTextNode(" closes this")); return; }
		hint.append(
			make("kbd", null, "1"), doc.createTextNode("–"), make("kbd", null, "8"),
			doc.createTextNode(" colour · "),
			make("kbd", null, "h"), doc.createTextNode("/"), make("kbd", null, "u"),
			doc.createTextNode(" kind · "),
			make("kbd", null, "↵"), doc.createTextNode(" mark · "),
			make("kbd", null, "n"), doc.createTextNode(" note · "),
		);
		if (marks.length) hint.append(make("kbd", null, "⌫"), doc.createTextNode(" delete · "));
		hint.append(
			make("kbd", null, "["), doc.createTextNode(" "), make("kbd", null, "]"), doc.createTextNode(" move · "),
			make("kbd", null, mod + "["), doc.createTextNode(" "), make("kbd", null, mod + "]"),
			doc.createTextNode(" extend · "),
			make("kbd", null, mod + (onMac() ? "⌥[" : "Alt+[")), doc.createTextNode(" "),
			make("kbd", null, mod + (onMac() ? "⌥]" : "Alt+]")),
			doc.createTextNode(" trim a word (⇧ back)"),
		);
	};
	const showMarks = () => {
		marks = blocked ? [] : marksUnder(session, target);
		deleteBtn.hidden = !marks.length;
		deleteBtn.title = marks.length > 1
			? `Delete the ${marks.length} annotations already here (⌫).`
			: "Delete the annotation already here (⌫).";
		showHint();
	};
	panel.append(hint);
	showMarks();
	showType();

	doc.body.append(panel);
	placeAnnotate(doc, panel, target && target.rect);

	// `[` and `]` move what is to be marked a unit at a time, and with ⌘ (Ctrl)
	// grow or shrink it — the keys Zotero's read-aloud popup gives the arrows,
	// which here already choose the colour. The selection, if that is what
	// the panel opened on, is left behind: the ruler is what moves.
	const retarget = () => {
		const next = annotationTarget(session, true);
		if (!next) return;
		target = next;
		showTarget();
		showMarks();
		placeAnnotate(doc, panel, target.rect);
		preview();
	};
	const stepTarget = (delta) => enqueue(session, async () => {
		session.span = null;
		session.trim = null;
		await (session.kind === "dom" ? moveDom : move)(session, delta);
		if (annotatePanel && annotatePanel.el === panel) retarget();
	});
	const here = () => {
		const dom = session.kind === "dom";
		const where = dom ? session.section : session.pageIndex;
		const units = dom ? session.units.get(`${session.section}:${granularity()}`)
			: cacheOf(session).get(cacheKey(session.pageIndex));
		return units && units[session.unitIndex] ? { where, units } : null;
	};
	// What has been cut off each end of the run, while the run is the same.
	const cutNow = (where, units) => {
		const t = session.trim;
		const [start, end] = spanBounds(session, where);
		return t && t.units === units && t.start === start && t.end === end
			? { start: t.cutStart, end: t.cutEnd } : { start: 0, end: 0 };
	};
	const growTarget = (delta) => enqueue(session, async () => {
		const now = here();
		if (!now) return;
		const { where, units } = now;
		const at = session.unitIndex;
		const span = session.span && session.span.where === where ? session.span : { where, base: at, start: at, end: at };
		const grown = growSpan(span, delta, units.length);
		if (!grown) return;
		// A phrase grows from the end that moved; the other keeps its cut.
		const cut = cutNow(where, units);
		session.span = grown;
		session.trim = null;
		if (grown.start !== span.start) cut.start = 0;
		if (grown.end !== span.end) cut.end = 0;
		if (cut.start || cut.end) {
			const detailed = session.kind === "dom" ? units : await detailedUnits(session, units);
			if (detailed) trimRun(session, units, detailed, where, cut);
		}
		if (!annotatePanel || annotatePanel.el !== panel) return;
		repaint();
		retarget();
	});
	// A word off the start (-1) or the end (+1) of what is to be marked, so a
	// phrase can be cut out of a sentence; `back` gives the last one back.
	const trimTarget = (side, back) => enqueue(session, async () => {
		const now = here();
		if (!now) return;
		const { where, units } = now;
		const cut = cutNow(where, units);
		const key = side < 0 ? "start" : "end";
		if (back && !cut[key]) return;
		cut[key] += back ? -1 : 1;
		const detailed = session.kind === "dom" ? units : await detailedUnits(session, units);
		if (!detailed || !annotatePanel || annotatePanel.el !== panel) return;
		if (!trimRun(session, units, detailed, where, cut)) return;
		repaint();
		retarget();
	});
	const onPanelKey = (e) => {
		const key = e.key;
		const stop = () => { e.preventDefault(); e.stopPropagation(); };
		const at = ANNOTATION_COLORS.findIndex(([hex]) => hex === state.color);
		if (key === "Escape") { stop(); closeAnnotate(); return; }
		// A panel that says why it can do nothing answers to nothing else.
		if (blocked) { if (key === "Enter") { stop(); closeAnnotate(); } return; }
		const b = bracketStep(e);
		const delta = b.delta;
		if (delta) {
			const mac = onMac();
			const mod = mac ? b.meta : b.ctrl, other = mac ? b.ctrl : b.meta;
			if (other) return;
			if (b.alt) {
				if (!mod) return;
				stop(); trimTarget(delta, b.shift); return;
			}
			if (b.shift) return;
			stop();
			if (mod) growTarget(delta); else stepTarget(delta);
			return;
		}
		if ((key === "Backspace" || key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (!marks.length) return;
			stop(); removeMarks(); return;
		}
		if (key === "Enter" || key === " ") {
			// Space and Enter on one of the two buttons are that button's own
			// business; on a colour they mean "this one, then".
			if (e.target && e.target.tagName === "BUTTON" && e.target.className !== "sfz-dot") return;
			stop(); apply(false); return;
		}
		const letter = panelLetter(e);
		if (letter === "n") { stop(); apply(true); return; }
		if (letter === "h") { stop(); state.type = "highlight"; showType(); return; }
		if (letter === "u") { stop(); state.type = "underline"; showType(); return; }
		// A digit chooses a colour and waits: what is wanted next may be a
		// note, and closing here would take that away for the sake of one
		// keystroke.
		if (letter && letter >= "1" && letter <= "8") {
			stop();
			pickColor(ANNOTATION_COLORS[Number(letter) - 1][0], true);
			return;
		}
		if (key === "ArrowRight" || key === "ArrowDown") {
			stop(); pickColor(ANNOTATION_COLORS[(at + 1) % ANNOTATION_COLORS.length][0], true); return;
		}
		if (key === "ArrowLeft" || key === "ArrowUp") {
			stop();
			pickColor(ANNOTATION_COLORS[(at - 1 + ANNOTATION_COLORS.length) % ANNOTATION_COLORS.length][0], true);
		}
	};
	panel.addEventListener("keydown", onPanelKey);

	// Dismissal, from either document: the view is in an iframe of its own, so
	// a click on the page never reaches the document the popup is in.
	const onDown = (e) => { if (!panel.contains(e.target)) closeAnnotate(); };
	const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeAnnotate(); } };
	const v = viewerOf(session.reader) || domViewOf(session.reader);
	const docs = [doc, v && v.doc].filter((d, i, a) => d && a.indexOf(d) === i);
	for (const d of docs) {
		d.addEventListener("pointerdown", onDown, true);
		d.addEventListener("keydown", onKey, true);
	}
	const releaseNavigation = blocked ? () => {} : holdNavigation(session.reader);
	annotatePanel = {
		el: panel,
		reader: session.reader,
		cleanup: () => {
			for (const d of docs) {
				d.removeEventListener("pointerdown", onDown, true);
				d.removeEventListener("keydown", onKey, true);
			}
			releaseNavigation();
			// A grown span ends with the panel. Marked, the ruler goes on from
			// its last unit, as reading would; let go, it goes back to where
			// it was.
			const span = session.span;
			const previewed = !!session.preview;
			const trimmed = !!session.trim;
			session.preview = null;
			session.trim = null;
			session.trimSource = null;
			if (span) {
				session.span = null;
				if (span.where === (session.kind === "dom" ? session.section : session.pageIndex)) {
					session.unitIndex = state.made ? span.end : span.base;
				}
			}
			if (span || previewed || trimmed) {
				try { repaint(); } catch (e) { /* the tab is closing */ }
			}
		},
	};
	// Focus the chosen colour, so the arrow keys work without a click first.
	const chosen = blocked ? null : [...dots.children].find((d) => d.getAttribute("aria-checked") === "true");
	try { (chosen || panel).focus({ preventScroll: true }); } catch (e) { panel.focus(); }
}

// Under what is being annotated, or above it when there is no room — and never
// off the edge of the window.
function placeAnnotate(doc, panel, rect) {
	const W = doc.documentElement.clientWidth || 900;
	const H = doc.documentElement.clientHeight || 600;
	const w = panel.offsetWidth || 240;
	const h = panel.offsetHeight || 150;
	let left = rect ? rect.left : (W - w) / 2;
	let top = rect ? rect.bottom + 8 : 70;
	if (top + h > H - 8) top = rect ? rect.top - h - 8 : H - h - 8;
	panel.style.left = `${Math.max(8, Math.min(left, W - w - 8))}px`;
	panel.style.top = `${Math.max(8, Math.min(top, H - h - 8))}px`;
}

// --- reading counter -------------------------------------------------------

// How many steps forward have been taken in a tab. Only `]` counts, and only
// when it moved: stepping back to reread something is not reading more, and
// pressing on at the end of a document goes nowhere. Each tab keeps its own
// count, and turning the ruler off and on again does not reset it.
//
// Keyed weakly by the reader, so closing the tab takes its count with it —
// nothing here holds a closed tab alive, and there is no teardown to forget.
// Each count also holds, weakly, where it is shown: the line in the tab's menu
// while that menu is open. It is not on the button, where a number beside the
// a number beside it would be read as something to act on rather than
// something read.
const readCounts = new WeakMap();   // reader -> { count, views: Set<WeakRef> }
// Every button this plugin has put on a toolbar, weakly, so that shutdown can
// take them off again. A button left behind would go on starting sessions in a
// module nothing can reach any more.
const buttons = new Set();

// Drop the references whose element has gone with its tab.
function sweepRefs(set) {
	for (const ref of [...set]) {
		const el = ref.deref();
		if (!el || !el.isConnected) set.delete(ref);
	}
}

function counterOf(reader) {
	let counter = readCounts.get(reader);
	if (!counter) {
		counter = { count: 0, views: new Set() };
		readCounts.set(reader, counter);
	}
	return counter;
}

function countRead(reader) {
	if (!pref("countReading")) return;
	counterOf(reader).count++;
	renderCounters(reader);
}

function eraseCount(reader) {
	counterOf(reader).count = 0;
	renderCounters(reader);
}

function showCount(reader, el) {
	counterOf(reader).views.add(new WeakRef(el));
	renderCounter(el, counterOf(reader).count);
}

function renderCounters(reader) {
	const counter = counterOf(reader);
	for (const ref of [...counter.views]) {
		const el = ref.deref();
		// Gone with its tab, or left behind when the toolbar was rebuilt.
		if (!el || !el.isConnected || !el.ownerDocument.defaultView) {
			counter.views.delete(ref);
			continue;
		}
		renderCounter(el, counter.count);
	}
}

function renderCounter(el, count) {
	const g = granularity();
	const noun = count === 1 ? g : g === "word" ? "words" : g === "line" ? "lines"
		: g === "paragraph" ? "paragraphs" : "sentences";
	el.textContent = `${count} ${noun} read in this tab`;
}

// --- in-reader settings menu -----------------------------------------------

// The Settings pane holds the same knobs, but step size and colour are things
// you want to change with the book open rather than three windows away. This
// panel lives in the reader's own document, next to the button that opened it.
const MENU_CSS = `
.sfz-menu{position:fixed;z-index:99999;box-sizing:border-box;width:17em;
 background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 25%,Canvas);
 border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.28);padding:9px 11px 11px;
 font:13px system-ui,sans-serif;max-height:80vh;overflow-y:auto}
.sfz-menu h3{font:600 10px system-ui,sans-serif;text-transform:uppercase;letter-spacing:.05em;
 color:GrayText;margin:10px 0 5px}
.sfz-menu h3:first-child{margin-top:0}
.sfz-chips{display:flex;flex-wrap:wrap;gap:4px}
.sfz-chip{font:11px system-ui,sans-serif;padding:3px 8px;border-radius:10px;cursor:pointer;
 border:1px solid color-mix(in srgb,CanvasText 25%,Canvas);background:transparent;color:GrayText}
.sfz-chip[aria-pressed=true]{background:Highlight;border-color:Highlight;color:HighlightText}
.sfz-chip:disabled{opacity:.45;cursor:default}
.sfz-row{display:flex;align-items:center;gap:8px;margin:6px 0}
.sfz-row label{flex:1;cursor:pointer}
.sfz-row output{min-width:2.9em;text-align:right;color:GrayText;font-variant-numeric:tabular-nums}
.sfz-menu input[type=range]{flex:1;min-width:0}
.sfz-menu input[type=color]{width:2.7em;height:1.5em;padding:0;border:none;background:none;cursor:pointer}
.sfz-foot{color:GrayText;font-size:11px;margin:9px 0 0;line-height:1.4;
 border-top:1px solid color-mix(in srgb,CanvasText 15%,Canvas);padding-top:7px}
.sfz-foot kbd{font:11px ui-monospace,monospace;border:1px solid color-mix(in srgb,CanvasText 30%,Canvas);
 border-radius:3px;padding:0 3px}
.sfz-version{float:right;opacity:.7;font-variant-numeric:tabular-nums}
.sfz-diag{margin-top:10px;width:100%;border-radius:5px;padding:4px 8px}
.sfz-count{flex:1;font-variant-numeric:tabular-nums}
`;

let openMenuPanel = null;   // { el, cleanup } of the single open menu, or null

function injectMenuCSS(doc) {
	injectStyle(doc, "sfz-menu-style", MENU_CSS);
}

function closeMenu() {
	if (!openMenuPanel) return;
	const menu = openMenuPanel;
	openMenuPanel = null;   // null first: a torn-down document makes cleanup throw
	try { menu.cleanup(); menu.el.remove(); } catch (e) { /* already gone */ }
}

function setPref(key, value) {
	try { Zotero.Prefs.set(PREF(key), value, true); } catch (e) {
		Zotero.debug("Sentence Focus: could not save " + key + " - " + e);
	}
}

function buildMenu(doc, reader) {
	const panel = doc.createElement("div");
	panel.className = "sfz-menu";
	const make = (tag, cls, text) => {
		const el = doc.createElement(tag);
		if (cls) el.className = cls;
		if (text != null) el.textContent = text;
		return el;
	};
	const heading = (text) => panel.append(make("h3", null, text));

	const chips = (key, options) => {
		const row = make("div", "sfz-chips");
		const sync = () => {
			for (const b of row.children) b.setAttribute("aria-pressed", String(b.dataset.value === String(pref(key))));
		};
		for (const [value, label, title] of options) {
			const b = make("button", "sfz-chip", label);
			b.dataset.value = value;
			if (title) b.title = title;
			b.addEventListener("click", () => { setPref(key, value); sync(); });
			row.append(b);
		}
		sync();
		panel.append(row);
	};

	const slider = (key, label, min, max) => {
		const row = make("div", "sfz-row");
		const name = make("label", null, label);
		const input = doc.createElement("input");
		input.type = "range";
		input.min = String(min); input.max = String(max); input.step = "1";
		input.value = String(pref(key));
		const out = make("output", null, `${input.value}%`);
		name.addEventListener("click", () => input.focus());
		input.addEventListener("input", () => { out.textContent = `${input.value}%`; setPref(key, Number(input.value)); });
		row.append(name, input, out);
		panel.append(row);
	};

	const toggle = (key, label, title) => {
		const row = make("div", "sfz-row");
		const input = doc.createElement("input");
		input.type = "checkbox";
		input.checked = !!pref(key);
		const name = make("label", null, label);
		if (title) row.title = title;
		name.addEventListener("click", () => { input.checked = !input.checked; setPref(key, input.checked); });
		input.addEventListener("change", () => setPref(key, input.checked));
		row.append(input, name);
		panel.append(row);
	};

	if (pref("countReading")) {
		heading("Reading");
		const row = make("div", "sfz-row");
		const count = make("span", "sfz-count");
		count.dataset.sfzCounter = "menu";
		showCount(reader, count);
		const erase = make("button", "sfz-chip", "Erase");
		erase.title = "Start counting from zero again.";
		erase.addEventListener("click", () => eraseCount(reader));
		row.append(count, erase);
		panel.append(row);
	}

	heading("Step by");
	chips("granularity", [
		["word", "Word"], ["line", "Line"], ["sentence", "Sentence"], ["paragraph", "Paragraph"],
	]);

	heading("Highlight");
	chips("style", STYLES);
	{
		const row = make("div", "sfz-row");
		const name = make("label", null, "Colour");
		const input = doc.createElement("input");
		input.type = "color";
		input.value = String(pref("color"));
		name.addEventListener("click", () => input.click());
		input.addEventListener("input", () => setPref("color", input.value));
		row.append(name, input);
		panel.append(row);
	}
	slider("opacity", "Strength", 5, 90);
	slider("padding", "Breathing room", 0, 200);
	toggle("behind", "Keep the ink on top", "Blends the highlight with the page so the glyphs stay at full strength instead of being covered.");

	heading("Scrolling");
	chips("autoScroll", [
		["never", "Never", "The page never moves on its own."],
		["offscreen", "If off screen", "Only scrolls when the unit has left the view entirely."],
		["always", "Always", "Keeps the unit at the margin on every step."],
	]);
	slider("scrollMargin", "Keep clear of top", 0, 60);

	heading("Sentences");
	toggle("mergeDisplay", "Equations join the sentence");
	toggle("copyUnit", `${onMac() ? "⌘C" : "Ctrl+C"} copies the step`,
		"With nothing selected, the copy key puts the sentence the ruler is on on the clipboard.");

	heading("Clicking the page");
	chips("clickMoves", [
		["click", "Moves the ruler", "A click on a sentence puts the ruler there."],
		["mod-click", `${onMac() ? "⌘" : "Ctrl"}-click moves it`, "Only a modified click moves the ruler; a plain click is the reader's own."],
		["off", "Does nothing", "The ruler is moved by the keys alone."],
	]);

	toggle("resumeRuler", "Comes back with the document",
		"A document you were reading with the ruler on has it on again when you open it, on the sentence you left.");

	heading("Turn the ruler on and off with");
	chips("toggleKey", TOGGLE_KEYS.map(([value, spec]) => [value, keyLabel(spec), spec
		? `Press ${keyLabel(spec)} instead of clicking the button.`
		: "No shortcut; the button turns it on and off."]));

	heading("Back to the ruler");
	chips("jumpKey", JUMP_KEYS.map(([value, spec]) => [value, keyLabel(spec), spec
		? `Press ${keyLabel(spec)} to scroll back to the sentence the ruler is on, without moving it.`
		: "No shortcut; nothing listens for one."]));

	if (readAloudOf(reader)) {
		heading("Trade places with read-aloud");
		chips("readAloudKey", READ_ALOUD_KEYS.map(([value, pair]) => [value, readAloudKeyLabel(pair), pair
			? `${keyLabel(pair.ruler)} brings the ruler to read-aloud; ${keyLabel(pair.voice)} sends read-aloud to the ruler.`
			: "No shortcuts; the buttons above still work."]));
		toggle("followReadAloud", "Follow read-aloud",
			"While the ruler is on, it moves to each sentence as read-aloud reaches it.");
	}

	heading("Annotate with");
	chips("annotateKey", ANNOTATE_KEYS.map(([value, spec]) => [value, keyLabel(spec), spec
		? `Press ${keyLabel(spec)} to mark what the ruler is on — or what you have selected — as a Zotero annotation.`
		: "No shortcut; nothing listens for one."]));

	// Only where Zotero reads aloud at all. Each is one move, not a link.
	const ra = readAloudOf(reader);
	if (ra) {
		heading("Read aloud");
		const row = make("div", "sfz-chips");
		const action = (label, title, enabled, run) => {
			const b = make("button", "sfz-chip", label);
			b.title = title;
			b.disabled = !enabled;
			b.addEventListener("click", () => { closeMenu(); run(); });
			row.append(b);
		};
		const keys = readAloudKeySpec();
		action("Ruler → read-aloud", "Move the ruler to the sentence read-aloud is on."
			+ (keys ? ` (${keyLabel(keys.ruler)})` : ""),
			!!readAloudPlace(reader), () => rulerToReadAloud(reader, doc, buttonOf(reader)));
		action("Read-aloud → ruler", ra.manager.active
			? "Move read-aloud to the sentence the ruler is on. A paused read-aloud stays paused."
				+ (keys ? ` (${keyLabel(keys.voice)})` : "")
			: "Start reading aloud from the sentence the ruler is on."
				+ (keys ? ` (${keyLabel(keys.voice)})` : ""),
		sessions.has(reader), () => readAloudToRuler(reader));
		panel.append(row);
	}

	const diagnostics = make("button", "sfz-chip sfz-diag", "Copy page diagnostics");
	diagnostics.title = "How this page was read, for reporting a mis-highlight.";
	diagnostics.addEventListener("click", () => copyDiagnostics(reader, diagnostics));
	panel.append(diagnostics);

	const foot = make("p", "sfz-foot");
	const spec = annotateKeySpec();
	foot.append(
		doc.createTextNode("Step with "),
		make("kbd", null, "["), doc.createTextNode(" and "), make("kbd", null, "]"),
		...(spec ? [doc.createTextNode(", annotate with "), make("kbd", null, keyLabel(spec))] : []),
		doc.createTextNode(". Right-click the ruler button for this menu."),
		make("span", "sfz-version", version ? ` v${version}` : ""),
	);
	panel.append(foot);
	return panel;
}

// Dump how the current page was read, onto the clipboard. One click beats
// several rounds of guessing at a screenshot.
async function copyDiagnostics(reader, button) {
	const v = viewerOf(reader);
	if (!v) {
		const dv = domViewOf(reader);
		if (dv) copyDomDiagnostics(reader, dv, button);
		return;
	}
	const session = sessions.get(reader);
	const pageIndex = session ? session.pageIndex : Math.max(0, (v.viewer.currentPageNumber || 1) - 1);
	let report = `Sentence Focus ${version || "?"} — page ${pageIndex + 1}\n`;
	try {
		const data = Cu.waiveXrays(await v.pdf.getPageData(Cu.cloneInto({ pageIndex }, v.win)));
		report += describePage(data.chars, data.viewBox || [0, 0, 612, 792], { mergeDisplay: !!pref("mergeDisplay") });
	} catch (e) {
		report += `could not read the page: ${e}`;
	}
	let copied = false;
	try {
		Zotero.Utilities.Internal.copyTextToClipboard(report);
		copied = true;
	} catch (e) {
		Zotero.debug("Sentence Focus diagnostics:\n" + report);
	}
	if (button) {
		button.textContent = copied ? "Copied to clipboard" : "Written to the debug log";
		button.disabled = true;
	}
}

// The same, for a book: the section's blocks and the units found in them.
function copyDomDiagnostics(reader, dv, button) {
	const session = sessions.get(reader);
	const probe = session && session.kind === "dom" ? session : { reader, blocks: new Map(), units: new Map() };
	let section = probe.section;
	if (!Number.isInteger(section)) {
		const start = dv.view.flow && dv.view.flow.startRange;
		section = start ? sectionIndexOf(dv, start.startContainer) : 0;
	}
	let report = `Sentence Focus ${version || "?"} — ${reader.type || "document"}, section ${section + 1} of ${sectionRoots(dv).length}, by ${granularity()}\n`;
	try {
		const blocks = blocksOf(probe, section);
		report += `blocks ${blocks.length}\n`;
		for (const block of blocks) {
			report += `\n¶ ${block.text.slice(0, 200)}\n`;
			for (const unit of blockUnits(block, granularity() === "line" ? "sentence" : granularity())) report += `  · ${unit.text}\n`;
		}
	} catch (e) {
		report += `could not read the section: ${e}`;
	}
	let copied = false;
	try {
		Zotero.Utilities.Internal.copyTextToClipboard(report);
		copied = true;
	} catch (e) {
		Zotero.debug("Sentence Focus diagnostics:\n" + report);
	}
	if (button) {
		button.textContent = copied ? "Copied to clipboard" : "Written to the debug log";
		button.disabled = true;
	}
}

function openMenu(doc, btn, reader) {
	closeMenu();
	injectMenuCSS(doc);
	const panel = buildMenu(doc, reader);
	doc.body.append(panel);

	// Anchor under the button, pulled back inside the window if it would spill.
	const anchor = btn.getBoundingClientRect();
	const width = panel.offsetWidth || 240;
	const left = Math.max(6, Math.min(anchor.left, (doc.documentElement.clientWidth || width) - width - 6));
	panel.style.left = `${left}px`;
	panel.style.top = `${anchor.bottom + 6}px`;

	const onDown = (e) => { if (!panel.contains(e.target) && e.target !== btn) closeMenu(); };
	const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } };
	// The PDF sits in a nested iframe, so clicks and keys there never reach the
	// reader document; both have to be listened to for dismissal to work.
	const v = viewerOf(reader) || domViewOf(reader);
	const docs = [doc, v && v.doc].filter((d, i, a) => d && a.indexOf(d) === i);
	for (const d of docs) {
		d.addEventListener("pointerdown", onDown, true);
		d.addEventListener("keydown", onKey, true);
	}
	openMenuPanel = {
		el: panel,
		reader,
		cleanup: () => {
			for (const d of docs) {
				d.removeEventListener("pointerdown", onDown, true);
				d.removeEventListener("keydown", onKey, true);
			}
		},
	};
}

// --- surviving an update ---------------------------------------------------

// Updating a plugin stops the old copy and starts the new one; the reader tabs
// that are open are not reloaded. Two things would otherwise be lost until the
// tab was closed and opened again: the button, and the ruler itself.
//
// Zotero asks plugins for their toolbar buttons when a reader's toolbar is
// mounted — which for an already-open tab happened before this copy of the
// plugin existed, and nothing asks again. So the button is put into the part
// of the toolbar Zotero keeps for plugins, the way Zotero's own `append`
// does: one `section` of our own inside `custom-sections`.
//
// Nothing is lost if the toolbar is rebuilt later: that empties the whole of
// `custom-sections` and asks every plugin again, and the button comes back
// through the ordinary event.
function toolbarSection(reader) {
	try {
		const doc = reader._iframeWindow.document;
		return doc.querySelector(".toolbar .custom-sections");
	} catch (e) {
		return null;
	}
}

function refreshOpenToolbars() {
	let readers = [];
	try { readers = Zotero.Reader._readers || []; } catch (e) { return; }
	for (const reader of readers) {
		try {
			const holder = toolbarSection(reader);
			// A tab still loading has no toolbar yet; when it mounts it will
			// ask, and the event will find us.
			if (!holder || holder.querySelector("[data-sfz-button]")) continue;
			const doc = holder.ownerDocument;
			const section = doc.createElement("div");
			section.className = "section";
			holder.append(section);
			renderButton({ reader, doc, append: (el) => section.append(el) });
		} catch (e) {
			Zotero.debug("Sentence Focus: could not put the button back - " + e);
		}
	}
}

// Where the ruler was, per document. Kept in one preference, as a list of at
// most SPOT_LIMIT places keyed by library and item key — the item's own key,
// not its database id, which is local to this copy of the library.
//
// What is stored is an anchor rather than an index: the n-th sentence of a
// page is not the same sentence after a step size changes or an update reads
// the page differently, but the box it occupied, or the selector Zotero's own
// annotations use, still points at it.
const SPOT_LIMIT = 50;
const SPOT_BYTES = 32 * 1024;
const SPOT_TEXT = 80;

function spotKey(reader) {
	try {
		const item = reader._item;
		if (item && item.key) return `${item.libraryID || 1}/${item.key}`;
	} catch (e) { /* an older reader shape */ }
	const id = reader && reader.itemID;
	return id == null ? null : String(id);
}

function readSpots() {
	try {
		const all = JSON.parse(String(pref("resume") || "") || "{}");
		return (all && typeof all === "object") ? all : {};
	} catch (e) {
		return {};                    // unreadable is the same as nothing read yet
	}
}

// Newest first, capped by count and by size: a list of places to carry on from
// is only worth what is still recent, and a preference is not a database.
function writeSpots(all) {
	const kept = {};
	let size = 2;
	for (const [key, spot] of Object.entries(all).sort((a, b) => (b[1].at || 0) - (a[1].at || 0))) {
		if (Object.keys(kept).length >= SPOT_LIMIT) break;
		const cost = JSON.stringify(key).length + JSON.stringify(spot).length + 2;
		if (size + cost > SPOT_BYTES) break;
		kept[key] = spot;
		size += cost;
	}
	setPref("resume", Object.keys(kept).length ? JSON.stringify(kept) : "");
}

function spotOf(session) {
	const unit = session.kind === "dom" ? currentDomUnit(session) : currentUnit(session);
	if (!unit) return null;
	const common = { text: String(unit.text || "").slice(0, SPOT_TEXT), g: granularity(), at: Date.now() };
	if (session.kind !== "dom") {
		return {
			kind: "pdf",
			page: session.pageIndex,
			// Rounded, and only the first few: this is for finding the line
			// again, not for drawing it.
			rects: unit.rects.slice(0, 6).map((r) => r.map((n) => Math.round(n * 10) / 10)),
			...common,
		};
	}
	const dv = domViewOf(session.reader);
	if (!dv) return null;
	let selector = null;
	try {
		// The same selector an annotation would carry — a CFI in a book, a
		// path and offsets in a saved page — so it survives a page turn, a
		// change of font size, and everything else that moves the text.
		const range = rangeOf(dv.doc, unit);
		if (dv.view.toSelector) selector = JSON.parse(JSON.stringify(dv.view.toSelector(range)));
	} catch (e) { /* the section moved under us; the text still anchors it */ }
	return { kind: "dom", section: session.section, selector, ...common };
}

// `on` is whether the ruler should come back by itself: true when it was
// running and something else stopped it — a tab closed, Zotero quit, the
// plugin updated — and false when it was switched off deliberately.
function saveSpot(session, on) {
	const key = spotKey(session.reader);
	if (!key) return;
	const spot = spotOf(session);
	if (!spot) return;
	spot.on = !!on;
	const all = readSpots();
	all[key] = spot;
	writeSpots(all);
}

function spotFor(reader) {
	const key = spotKey(reader);
	return (key && readSpots()[key]) || null;
}

// Saving on every step would write the preference file as fast as the key
// repeats. Saving a couple of seconds after the last one costs nothing and
// loses at most a sentence if Zotero is killed rather than quit.
function noteSpot(session) {
	let win = null;
	try { win = session.reader._iframeWindow; } catch (e) { win = null; }
	if (!win || !win.setTimeout) { saveSpot(session, true); return; }
	if (session.spotTimer) { try { win.clearTimeout(session.spotTimer); } catch (e) { /* gone */ } }
	session.spotTimer = win.setTimeout(() => {
		session.spotTimer = 0;
		if (live(session)) saveSpot(session, true);
	}, 2000);
}

// How well a unit's boxes cover the ones that were saved. Rectangles are in
// the page's own coordinates, so this survives zooming and rotation of the
// view; a unit that has moved on the page scores nothing and the text decides.
function boxOverlap(a, b) {
	let total = 0;
	for (const r of a) {
		for (const q of b) {
			const w = Math.min(r[2], q[2]) - Math.max(r[0], q[0]);
			const h = Math.min(r[3], q[3]) - Math.max(r[1], q[1]);
			if (w > 0 && h > 0) total += w * h;
		}
	}
	return total;
}

function bestUnit(units, spot) {
	let best = -1, score = 0;
	if (spot && spot.rects && spot.rects.length) {
		for (let i = 0; i < units.length; i++) {
			const overlap = boxOverlap(units[i].rects, spot.rects);
			if (overlap > score) { score = overlap; best = i; }
		}
	}
	if (best >= 0) return best;
	const text = String((spot && spot.text) || "").trim().slice(0, 30);
	if (text) {
		const found = units.findIndex((u) => u.text.startsWith(text));
		if (found >= 0) return found;
	}
	// Nothing matched — the document changed, or it is being read a different
	// way. The top of the saved box is still roughly where the eye was.
	if (spot && spot.rects && spot.rects.length) {
		const top = maxBy(spot.rects, (r) => r[3]);
		let near = 0, gap = Infinity;
		for (let i = 0; i < units.length; i++) {
			const d = Math.abs(units[i].top - top);
			if (d < gap) { gap = d; near = i; }
		}
		return near;
	}
	return 0;
}

// Put the ruler back where the document was left; `restore` is startSession's.
async function restorePdfSpot(session, spot, restore) {
	const page = Math.max(0, spot.page | 0);
	const units = await unitsAt(session, page);
	if (!live(session)) return;
	if (!units.length) { await focusPage(session, session.pageIndex, "visible"); return; }
	session.pageIndex = page;
	session.unitIndex = bestUnit(units, spot);
	paint(session, restore === "scroll");
	prefetch(session);
	if (restore !== "note") return;
	const v = viewerOf(session.reader);
	const pv = v && pageViewOf(v, page);
	const unit = currentUnit(session);
	const container = v && v.doc.getElementById("viewerContainer");
	const box = pv && unit && unitClientBox(pv, unit);
	const view = container && container.getBoundingClientRect();
	if (!box || !view || (box.bottom > view.top && box.top < view.bottom)) return;
	const label = (pv && pv.pageLabel) || String(page + 1);
	noteAway(session, `The ruler is on page ${label}.`);
}

function restoreDomSpot(session, spot, restore) {
	const dv = domViewOf(session.reader);
	if (!dv) return;
	if (Number.isInteger(spot.section)) session.section = spot.section;
	const units = domUnitsAt(session, session.section);
	if (!units.length) { focusDomVisible(session); return; }
	let index = -1;
	let range = null;
	try {
		if (spot.selector && dv.view.toDisplayedRange) {
			range = dv.view.toDisplayedRange(cloneForReader(session.reader, spot.selector));
		}
	} catch (e) { /* the selector points at text this book no longer has */ }
	if (range) {
		for (let i = 0; i < units.length; i++) {
			try {
				if (rangeOf(dv.doc, units[i]).comparePoint(range.startContainer, range.startOffset) === 0) {
					index = i;
					break;
				}
			} catch (e) { /* a node that has gone */ }
		}
	}
	if (index < 0) {
		const text = String(spot.text || "").trim().slice(0, 30);
		if (text) index = units.findIndex((u) => u.text.startsWith(text));
	}
	if (index < 0) { focusDomVisible(session); return; }
	session.unitIndex = index;
	paintDom(session, restore === "scroll");
	if (restore !== "note") return;
	// A book has no page numbers to give, only which way the ruler lies.
	let where = null;
	try {
		const renderer = dv.view.renderers && dv.view.renderers[session.section];
		const r = rangeOf(dv.doc, currentDomUnit(session)).getBoundingClientRect();
		const W = dv.win.innerWidth, H = dv.win.innerHeight;
		if (renderer && !renderer.mounted) where = "elsewhere";
		else if (r.bottom <= 0 || r.right <= 0) where = "back";
		else if (r.top >= H || r.left >= W) where = "ahead";
	} catch (e) { /* the unit's nodes went while this ran */ }
	if (!where) return;
	noteAway(session, where === "elsewhere" ? "The ruler is elsewhere in the book."
		: `The ruler is further ${where === "back" ? "back" : "on"} in the book.`);
}

// Tells you the ruler came back out of sight, and the two ways out of that:
// bring it here, or go there.
function noteAway(session, lead) {
	const btn = session.btn && session.btn.isConnected ? session.btn : null;
	flash(session, awayText(lead, clickMoves(), jumpKeySpec()),
		btn ? btn.getBoundingClientRect() : null, 6000);
}

function awayText(lead, clickMode, jumpSpec) {
	const here = clickMode === "click" ? "Click a sentence here to bring it over"
		: clickMode === "mod-click" ? `${onMac() ? "⌘" : "Ctrl"}-click a sentence here to bring it over`
		: "";
	const there = jumpSpec ? `${keyLabel(jumpSpec)} goes to it` : "";
	const rest = [here, there].filter(Boolean).join("; ");
	return rest ? `${lead} ${rest}.` : lead;
}

// --- trading places with read-aloud ------------------------------------------

// Zotero's read-aloud keeps a place of its own. Either can be sent, once, to
// where the other is; and the ruler can be set to follow read-aloud.
function readAloudOf(reader) {
	try {
		const internal = reader._internalReader;
		const manager = internal && internal._enableReadAloud && internal._readAloudManager;
		return manager ? { internal, manager } : null;
	} catch (e) {
		return null;             // an older reader, from before read-aloud
	}
}

// The sentence being spoken, or the one it was paused on: a PDF position
// ({ pageIndex, rects }) or, in a book, the selector an annotation would carry.
function readAloudPlace(reader) {
	const ra = readAloudOf(reader);
	if (!ra || !ra.manager.active) return null;
	const segment = ra.manager.activeSegment;
	let position = segment && segment.sourcePosition;
	if (!position) try { position = ra.internal._state.readAloudState.savedPosition; } catch (e) { /* none yet */ }
	return position ? { position, text: String((segment && segment.text) || "") } : null;
}

// The first unit read-aloud's boxes cover at least half of — the first word or
// line of the spoken sentence when the ruler steps finer, the sentence itself
// when the two split alike. A ruler stepping coarser covers more than it is
// covered, and then the unit that shares the most with it is the one holding it.
function readAloudUnit(units, rects) {
	for (let i = 0; i < units.length; i++) {
		const area = units[i].rects.reduce((sum, r) => sum + Math.abs((r[2] - r[0]) * (r[3] - r[1])), 0);
		if (area > 0 && boxOverlap(units[i].rects, rects) >= area / 2) return i;
	}
	return bestUnit(units, { rects });
}

function rulerToReadAloud(reader, doc, btn) {
	const place = readAloudPlace(reader);
	if (!place) return;
	let session = sessions.get(reader);
	if (!session) {
		session = startSession(reader, doc, btn, "quiet");
		setButtonState(btn, !!session);
		if (!session) return;
	}
	// Queued behind whatever the ruler is doing, a restore on switching on
	// included, so it is the last word.
	enqueue(session, () => moveToReadAloud(session, place, true));
}

// `insist` scrolls to the ruler whatever the scrolling setting says: asked
// for, it is a jump. Following, it is reading, and scrolls as stepping would.
async function moveToReadAloud(session, place, insist) {
	if (session.kind === "dom") { domToReadAloud(session, place, insist); return; }
	const page = place.position.pageIndex | 0;
	const rects = Array.from(place.position.rects || [], (r) => Array.from(r, Number));
	const units = await unitsAt(session, page);
	if (!live(session) || !units.length) return;
	session.pageIndex = page;
	session.unitIndex = readAloudUnit(units, rects);
	paint(session, true, insist);
	prefetch(session);
}

// Zotero says nothing when read-aloud moves on to the next sentence, so a
// running ruler looks four times a second, and moves only when the sentence
// has changed — between sentences, [ and ] are still yours. An open annotating
// panel holds the ruler where it is.
function followReadAloud(session) {
	let win = null;
	try { win = session.reader._iframeWindow; } catch (e) { return; }
	if (!win || !win.setInterval) return;
	const tick = () => {
		if (!live(session) || !pref("followReadAloud") || annotateOpenFor(session)) {
			session.followed = null;
			return;
		}
		const place = readAloudPlace(session.reader);
		if (!place) return;
		// By what it says and where, not by object: what the reader hands
		// across may not be the same wrapper twice.
		const key = placeKey(place);
		if (key === session.followed) return;
		session.followed = key;
		enqueue(session, () => moveToReadAloud(session, place, false));
	};
	const timer = win.setInterval(tick, 250);
	session.handlers.push(() => { try { win.clearInterval(timer); } catch (e) { /* the tab went */ } });
}

function placeKey(place) {
	const p = place.position;
	let at = "";
	try { at = p.value || `${p.pageIndex}:${Array.from(p.rects[0] || [], (n) => Math.round(n)).join(",")}`; } catch (e) { /* no rects */ }
	return `${at}|${place.text}`;
}

function domToReadAloud(session, place, insist) {
	const dv = domViewOf(session.reader);
	if (!dv) return;
	let range = null;
	try {
		range = dv.view.toDisplayedRange(cloneForReader(session.reader, place.position));
	} catch (e) { /* a section read-aloud has and the view has not laid out */ }
	if (!range) return;
	const section = sectionIndexOf(dv, range.startContainer);
	const units = domUnitsAt(session, section);
	for (let k = 0; k < units.length; k++) {
		let inside = false;
		try {
			inside = rangeOf(dv.doc, units[k]).comparePoint(range.startContainer, range.startOffset) === 0;
		} catch (e) { continue; }
		if (inside) {
			session.section = section;
			session.unitIndex = k;
			paintDom(session, true, insist);
			return;
		}
	}
}

// Read-aloud from the ruler's unit. A paused read-aloud stays paused — moving
// it is not asking it to speak — and one that is off starts there, the way
// Zotero's own "Read aloud from here" does.
function readAloudToRuler(reader) {
	const ra = readAloudOf(reader);
	const session = sessions.get(reader);
	if (!ra || !session) return;
	let position = null;
	if (session.kind === "dom") {
		const dv = domViewOf(reader);
		const unit = currentDomUnit(session);
		if (!dv || !unit || !dv.view.toSelector) return;
		try { position = JSON.parse(JSON.stringify(dv.view.toSelector(rangeOf(dv.doc, unit)))); } catch (e) { return; }
	} else {
		const unit = currentUnit(session);
		if (!unit || !unit.rects.length) return;
		position = { pageIndex: session.pageIndex, rects: unit.rects.map((r) => r.slice(0, 4)) };
	}
	if (!position) return;
	const paused = ra.manager.active && ra.manager.paused;
	try {
		ra.internal.startReadAloudAtPosition(cloneForReader(reader, position));
		if (paused) ra.manager.pause();
	} catch (e) {
		Zotero.debug("Sentence Focus: read-aloud would not move - " + e);
	}
}

// A document that was being read with the ruler on gets it back when it is
// opened again — unless that has been turned off, in which case the place is
// still remembered and turning the ruler on goes there.
function autoStart(reader, doc, btn) {
	const win = doc.defaultView;
	let tries = 0;
	const attempt = () => {
		if (stopped || sessions.has(reader) || !btn.isConnected) return;
		// The toolbar is built before the document in it is loaded, so this
		// waits for a view rather than asking for one that is not there yet.
		if (viewerOf(reader) || domViewOf(reader)) {
			const session = startSession(reader, doc, btn, "scroll");
			setButtonState(btn, !!session);
			return;
		}
		if (++tries < 30 && win && win.setTimeout) win.setTimeout(attempt, 500);
	};
	attempt();
}

// --- plugin entry points ---------------------------------------------------

// Closing a reader tab fires no event we can hang a teardown on, so sessions
// whose view has gone are swept whenever any reader toolbar is built.
function sweepClosedReaders() {
	for (const reader of [...sessions.keys()]) {
		if (!viewerOf(reader) && !domViewOf(reader)) stopSession(reader);
	}
}

// The toolbar mark: a band over the line it covers, the full stop that ends
// that line, and the rest of the paragraph left pale around it. Drawn rather
// than written, and in `currentColor`, so it follows the reader's theme the
// way Zotero's own toolbar icons do.
function rulerMark(doc) {
	const svg = doc.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 16 16");
	svg.setAttribute("width", "16");
	svg.setAttribute("height", "16");
	svg.setAttribute("fill", "none");
	svg.setAttribute("aria-hidden", "true");
	svg.style.display = "block";
	const shape = (name, attrs) => {
		const el = doc.createElementNS(SVG_NS, name);
		for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
		el.setAttribute("fill", "currentColor");
		svg.append(el);
	};
	shape("rect", { x: 2, y: 2.6, width: 12, height: 1.5, rx: 0.75, opacity: 0.38 });
	shape("rect", { x: 1.2, y: 6, width: 13.6, height: 4.6, rx: 1.4, opacity: 0.22 });
	shape("rect", { x: 2.8, y: 7.5, width: 7.4, height: 1.7, rx: 0.85 });
	shape("circle", { cx: 12.3, cy: 8.35, r: 1 });
	shape("rect", { x: 2, y: 12.4, width: 7.5, height: 1.5, rx: 0.75, opacity: 0.38 });
	return svg;
}

function renderButton(event) {
	const { reader, doc, append } = event;
	sweepClosedReaders();
	const btn = doc.createElement("button");
	btn.className = "toolbar-button";
	btn.dataset.sfzButton = "1";       // so a second copy is not added beside it
	btn.title = "Sentence focus — click to turn on, [ and ] to step, right-click for settings";
	btn.append(rulerMark(doc));
	btn.style.cssText = "cursor:pointer;background:none;border:none;display:flex;align-items:center;justify-content:center;";
	const existing = sessions.get(reader);
	if (existing) existing.btn = btn;      // the old toolbar went away with its tab
	setButtonState(btn, !!existing);
	const spot = existing ? null : spotFor(reader);
	btn.addEventListener("click", (e) => {
		// Modifier-click opens the settings too: right-click is awkward on a
		// trackpad, and this is the button people will already be aiming at.
		if (e.altKey || e.ctrlKey || e.metaKey) { openMenu(doc, btn, reader); return; }
		toggle(reader, doc, btn);
	});
	btn.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		e.stopPropagation();
		openMenu(doc, btn, reader);
	});

	sweepRefs(buttons);
	if (typeof WeakRef === "function") buttons.add(new WeakRef(btn));
	append(btn);
	watchToggleKey(reader, doc);
	if (spot && spot.on && pref("resumeRuler")) autoStart(reader, doc, btn);
}

// What each preference costs to change. Style and colour are read on every
// paint, so they only need a repaint. Step size keeps the cached pages — they
// hold every granularity — but the current index means something different
// afterwards, so the ruler is re-placed on what is on screen. Only a change to
// the analysis itself throws the cache away. Scrolling and click behaviour are
// read where they are used and need nothing at all.
const PREF_EFFECT = {
	style: "paint", color: "paint", opacity: "paint", behind: "paint", padding: "paint",
	granularity: "refocus",
	mergeDisplay: "reanalyse",
	autoScroll: "none", scrollMargin: "none", clickMoves: "none",
	annotateKey: "none", annotateColor: "none", annotateType: "none", copyUnit: "none",
	jumpKey: "none", toggleKey: "none", readAloudKey: "none", followReadAloud: "none", countReading: "none",
	resumeRuler: "none", resume: "none",
};

function applyPrefEffect(effect) {
	sweepClosedReaders();
	// Everything already analysed was analysed under the old setting, whether
	// or not a ruler happens to be switched on in that tab at the moment.
	if (effect === "reanalyse") pageCache.clear();
	for (const session of sessions.values()) {
		if (session.kind === "dom") {
			enqueue(session, () => (effect === "paint" ? paintDom(session, false) : focusDomVisible(session)));
			continue;
		}
		if (effect === "paint") { paint(session, false); continue; }
		if (effect === "reanalyse") session.inflight.clear();
		enqueue(session, () => focusPage(session, session.pageIndex, "visible"));
	}
}

let prefObservers = [];
let version = "";
let stopped = false;

// Clicking the page was a checkbox until v0.29. Someone who had turned it off
// meant it, so carry that across rather than quietly switching clicking back on.
function migrateClickPref() {
	try {
		if (Zotero.Prefs.get(PREF("clickMoves"), true) !== undefined) return;
		const old = Zotero.Prefs.get(PREF("followClick"), true);
		if (old === undefined) return;
		if (old === false) Zotero.Prefs.set(PREF("clickMoves"), "off", true);
		Zotero.Prefs.clear(PREF("followClick"), true);
	} catch (e) { /* nothing to carry over */ }
}

function startup({ id, version: pluginVersion, rootURI }) {
	version = pluginVersion || "";
	stopped = false;
	Zotero.debug(`Sentence Focus ${version} starting`);
	migrateClickPref();
	Zotero.SentenceFocus = { PREF, DEFAULTS, version };
	for (const [key, effect] of Object.entries(PREF_EFFECT)) {
		if (effect === "none") continue;
		try {
			prefObservers.push(Zotero.Prefs.registerObserver(PREF(key), () => applyPrefEffect(effect), true));
		} catch (e) { /* observer registration is a nicety */ }
	}
	Zotero.PreferencePanes.register({
		pluginID: id,
		src: rootURI + "prefs.xhtml",
		scripts: [rootURI + "prefs.js"],
		stylesheets: [rootURI + "prefs.css"],
		label: "Sentence Focus",
	}).then((paneID) => {
		// The plugin may have been disabled while this was in flight; a pane
		// left registered would open a script whose plugin is gone.
		if (stopped) { try { Zotero.PreferencePanes.unregister(paneID); } catch (e) { /* already gone */ } return; }
		prefPane = paneID;
	}, (e) => Zotero.debug("Sentence Focus: prefs pane failed to register - " + e));

	onRenderToolbar = (event) => renderButton(event);
	Zotero.Reader.registerEventListener("renderToolbar", onRenderToolbar, id);
	// Tabs that were open before this copy of the plugin started.
	refreshOpenToolbars();
}

function shutdown() {
	stopped = true;
	closeMenu();
	closeAnnotate();
	for (const reader of [...sessions.keys()]) stopSession(reader, true);
	for (const ref of buttons) {
		const el = ref.deref();
		if (el) try { el.remove(); } catch (e) { /* tab gone */ }
	}
	buttons.clear();
	for (const off of [...keyWatchOffs]) off();
	keyWatchOffs.clear();
	dropInjectedStyles();
	pageCache.clear();
	for (const o of prefObservers) {
		try { Zotero.Prefs.unregisterObserver(o); } catch (e) { /* already gone */ }
	}
	prefObservers = [];
	if (prefPane) Zotero.PreferencePanes.unregister(prefPane);
	prefPane = null;
	delete Zotero.SentenceFocus;
	if (onRenderToolbar && Zotero.Reader.unregisterEventListener) {
		Zotero.Reader.unregisterEventListener("renderToolbar", onRenderToolbar);
	}
	onRenderToolbar = null;
}

function install() {}
function uninstall() {}

// node-only: lets test.js drive the pure analysis; a no-op inside Zotero.
if (typeof module !== "undefined") {
	module.exports = {
		materialize, charsToLines, sameVisualLine, detectColumns, assignColumns, markFurniture,
		classifyLine, isCentred, linesToBlocks, joinContinuations, buildBlockText, typicalLineGap, LIST_LABEL_RE,
		CLAUSE_END_RE,
		splitSentences, isBoundary, prevToken, rectsForChars, boundingArea, mergeBoxes, segmentPage, colIndexFor,
		analysePage, describePage, markEquationNumbers, cacheFor, pageCache, CACHE_DOCS,
		absorbDisplayRows, displayRows, displayBand,
		lineRanges, wordRanges, GRANULARITIES,
		solidColor, toPercent, toUserBox, pageAspect, padBoxes, PADDING, mergeTiny, blendFor,
		pageLuminance, CSS, STYLES,
		countRead, eraseCount, showCount,
		blockText, textUnits, collectBlocks, blockUnits, domViewOf,
		ANNOTATE_KEYS, ANNOTATION_COLORS, ANNOTATION_TYPES, annotateKeyPressed, keyLabel,
		annotateColor, annotateType, placeAnnotate, copyKeyPressed, CLICK_MODES,
		JUMP_KEYS, jumpKeyPressed, TOGGLE_KEYS, toggleKeyPressed,
		READ_ALOUD_KEYS, readAloudKeyPressed,
		growSpan, spanned, looksOf, keptWords, rectsOverlap, trimRun,
		sessions, spotKey, readSpots, writeSpots, saveSpot, spotFor, bestUnit, awayText, panelLetter, bracketStep, lookOf,
		SPOT_LIMIT, SPOT_BYTES, readAloudUnit, placeKey,
	};
}
