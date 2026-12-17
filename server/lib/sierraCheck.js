// server/lib/sierraCheck.js
// Auto-check for the NOCTI Practice Run (year2/nocti-practice-run.html): the
// Sierra Sprouts site a student builds from the storyboard in 3 hours. It reads
// the student's uploaded sierra-sprouts folder and scores the same 31 items, with
// the same points, as the self-score on the page and the teacher rubric PDF
// (5 jobs = 23 + 25 + 11 + 29 + 12 = 100, the NOCTI 4750 performance weights).
//
// No browser runs on the class server, so nothing is rendered. The HTML is parsed
// (htmlparser2) and style.css is parsed (postcss); each CSS check finds the real
// element on the student's page (the h1 in their header, the links in their nav,
// a th in their table...) and works out which of their rules apply to it, with
// classes, ids, nesting, specificity, rule order, inheritance, shorthands
// (background, font, border, margin...) and var() custom properties. That way a
// student who styles ".site-title" instead of "header h1" still gets credit.
//
// Most items have parts; points are split across the parts (half points allowed).
// A few items need a person's eye (is the alt text really descriptive, was the
// client's text copied exactly, do the event dates make sense): those parts are
// still scored, but the item is flagged `review` with notes so the teacher can
// change the points on the review page (admin/tools/nocti-practical.html).
// The "0 errors in the W3C validator" items use a local check for the common
// errors the validator reports (unclosed or stray tags, duplicate ids, missing
// alt, bad width values, spaces in paths, labels pointing nowhere...). It is not
// the full W3C validator, so those items always carry a note saying so.
'use strict';
const fs = require('fs');
const path = require('path');
const { parseDocument } = require('htmlparser2');
const postcss = require('postcss');

const PAGES = ['template', 'index', 'about', 'plots', 'events', 'volunteer', 'newsletter'];
const NAV_LINKS = ['index.html', 'about.html', 'plots.html', 'events.html', 'volunteer.html', 'newsletter.html'];
// final mode (WD2 semester final 12/15, teacher): Jobs 1-2 only, nav pages need not exist yet,
// #fbf1ee counts as cream (the handwriting font made 7 look like 1), the CSS word tomato = half credit.
const MODE = { final: false };
const C = { darkGreen: '#2f5d3a', leaf: '#7bb661', tomato: '#d64933', cream: '#fbf7ee', gray: '#2b2b2b', white: '#ffffff' };
const COLOR_NAME = { '#2f5d3a': 'dark green', '#7bb661': 'leaf green', '#d64933': 'tomato red', '#fbf7ee': 'cream', '#2b2b2b': 'dark gray', '#ffffff': 'white', '#000000': 'black' };

// ---------------------------------------------------------------- client text
const TEXT = {
    siteName: 'Sierra Sprouts Community Garden',
    tagline: 'Grow food. Grow friends. Grow Carson City.',
    footer: '© 2027 Sierra Sprouts Community Garden, Carson City, NV',
    homeTitle: 'Home | Sierra Sprouts Community Garden',
    homeH2: 'Welcome to Sierra Sprouts',
    homeP1: 'Sierra Sprouts is a community garden in Carson City. Neighbors rent a garden plot, share tools and water, and learn to grow food in the high desert.',
    homeP2: "New gardeners are always welcome. You don't need experience, just a little time each week. Sign up for our monthly newsletter",
    signUp: 'Sign up for our monthly newsletter',
    story: 'Sierra Sprouts started in 2019 when twelve neighbors turned an empty lot into six raised beds. Today the garden has 40 plots, a tool shed, a compost station, and a shaded picnic area.',
    mission: 'We help Carson City families grow fresh, affordable food, learn from each other, and give extra produce to the local food bank.',
    quote: 'I had never grown anything but a cactus. Last summer my family ate tomatoes from our own plot every week.',
    cite: 'Rosa M.',
    caption: 'Plot sizes and prices, 2027 season',
    headers: ['Plot Size', 'Dimensions', 'Season Price', 'Best For'],
    rows: [
        ['Small', '4 ft x 8 ft', '$35', 'Herbs and salad greens'],
        ['Medium', '8 ft x 8 ft', '$55', "A family's summer vegetables"],
        ['Large', '10 ft x 12 ft', '$80', 'Squash, corn and pumpkins'],
        ['Accessible raised bed', '4 ft x 6 ft, 30 in. tall', '$35', 'Gardening from a chair or without bending']
    ],
    discount: 'Students and seniors get $10 off any plot.',
    events: [
        { name: 'Spring Planting Day', date: 'Saturday, April 10, 9:00 AM to noon', desc: 'Help us plant the shared herb beds and get your own plot ready. Seeds and snacks provided.' },
        { name: 'Composting 101', date: 'Thursday, May 6, 6:00 PM', desc: 'Learn how to turn kitchen scraps into rich soil. Bring a jar to take home finished compost.' },
        { name: 'Harvest Potluck', date: 'Saturday, September 18, 5:00 PM', desc: 'Bring a dish made with something you grew. Prizes for the biggest zucchini.' }
    ],
    tomatoCaption: "Last year's tomato harvest",
    jobs: ['Water the shared herb beds', 'Turn the compost pile', "Teach a kids' gardening class", 'Deliver extra produce to the food bank'],
    volCaption: 'Saturday morning volunteers',
    email: 'volunteer@sierrasprouts.example',
    action: 'https://sierrasprouts.example/subscribe',
    legend: 'What do you want to hear about?',
    interests: ['Planting tips', 'Events', 'Recipes']
};

// Same item text and points as the page's self-score (year2/nocti-practice-run.html).
const JOBS = [
    { name: 'Job 1: Template and Navigation', items: [
        ['j1_folder', 'Folder set up: sierra-sprouts with css and images folders; every file name lowercase, no spaces', 3],
        ['j1_head', 'template.html has the doctype, html lang="en", charset, viewport and a title', 4],
        ['j1_link', 'template.html links css/style.css with a relative path', 3],
        ['j1_header', 'Header: logo with alt text, site name in an h1, and the tagline', 4],
        ['j1_nav', 'Nav: all 6 links with relative paths, and each one opens the right page', 5],
        ['j1_main', 'main area, plus a footer with the copyright line', 2],
        ['j1_valid', 'template.html has 0 errors in the W3C validator', 2]] },
    { name: 'Job 2: One CSS File', items: [
        ['j2_one', 'Every page links the one css/style.css; no style="" attributes or <style> tags anywhere', 4],
        ['j2_body', 'body: Verdana, cream background, dark gray text, margin 0', 3],
        ['j2_heads', 'h1, h2 and h3 in Georgia; h1 cream, h2 dark green', 3],
        ['j2_bars', 'Header and footer dark green with cream text; nav leaf green', 3],
        ['j2_links', 'Link states in order (:link, :visited, :hover, :active), hover is tomato red, plus a :focus style', 5],
        ['j2_quote', 'blockquote: tomato red left border, italic', 2],
        ['j2_article', 'article: white card with a leaf green border and padding', 2],
        ['j2_table', 'table: collapsed borders, dark green header row with cream text', 2],
        ['j2_valid', 'style.css passes the W3C CSS validator', 1]] },
    { name: 'Job 3: Home Page', items: [
        ['j3_title', 'index.html made from the template, title "Home | Sierra Sprouts Community Garden"', 2],
        ['j3_text', 'Heading and both paragraphs, copied exactly from the client', 3],
        ['j3_img', 'garden.png with descriptive alt text, width and height', 3],
        ['j3_link', 'The newsletter link opens newsletter.html', 2],
        ['j3_valid', 'index.html has 0 errors in the W3C validator', 1]] },
    { name: 'Job 4: Four Content Pages', items: [
        ['j4_about', 'about.html: Our Story and Our Mission sections with h3s, testimonial in a blockquote with cite', 6],
        ['j4_plots', 'plots.html: table with caption, thead, tbody, th scope="col", all 4 rows, then the discount line', 8],
        ['j4_events', 'events.html: 3 articles (h3, date, description) and tomatoes.png in a figure with figcaption', 7],
        ['j4_volunteer', 'volunteer.html: bulleted list of 4 jobs, volunteers.png in a figure with figcaption, mailto link', 6],
        ['j4_same', 'All 4 pages have their own title and the same header, nav and footer', 2]] },
    { name: 'Job 5: Newsletter Form', items: [
        ['j5_form', 'form action="https://sierrasprouts.example/subscribe" method="post"', 2],
        ['j5_labels', 'Every box has a matching label (for = id) and a name', 3],
        ['j5_required', 'First name and email required; email is type="email"', 3],
        ['j5_zip', 'ZIP code takes exactly 5 numbers (pattern + title)', 2],
        ['j5_fieldset', 'Interest checkboxes in a fieldset with a legend, and a Subscribe submit button', 2]] }
];
const ITEM_KEYS = JOBS.flatMap(j => j.items.map(i => i[0]));
const ITEM_PTS = Object.fromEntries(JOBS.flatMap(j => j.items.map(i => [i[0], i[2]])));

// ------------------------------------------------------------------ text utils
const norm = s => String(s ?? '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const lc = s => norm(s).toLowerCase();
const short = (s, n = 90) => { s = norm(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function words(s) { return lc(s).replace(/[^a-z0-9$' ]/g, ' ').split(' ').filter(Boolean); }
function similarity(a, b) { // word overlap (Dice), 0..1
    const A = words(a), B = words(b);
    if (!A.length || !B.length) return 0;
    const counts = new Map(); A.forEach(w => counts.set(w, (counts.get(w) || 0) + 1));
    let both = 0; B.forEach(w => { const n = counts.get(w); if (n) { both++; counts.set(w, n - 1); } });
    return (2 * both) / (A.length + B.length);
}
// What changed between the client's words and the student's (for the review notes).
function wordDiff(expected, found) {
    const e = norm(expected).split(' '), f = norm(found).split(' ');
    const missing = e.filter(w => !f.includes(w)), extra = f.filter(w => !e.includes(w));
    const parts = [];
    if (missing.length) parts.push(`missing/changed: "${missing.slice(0, 6).join(' ')}"`);
    if (extra.length) parts.push(`typed instead: "${extra.slice(0, 6).join(' ')}"`);
    return parts.join('; ') || 'spacing or punctuation differs';
}

// ------------------------------------------------------------------- DOM utils
const isEl = n => n && n.type === 'tag' || n && (n.type === 'script' || n.type === 'style');
function children(n) { return (n.children || []).filter(isEl); }
function all(root, test) {
    const out = [];
    (function walk(n) { for (const c of n.children || []) { if (isEl(c)) { if (test(c)) out.push(c); walk(c); } } })(root);
    return out;
}
const byTag = (root, tag) => root ? all(root, e => e.name === tag) : [];
const first = (root, tag) => byTag(root, tag)[0] || null;
const attr = (e, a) => e && e.attribs && Object.prototype.hasOwnProperty.call(e.attribs, a) ? e.attribs[a] : null;
function text(n) {
    if (!n) return '';
    if (n.type === 'text') return n.data;
    if (n.type === 'comment' || n.name === 'script' || n.name === 'style') return '';
    return (n.children || []).map(text).join(n.name === 'br' ? ' ' : '');
}
function blockText(n) { // text with a space between block elements, so "<h3>A</h3><p>B</p>" reads "A B"
    if (!n) return '';
    if (n.type === 'text') return n.data;
    if (n.type === 'comment' || n.name === 'script' || n.name === 'style') return '';
    return ' ' + (n.children || []).map(blockText).join('') + ' ';
}
function ancestors(e) { const out = []; let p = e.parent; while (p && p.type !== 'root') { out.push(p); p = p.parent; } return out; }
const hasAncestor = (e, tag) => ancestors(e).some(a => a.name === tag);
function relPath(v) { // "./css/style.css" -> "css/style.css"; absolute or rooted paths stay as they are
    let s = String(v || '').trim();
    while (s.startsWith('./')) s = s.slice(2);
    return s;
}
const isRelative = v => { const s = String(v || '').trim(); return !!s && !/^([a-z]+:|\/|\\|#)/i.test(s); };

// ------------------------------------------------------------------ colors
const NAMED = { white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500',
    gray: '#808080', grey: '#808080', darkgreen: '#006400', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', tomato: '#ff6347', cream: null,
    beige: '#f5f5dc', ivory: '#fffff0', linen: '#faf0e6', seashell: '#fff5ee', snow: '#fffafa', whitesmoke: '#f5f5f5', floralwhite: '#fffaf0',
    oldlace: '#fdf5e6', forestgreen: '#228b22', seagreen: '#2e8b57', olivedrab: '#6b8e23', yellowgreen: '#9acd32', limegreen: '#32cd32',
    lightgreen: '#90ee90', crimson: '#dc143c', firebrick: '#b22222', orangered: '#ff4500', dimgray: '#696969', dimgrey: '#696969',
    silver: '#c0c0c0', maroon: '#800000', navy: '#000080', olive: '#808000', purple: '#800080', teal: '#008080', lime: '#00ff00',
    aqua: '#00ffff', fuchsia: '#ff00ff', brown: '#a52a2a', darkslategray: '#2f4f4f', darkolivegreen: '#556b2f' };
const hex2 = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
function hslToHex(h, s, l) {
    s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return '#' + hex2(f(0) * 255) + hex2(f(8) * 255) + hex2(f(4) * 255);
}
function normColor(v) {
    const s = String(v || '').trim().toLowerCase();
    if (!s) return null;
    if (s === 'transparent') return 'transparent';
    let m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
        const h = m[1];
        if (h.length === 3 || h.length === 4) return '#' + h.slice(0, 3).split('').map(c => c + c).join('') + (h.length === 4 && h[3] === '0' ? '' : '');
        if (h.length === 6) return '#' + h;
        if (h.length === 8) return h.slice(6) === '00' ? 'transparent' : '#' + h.slice(0, 6);
        return null;
    }
    m = s.match(/^rgba?\(([^)]*)\)$/);
    if (m) {
        const p = m[1].split(/[\s,\/]+/).filter(Boolean);
        if (p.length < 3) return null;
        const ch = p.slice(0, 3).map(x => x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x));
        if (ch.some(isNaN)) return null;
        if (p[3] !== undefined && parseFloat(p[3]) === 0) return 'transparent';
        return '#' + ch.map(hex2).join('');
    }
    m = s.match(/^hsla?\(([^)]*)\)$/);
    if (m) {
        const p = m[1].split(/[\s,\/]+/).filter(Boolean);
        if (p.length < 3) return null;
        return hslToHex(parseFloat(p[0]), parseFloat(p[1]), parseFloat(p[2]));
    }
    return NAMED[s] || null;
}
function splitTokens(v) { // split on spaces, but keep rgb( a, b, c ) together
    const out = []; let cur = '', depth = 0;
    for (const ch of String(v || '')) {
        if (ch === '(') depth++;
        if (ch === ')') depth = Math.max(0, depth - 1);
        if (/\s/.test(ch) && !depth) { if (cur) out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
}
function colorIn(v) { for (const t of splitTokens(v)) { const c = normColor(t.replace(/,$/, '')); if (c) return c; } return null; }
const colorName = c => COLOR_NAME[c] || c || 'nothing set';

// ------------------------------------------------------------------ CSS model
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
const SIDES = ['top', 'right', 'bottom', 'left'];
const isLength = t => /^-?(\d*\.?\d+)(px|em|rem|%|pt|vw|vh|vmin|vmax|ch|ex|cm|mm|in)?$/i.test(t) || /^(thin|medium|thick)$/i.test(t);
function boxSides(v) { // "1px 2px" -> [top, right, bottom, left]
    const t = splitTokens(v);
    if (t.length === 1) return [t[0], t[0], t[0], t[0]];
    if (t.length === 2) return [t[0], t[1], t[0], t[1]];
    if (t.length === 3) return [t[0], t[1], t[2], t[1]];
    return t.slice(0, 4);
}
function parseBorder(v) {
    const out = {};
    for (const t of splitTokens(v)) {
        if (BORDER_STYLES.has(t.toLowerCase())) out.style = t.toLowerCase();
        else if (isLength(t)) out.width = t.toLowerCase();
        else { const c = normColor(t); if (c) out.color = c; }
    }
    if (out.style && out.width === undefined) out.width = 'medium';
    if (out.style && out.color === undefined) out.color = 'currentcolor';
    if (!out.style) out.style = 'none';
    return out;
}
// One declaration -> the longhand properties the checks read.
function expand(prop, value) {
    const v = String(value).trim(), out = [];
    const add = (p, x) => out.push([p, x]);
    switch (prop) {
        case 'background': {
            const lower = v.toLowerCase();
            const c = colorIn(v);
            add('background-color', c || (/\bnone\b|\btransparent\b/.test(lower) || !c ? (lower === 'inherit' ? 'inherit' : 'transparent') : 'transparent'));
            break;
        }
        case 'font': {
            const m = v.match(/(?:^|\s)(?:\d*\.?\d+(?:px|em|rem|%|pt|vw|vh)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)(?:\s*\/\s*\S+)?\s+(.+)$/i);
            if (m) add('font-family', m[1]);
            add('font-style', /\b(italic|oblique)\b/i.test(v.split(/\d/)[0] || '') ? (v.match(/\b(italic|oblique)\b/i)[1].toLowerCase()) : 'normal');
            break;
        }
        case 'margin': case 'padding': boxSides(v).forEach((x, i) => add(`${prop}-${SIDES[i]}`, x)); break;
        case 'border': { const b = parseBorder(v); SIDES.forEach(s => { add(`border-${s}-width`, b.width); add(`border-${s}-style`, b.style); add(`border-${s}-color`, b.color); }); break; }
        case 'border-top': case 'border-right': case 'border-bottom': case 'border-left': {
            const b = parseBorder(v), s = prop.slice(7);
            add(`border-${s}-width`, b.width); add(`border-${s}-style`, b.style); add(`border-${s}-color`, b.color); break;
        }
        case 'border-width': case 'border-style': case 'border-color': {
            const kind = prop.slice(7); boxSides(v).forEach((x, i) => add(`border-${SIDES[i]}-${kind}`, kind === 'color' ? (normColor(x) || x) : x.toLowerCase())); break;
        }
        case 'outline': { const b = parseBorder(v); add('outline-style', b.style); add('outline-width', b.width); add('outline-color', b.color); break; }
        default: add(prop, v);
    }
    return out;
}
function mediaApplies(params) { // desktop screen about 1280px wide
    const p = String(params || '').toLowerCase();
    if (/\bprint\b/.test(p) && !/\bscreen\b/.test(p)) return false;
    let ok = true;
    p.replace(/\(\s*(min|max)-width\s*:\s*(\d*\.?\d+)(px|em|rem)?\s*\)/g, (_, k, n, u) => {
        const px = parseFloat(n) * (u === 'em' || u === 'rem' ? 16 : 1);
        if (k === 'min' && 1280 < px) ok = false;
        if (k === 'max' && 1280 > px) ok = false;
        return _;
    });
    return ok;
}

// --- selectors: type, #id, .class, [attr], [attr=val], a few pseudo-classes; combinators ' ' > + ~
const DYNAMIC = new Set(['link', 'visited', 'hover', 'active', 'focus', 'focus-visible', 'focus-within', 'any-link']);
const STRUCTURAL = new Set(['first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'root']);
function parseSelector(raw) {
    const s = String(raw).trim();
    const sel = { raw: s, parts: [], spec: [0, 0, 0], bad: false };
    let i = 0, comb = null, cur = null;
    const newCompound = () => { cur = { tag: null, id: null, classes: [], attrs: [], pseudos: [], pseudoEl: false, comb }; sel.parts.push(cur); comb = null; };
    while (i < s.length) {
        const ch = s[i];
        if (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~') {
            let c = ' ';
            while (i < s.length && /[\s>+~]/.test(s[i])) { if (s[i] !== ' ' && !/\s/.test(s[i])) c = s[i]; i++; }
            if (cur && i < s.length) { comb = c; cur = null; }
            continue;
        }
        if (!cur) newCompound();
        if (ch === '*') { i++; continue; }
        if (ch === '#' || ch === '.') {
            const m = s.slice(i + 1).match(/^-?[_a-zA-Z0-9\u00a0-\uffff][-_a-zA-Z0-9\u00a0-\uffff]*/);
            if (!m) { sel.bad = true; break; }
            if (ch === '#') { cur.id = m[0]; sel.spec[0]++; } else { cur.classes.push(m[0]); sel.spec[1]++; }
            i += 1 + m[0].length; continue;
        }
        if (ch === '[') {
            const end = s.indexOf(']', i); if (end < 0) { sel.bad = true; break; }
            const m = s.slice(i + 1, end).match(/^\s*([-\w:]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(i)?)?\s*$/);
            if (!m) { sel.bad = true; break; }
            cur.attrs.push({ name: m[1].toLowerCase(), op: m[2] || null, val: m[3] ?? m[4] ?? m[5] ?? null, ci: !!m[6] });
            sel.spec[1]++; i = end + 1; continue;
        }
        if (ch === ':') {
            const isEl2 = s[i + 1] === ':';
            const m = s.slice(i + (isEl2 ? 2 : 1)).match(/^[-a-zA-Z]+/);
            if (!m) { sel.bad = true; break; }
            const name = m[0].toLowerCase();
            i += (isEl2 ? 2 : 1) + m[0].length;
            if (s[i] === '(') { sel.bad = true; break; } // :not(), :nth-child(), :is()... not supported: rule is skipped
            if (isEl2 || ['before', 'after', 'first-line', 'first-letter', 'placeholder', 'marker', 'selection'].includes(name)) { cur.pseudoEl = true; sel.spec[2]++; continue; }
            if (!DYNAMIC.has(name) && !STRUCTURAL.has(name)) { sel.bad = true; break; }
            cur.pseudos.push(name); sel.spec[1]++; continue;
        }
        const m = s.slice(i).match(/^[a-zA-Z][a-zA-Z0-9-]*/);
        if (!m) { sel.bad = true; break; }
        cur.tag = m[0].toLowerCase(); sel.spec[2]++; i += m[0].length;
    }
    if (!sel.parts.length) sel.bad = true;
    return sel;
}
function prevEl(e) { let p = e.prev; while (p && !isEl(p)) p = p.prev; return p; }
function matchCompound(c, e, states) {
    if (!e || !isEl(e)) return false;
    if (c.pseudoEl) return false;
    if (c.tag && e.name !== c.tag) return false;
    if (c.id && attr(e, 'id') !== c.id) return false;
    if (c.classes.length) { const cl = String(attr(e, 'class') || '').split(/\s+/); if (!c.classes.every(x => cl.includes(x))) return false; }
    for (const a of c.attrs) {
        const v = attr(e, a.name);
        if (v === null) return false;
        if (a.op) {
            const x = a.ci ? v.toLowerCase() : v, y = a.ci ? String(a.val).toLowerCase() : String(a.val);
            if (a.op === '=' && x !== y) return false;
            if (a.op === '~=' && !x.split(/\s+/).includes(y)) return false;
            if (a.op === '^=' && !x.startsWith(y)) return false;
            if (a.op === '$=' && !x.endsWith(y)) return false;
            if (a.op === '*=' && !x.includes(y)) return false;
            if (a.op === '|=' && !(x === y || x.startsWith(y + '-'))) return false;
        }
    }
    for (const p of c.pseudos) {
        if (p === 'root') { if (e.name !== 'html') return false; continue; }
        if (STRUCTURAL.has(p)) {
            const sibs = children(e.parent || { children: [] });
            const same = sibs.filter(x => x.name === e.name);
            if (p === 'first-child' && sibs[0] !== e) return false;
            if (p === 'last-child' && sibs[sibs.length - 1] !== e) return false;
            if (p === 'only-child' && sibs.length !== 1) return false;
            if (p === 'first-of-type' && same[0] !== e) return false;
            if (p === 'last-of-type' && same[same.length - 1] !== e) return false;
            continue;
        }
        const isLink = (e.name === 'a' || e.name === 'area') && attr(e, 'href') !== null;
        if ((p === 'link' || p === 'any-link') && !(isLink && (p === 'any-link' || !states.has('visited')))) return false;
        if (p === 'link' && !states.has('link')) return false;
        if (p === 'any-link' && !isLink) return false;
        if (p === 'visited' && !(isLink && states.has('visited'))) return false;
        if (p === 'hover' && !states.has('hover')) return false;
        if (p === 'active' && !states.has('active')) return false;
        if ((p === 'focus' || p === 'focus-visible') && !states.has('focus')) return false;
        if (p === 'focus-within' && !states.has('focus')) return false;
    }
    return true;
}
const NO_STATE = new Set();
function matchSelector(sel, e, states) {
    if (sel.bad) return false;
    const parts = sel.parts;
    function from(idx, el, st) {
        if (!matchCompound(parts[idx], el, st)) return false;
        if (idx === 0) return true;
        const comb = parts[idx].comb || ' ';
        if (comb === '>') return from(idx - 1, el.parent, NO_STATE);
        if (comb === '+') return from(idx - 1, prevEl(el), NO_STATE);
        if (comb === '~') { let p = prevEl(el); while (p) { if (from(idx - 1, p, NO_STATE)) return true; p = prevEl(p); } return false; }
        let p = el.parent; // descendant
        while (p && p.type !== 'root') { if (from(idx - 1, p, NO_STATE)) return true; p = p.parent; }
        return false;
    }
    return from(parts.length - 1, e, states);
}

const INHERITED = new Set(['color', 'font-family', 'font-style', 'font-size', 'font-weight', 'line-height', 'text-align', 'visibility', 'list-style-type', 'border-collapse', 'cursor']);
const INITIAL = { color: '#000000', 'background-color': 'transparent', 'font-family': 'serif', 'font-style': 'normal', 'border-collapse': 'separate', 'outline-style': 'none' };

function buildCss(cssText) {
    const model = { rules: [], vars: {}, error: null, ok: false };
    if (!cssText) return model;
    let root;
    try { root = postcss.parse(cssText); } catch (e) {
        // A browser skips a broken rule and keeps reading; do the same: keep each
        // "selector { declarations }" piece that reads on its own.
        model.error = { line: e.line || null, message: e.reason || e.message };
        const pieces = cssText.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(x => (x.match(/\{/g) || []).length === 1)
            .filter(x => { try { postcss.parse(x + '}'); return true; } catch (er) { return false; } });
        try { root = postcss.parse(pieces.map(x => x + '}').join('\n')); } catch (er) { return model; }
    }
    model.ok = true;
    const isRootish = r => (r.selectors || []).map(parseSelector).some(s => !s.bad && s.parts.length === 1 && (s.parts[0].tag === 'html' || s.parts[0].tag === 'body' || s.parts[0].pseudos.includes('root') || (!s.parts[0].tag && !s.parts[0].classes.length && !s.parts[0].id)));
    root.walkRules(rule => { if (isRootish(rule)) rule.each(d => { if (d.type === 'decl' && d.prop.startsWith('--')) model.vars[d.prop.toLowerCase()] = d.value; }); });
    let order = 0;
    root.walkRules(rule => {
        let p = rule.parent, applies = true;
        while (p && p.type !== 'root') {
            if (p.type === 'atrule') {
                const n = p.name.toLowerCase();
                if (n === 'media') applies = applies && mediaApplies(p.params);
                else if (n !== 'supports' && n !== 'layer') applies = false; // @keyframes, @font-face...
            }
            p = p.parent;
        }
        if (!applies) return;
        const selectors = (rule.selectors || []).map(parseSelector);
        const decls = [];
        rule.each(d => {
            if (d.type !== 'decl') return;
            const prop = d.prop.toLowerCase();
            if (prop.startsWith('--')) return;
            for (const [lp, lv] of expand(prop, resolveVars(model, d.value))) decls.push({ prop: lp, value: lv, important: !!d.important, order: order++, source: d.prop });
        });
        model.rules.push({ selectors, decls, line: rule.source && rule.source.start ? rule.source.start.line : null, raw: rule.selector });
    });
    return model;
}
function resolveVars(model, v, depth = 0) {
    if (depth > 5 || !/var\(/.test(String(v))) return v;
    return resolveVars(model, String(v).replace(/var\(\s*(--[-\w]+)\s*(?:,\s*([^)]*))?\)/g, (_, name, fb) => model.vars[name.toLowerCase()] ?? fb ?? ''), depth + 1);
}
// The value of one property on one element, as the browser would work it out.
function declared(model, e, prop, states) {
    let best = null;
    for (const r of model.rules) {
        const decls = r.decls.filter(d => d.prop === prop);
        if (!decls.length) continue;
        let spec = null;
        for (const s of r.selectors) if (matchSelector(s, e, states)) { if (!spec || cmpSpec(s.spec, spec) > 0) spec = s.spec; }
        if (!spec) continue;
        for (const d of decls) {
            const cand = { value: d.value, important: d.important, spec, order: d.order };
            if (!best || cmpCand(cand, best) > 0) best = cand;
        }
    }
    return best ? resolveVars(model, best.value) : null;
}
const cmpSpec = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
const cmpCand = (a, b) => (Number(a.important) - Number(b.important)) || cmpSpec(a.spec, b.spec) || (a.order - b.order);
function computed(model, e, prop, states = NO_STATE) {
    if (!e || !isEl(e)) return INITIAL[prop] ?? null;
    let v = declared(model, e, prop, states);
    const lower = v === null ? null : String(v).trim().toLowerCase();
    if (lower === 'inherit' || (v === null && INHERITED.has(prop))) {
        return e.parent && e.parent.type !== 'root' ? computed(model, e.parent, prop, NO_STATE) : (INITIAL[prop] ?? null);
    }
    if (v === null || lower === 'initial' || lower === 'unset') return INITIAL[prop] ?? null;
    if (prop === 'color' || prop.endsWith('-color')) {
        if (lower === 'currentcolor') return computed(model, e, 'color', states);
        return normColor(v) || colorIn(v) || lower;
    }
    return String(v).trim();
}
function bgOf(model, e, stopAt) { // the background you actually see behind e
    let n = e;
    while (n && isEl(n)) {
        const c = computed(model, n, 'background-color');
        if (c && c !== 'transparent') return c;
        if (stopAt && stopAt.includes(n.name)) break;
        n = n.parent;
    }
    return 'transparent';
}
const fontHas = (v, name) => String(v || '').toLowerCase().replace(/["']/g, '').split(',').map(x => x.trim()).includes(name);
const isZero = v => /^-?0*\.?0+(px|em|rem|%|pt|vw|vh)?$/i.test(String(v || '').trim());
const pxVal = v => { const m = String(v || '').trim().match(/^(\d*\.?\d+)(px)?$/i); return m ? parseFloat(m[1]) : (String(v).trim() === 'medium' ? 3 : String(v).trim() === 'thin' ? 1 : String(v).trim() === 'thick' ? 5 : NaN); };
const hasWidth = v => { const s = String(v || '').trim(); return !!s && !isZero(s); };
// A stand-in element, when the student's pages don't have one (no h3 anywhere, say).
function synth(tag, parent) {
    const node = { type: 'tag', name: tag, attribs: {}, children: [], parent: parent || null, prev: null, next: null };
    return node;
}

// ------------------------------------------------------------ HTML "validator"
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'option', 'optgroup', 'colgroup', 'rt', 'rp', 'html', 'head', 'body']);
const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const OBSOLETE = new Set(['center', 'font', 'big', 'strike', 'tt', 'frame', 'frameset', 'marquee', 'blink', 'acronym', 'applet', 'basefont', 'dir', 'isindex']);
const OBSOLETE_ATTR = { align: true, bgcolor: true, valign: true, cellpadding: 'table', cellspacing: 'table', border: 'img' };
function validateHtml(src) {
    const errors = [];
    const err = (idx, msg) => { if (errors.length < 25) errors.push({ line: src.slice(0, idx).split('\n').length, message: msg }); };
    if (!/^\s*(<!--[\s\S]*?-->\s*)*<!doctype\s+html\s*>/i.test(src)) err(0, 'Missing <!DOCTYPE html> at the very top.');
    const stack = [], ids = new Map();
    const labelFors = [];
    let titles = 0;
    const re = /<!--[\s\S]*?(?:-->|$)|<!doctype[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/gi;
    let m;
    const top = () => stack[stack.length - 1];
    while ((m = re.exec(src))) {
        if (!m[2]) { if (m[0].startsWith('<!--') && !m[0].endsWith('-->')) err(m.index, 'A comment <!-- is never closed with -->.'); continue; }
        const closing = !!m[1], tag = m[2].toLowerCase(), attrText = m[3] || '', idx = m.index;
        if (!closing) {
            if (OBSOLETE.has(tag)) err(idx, `The <${tag}> element is obsolete. Use CSS instead.`);
            // implied end tags (all valid)
            if (CLOSES_P.has(tag) && stack.some(s => s.tag === 'p')) { while (stack.length && top().tag !== 'p' && OPTIONAL_END.has(top().tag)) stack.pop(); if (top() && top().tag === 'p') stack.pop(); }
            if (tag === 'li' && stack.some(s => s.tag === 'li') && !['ul', 'ol', 'menu'].includes(top() && top().tag)) { while (stack.length && top().tag !== 'li' && OPTIONAL_END.has(top().tag)) stack.pop(); if (top() && top().tag === 'li') stack.pop(); }
            if ((tag === 'td' || tag === 'th') && top() && (top().tag === 'td' || top().tag === 'th')) stack.pop();
            if (tag === 'tr') { while (top() && ['td', 'th', 'tr'].includes(top().tag)) stack.pop(); }
            if (['thead', 'tbody', 'tfoot'].includes(tag)) { while (top() && ['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'].includes(top().tag)) stack.pop(); }
            if ((tag === 'dt' || tag === 'dd') && top() && (top().tag === 'dt' || top().tag === 'dd')) stack.pop();
            if (tag === 'option' && top() && top().tag === 'option') stack.pop();
            if (top() && (top().tag === 'ul' || top().tag === 'ol') && !['li', 'script', 'template'].includes(tag)) err(idx, `<${tag}> can't go straight inside <${top().tag}>. Put it inside an <li>.`);
            if (tag === 'li' && !stack.some(s => ['ul', 'ol', 'menu'].includes(s.tag))) err(idx, '<li> must be inside a <ul> or <ol>.');
            if (tag === 'a' && stack.some(s => s.tag === 'a')) err(idx, 'A link <a> is inside another link.');
            if (tag === 'title') titles++;
            // attributes
            const attrs = {}, seen = new Set();
            attrText.replace(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g, (_, n, a, b, c) => {
                const name = n.toLowerCase();
                if (seen.has(name)) err(idx, `<${tag}> has the attribute ${name} twice.`);
                seen.add(name); attrs[name] = a ?? b ?? c ?? '';
                return _;
            });
            for (const [a, onlyTag] of Object.entries(OBSOLETE_ATTR)) if (a in attrs && (onlyTag === true || onlyTag === tag)) err(idx, `The ${a} attribute on <${tag}> is obsolete. Use CSS instead.`);
            if ('id' in attrs) {
                if (/\s/.test(attrs.id) || attrs.id === '') err(idx, `Bad id "${attrs.id}": ids can't be empty or have spaces.`);
                else if (ids.has(attrs.id)) err(idx, `Duplicate id "${attrs.id}".`);
                ids.set(attrs.id, tag);
            }
            if (tag === 'img') {
                if (!('alt' in attrs)) err(idx, '<img> is missing its alt attribute.');
                if (!('src' in attrs) || !attrs.src.trim()) err(idx, '<img> is missing its src.');
            }
            for (const wh of ['width', 'height']) if (wh in attrs && ['img', 'video', 'canvas', 'iframe', 'input', 'source', 'embed', 'object'].includes(tag) && !/^\d+$/.test(attrs[wh].trim())) err(idx, `Bad value "${attrs[wh]}" for ${wh} on <${tag}>: use a plain number (no px).`);
            for (const u of ['href', 'src']) if (u in attrs && /[ \\]/.test(attrs[u].trim()) && !/^mailto:/i.test(attrs[u])) err(idx, `Bad ${u} "${attrs[u]}": a path can't have spaces or backslashes.`);
            if (tag === 'label' && attrs.for) labelFors.push({ idx, id: attrs.for });
            if (VOID.has(tag)) continue;
            if (tag === 'script' || tag === 'style') { // skip their contents
                const end = src.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
                if (end < 0) { err(idx, `<${tag}> is never closed.`); break; }
                re.lastIndex = end; stack.push({ tag, idx }); continue;
            }
            if (m[4]) continue; // <div/> (self-closing syntax on a normal element: treated as an open tag by browsers, but keep it simple)
            stack.push({ tag, idx });
        } else {
            if (VOID.has(tag)) { err(idx, `</${tag}> is not allowed: <${tag}> has no end tag.`); continue; }
            const at = stack.map(s => s.tag).lastIndexOf(tag);
            if (at < 0) { if (!['html', 'head', 'body', 'p', 'li', 'td', 'th', 'tr'].includes(tag) || tag === 'p') err(idx, `Stray end tag </${tag}>: there is no open <${tag}> to close.`); continue; }
            while (stack.length - 1 > at) { const open = stack.pop(); if (!OPTIONAL_END.has(open.tag)) err(open.idx, `<${open.tag}> is never closed (found </${tag}> first).`); }
            stack.pop();
        }
    }
    for (const open of stack) if (!OPTIONAL_END.has(open.tag)) err(open.idx, `<${open.tag}> is never closed.`);
    if (!titles) err(0, 'The <head> needs a <title>.');
    if (titles > 1) err(0, 'There is more than one <title>.');
    for (const l of labelFors) { const t = ids.get(l.id); if (!t || !['input', 'select', 'textarea', 'button', 'meter', 'output', 'progress'].includes(t)) err(l.idx, `<label for="${l.id}"> doesn't match the id of any box.`); }
    return errors;
}

// ------------------------------------------------------------- CSS "validator"
const KNOWN_PROPS = new Set(('align-content align-items align-self all animation animation-delay animation-direction animation-duration animation-fill-mode animation-iteration-count animation-name animation-play-state animation-timing-function appearance aspect-ratio backdrop-filter backface-visibility background background-attachment background-blend-mode background-clip background-color background-image background-origin background-position background-position-x background-position-y background-repeat background-size block-size border border-block border-bottom border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width border-collapse border-color border-image border-inline border-left border-left-color border-left-style border-left-width border-radius border-right border-right-color border-right-style border-right-width border-spacing border-style border-top border-top-color border-top-left-radius border-top-right-radius border-top-style border-top-width border-width bottom box-shadow box-sizing break-inside caption-side caret-color clear clip-path color column-count column-gap columns content counter-increment counter-reset cursor direction display empty-cells filter flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap float font font-family font-feature-settings font-kerning font-size font-stretch font-style font-variant font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end grid-column-gap grid-column-start grid-gap grid-row grid-row-end grid-row-gap grid-row-start grid-template grid-template-areas grid-template-columns grid-template-rows height hyphens inline-size inset isolation justify-content justify-items justify-self left letter-spacing line-height list-style list-style-image list-style-position list-style-type margin margin-block margin-bottom margin-inline margin-left margin-right margin-top max-height max-width min-height min-width mix-blend-mode object-fit object-position opacity order outline outline-color outline-offset outline-style outline-width overflow overflow-wrap overflow-x overflow-y padding padding-block padding-bottom padding-inline padding-left padding-right padding-top place-content place-items place-self pointer-events position quotes resize right rotate row-gap scale scroll-behavior scroll-margin scroll-padding tab-size table-layout text-align text-decoration text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness text-indent text-overflow text-shadow text-transform text-underline-offset top transform transform-origin transition transition-delay transition-duration transition-property transition-timing-function translate unicode-bidi user-select vertical-align visibility white-space width will-change word-break word-spacing word-wrap writing-mode z-index accent-color font-display src').split(' '));
const NEEDS_UNIT = /^(width|height|min-width|max-width|min-height|max-height|margin(-top|-right|-bottom|-left)?|padding(-top|-right|-bottom|-left)?|font-size|top|right|bottom|left|gap|row-gap|column-gap|border(-top|-right|-bottom|-left)?-width|border-radius|letter-spacing|word-spacing|text-indent|outline-width|outline-offset)$/;
const COLOR_PROPS = /^(color|background-color|border(-top|-right|-bottom|-left)?-color|outline-color|text-decoration-color|caret-color|accent-color)$/;
function validateCss(cssText) {
    const errors = [];
    const err = (line, msg) => { if (errors.length < 25) errors.push({ line, message: msg }); };
    let root;
    try { root = postcss.parse(cssText); } catch (e) { err(e.line || null, `CSS error (${e.reason || e.message}): look for a missing } or ;.`); return errors; }
    root.walkDecls(d => {
        const prop = d.prop.toLowerCase(), v = String(d.value).trim(), line = d.source && d.source.start ? d.source.start.line : null;
        if (prop.startsWith('--') || prop.startsWith('-webkit-') || prop.startsWith('-moz-') || prop.startsWith('-ms-')) return;
        if (d.parent && d.parent.type === 'atrule' && d.parent.name === 'font-face') return;
        if (!KNOWN_PROPS.has(prop)) { err(line, `"${d.prop}" is not a CSS property (spelling?).`); return; }
        if (!v) { err(line, `${d.prop} has no value.`); return; }
        if (/[:;{]/.test(v.replace(/url\([^)]*\)/g, '').replace(/"[^"]*"|'[^']*'/g, ''))) { err(line, `${d.prop}: "${short(v, 40)}" looks like a missing semicolon.`); return; }
        if (/var\(/.test(v)) return;
        if (NEEDS_UNIT.test(prop)) for (const t of splitTokens(v)) if (/^-?\d*\.?\d+$/.test(t) && parseFloat(t) !== 0) err(line, `${d.prop}: ${t} needs a unit (like ${t}px).`);
        if (COLOR_PROPS.test(prop) && !/^(inherit|initial|unset|transparent|currentcolor)$/i.test(v) && !normColor(v)) err(line, `${d.prop}: "${v}" is not a color.`);
        if (prop === 'font-family' && /^\d/.test(v)) err(line, `font-family: "${v}" is not a font name.`);
    });
    root.walkRules(r => { if (!r.nodes || !r.nodes.length) return; if (/^\s*$/.test(r.selector)) err(r.source && r.source.start ? r.source.start.line : null, 'A rule has no selector.'); });
    return errors;
}

// --------------------------------------------------------------- the files
const SKIP = /^(\.ds_store|thumbs\.db|desktop\.ini)$|^\._/i;
function listFiles(dir, base = '', depth = 0, out = []) {
    if (depth > 4 || out.length > 400) return out;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
    for (const e of entries) {
        if (SKIP.test(e.name)) continue;
        const rel = base ? `${base}/${e.name}` : e.name;
        if (e.isDirectory()) { out.push({ rel, dir: true }); listFiles(path.join(dir, e.name), rel, depth + 1, out); }
        else out.push({ rel, dir: false, size: (() => { try { return fs.statSync(path.join(dir, e.name)).size; } catch (x) { return 0; } })() });
    }
    return out;
}
// The student's site folder inside their uploads: sierra-sprouts if it's there,
// otherwise the folder that looks most like it (has the pages and a css folder).
function findSiteFolder(uploadsDir) {
    const cands = [];
    (function walk(dir, rel, depth) {
        if (depth > 3) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        const names = entries.map(e => e.name.toLowerCase());
        const pages = PAGES.filter(p => names.includes(`${p}.html`)).length;
        // Only a Sierra Sprouts folder counts: a student's uploads also hold their other
        // projects (a portfolio with index.html and css/ must never be scored as this).
        const sierraName = /sierra/i.test(path.basename(dir));
        const sierraText = () => ['template', 'index', 'about', 'newsletter'].some(p => names.includes(`${p}.html`) && /sierra\s*sprouts/i.test(readText(path.join(dir, `${p}.html`)) || ''));
        if (pages && (sierraName || sierraText())) {
            const score = pages + (names.includes('css') ? 2 : 0) + (path.basename(dir) === 'sierra-sprouts' ? 10 : sierraName ? 5 : 0);
            cands.push({ dir, rel, score });
        }
        for (const e of entries) if (e.isDirectory() && !SKIP.test(e.name)) walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    })(uploadsDir, '', 0);
    cands.sort((a, b) => b.score - a.score);
    return cands[0] || null;
}
function readText(file, max = 400 * 1024) {
    try { const st = fs.statSync(file); if (!st.isFile() || st.size > max) return null; return fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
}

// -------------------------------------------------------------- the check
function scoreItem(pts, parts) {
    const w = parts.reduce((n, p) => n + (p.weight || 1), 0);
    const got = parts.reduce((n, p) => n + (p.ok ? (p.weight || 1) : (p.partial ? p.partial * (p.weight || 1) : 0)), 0);
    return w ? Math.round((pts * got / w) * 2) / 2 : 0;
}

function checkSite(uploadsDir, opts = {}) {
    MODE.final = !!opts.final;
    // opts.siteDir: score exactly this folder (the WD2 final scorer passes the newest turned-in copy).
    const found = opts.siteDir ? { dir: opts.siteDir, rel: path.relative(uploadsDir, opts.siteDir) } : findSiteFolder(uploadsDir);
    const result = { version: 1, checkedAt: new Date().toISOString(), folder: found ? found.rel || '(top of uploads)' : null, files: [], jobs: [], total: 0, max: 100, reviewCount: 0 };
    const items = {};
    const set = (key, parts, notes = [], review = false) => { items[key] = { parts, notes, review, earned: scoreItem(ITEM_PTS[key], parts) }; };
    if (!found) {
        ITEM_KEYS.forEach((k, i) => set(k, [{ label: 'sierra-sprouts folder turned in', ok: false }], i ? [] : ['No sierra-sprouts folder with HTML pages was found in this student\'s uploads.']));
        return finish(result, items);
    }
    const root = found.dir;
    result.files = listFiles(root).slice(0, 300);
    const has = rel => result.files.some(f => f.rel === rel);
    const P = {};
    for (const name of PAGES) {
        const src = readText(path.join(root, `${name}.html`));
        P[name] = src === null ? null : { name, src, doc: parseDocument(src, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true }) };
    }
    const tplName = P.template ? 'template' : P.index ? 'index' : PAGES.find(n => P[n]);
    const T = P[tplName];
    // The stylesheet: the one the pages link (if it's in the folder), else css/style.css, else the one
    // .css file turned in. Students who name it styles.css or keep it beside the pages lose only the
    // "named css/style.css" part of j1_link; every CSS item still checks their real rules (teacher 12/17:
    // Tiffany's styles.css scored 2/25 because only css/style.css was read).
    const cssFiles = result.files.filter(f => !f.dir && /\.css$/i.test(f.rel)).map(f => f.rel);
    const cssMatch = h => { const r = lc(relPath(h || '')); return cssFiles.find(f => lc(f) === r) || null; };
    let cssRel = null;
    for (const n of [tplName, ...PAGES]) {
        const pg = n && P[n];
        if (!pg || cssRel) continue;
        for (const l of byTag(pg.doc, 'link')) if (/stylesheet/i.test(String(attr(l, 'rel') || '')) && !cssRel) cssRel = cssMatch(attr(l, 'href'));
    }
    if (!cssRel) cssRel = cssMatch('css/style.css');
    if (!cssRel) {
        const inCss = cssFiles.filter(f => /^css\//i.test(f));
        const named = cssFiles.filter(f => /(^|\/)styles?\.css$/i.test(f)).sort((a, b) => a.split('/').length - b.split('/').length);
        cssRel = inCss.length === 1 ? inCss[0] : named[0] || (cssFiles.length === 1 ? cssFiles[0] : null);
    }
    const cssName = cssRel || 'css/style.css';
    let cssText = cssRel ? readText(path.join(root, cssRel)) : null;
    if (MODE.final && cssText) cssText = cssText.replace(/#fbf1ee\b/gi, '#FBF7EE');
    const css = buildCss(cssText);
    const tplNote = tplName === 'template' ? [] : [`template.html is missing, so ${tplName}.html was checked for the template items.`];

    // ---- Job 1
    {
        const parts = [
            { label: 'Folder named sierra-sprouts', ok: path.basename(root) === 'sierra-sprouts' },
            { label: 'css and images folders', ok: has('css') && has('images') && result.files.some(f => f.rel.startsWith('css/') && f.rel.endsWith('.css')) },
            { label: 'Every file and folder name lowercase with no spaces', ok: result.files.every(f => !/[A-Z\s]/.test(f.rel)) }
        ];
        const bad = result.files.filter(f => /[A-Z\s]/.test(f.rel)).map(f => f.rel);
        set('j1_folder', parts, [...(path.basename(root) !== 'sierra-sprouts' ? [`The folder is named "${path.basename(root)}".`] : []), ...(bad.length ? [`Rename: ${bad.slice(0, 6).join(', ')}`] : [])]);
    }
    {
        const d = T && T.doc;
        const html = first(d, 'html'), metas = byTag(d, 'meta'), title = first(d, 'title');
        const parts = [
            { label: '<!DOCTYPE html>', ok: !!T && /^\s*(<!--[\s\S]*?-->\s*)*<!doctype\s+html\s*>/i.test(T.src) },
            { label: '<html lang="en">', ok: /^en\b/i.test(String(attr(html, 'lang') || '')) },
            { label: 'meta charset', ok: metas.some(m => attr(m, 'charset') !== null || /charset=/i.test(String(attr(m, 'content') || ''))) },
            { label: 'meta viewport', ok: metas.some(m => lc(attr(m, 'name')) === 'viewport' && /width\s*=\s*device-width/i.test(String(attr(m, 'content') || ''))) },
            { label: 'a <title>', ok: !!title && !!norm(text(title)) }
        ];
        set('j1_head', parts, tplNote, !!tplNote.length);
    }
    const linksCss = page => !!cssRel && !!page && byTag(page.doc, 'link').some(l => /stylesheet/i.test(String(attr(l, 'rel') || '')) && cssMatch(attr(l, 'href')) === cssRel);
    {
        const link = T && byTag(T.doc, 'link').find(l => /stylesheet/i.test(String(attr(l, 'rel') || '')));
        const href = link ? attr(link, 'href') : null;
        set('j1_link', [
            { label: '<link rel="stylesheet"> to the stylesheet with a relative path', ok: !!T && linksCss(T), weight: 2 },
            { label: 'named css/style.css', ok: cssRel === 'css/style.css' }
        ], [...tplNote,
            ...(cssRel && cssRel !== 'css/style.css' ? [`The stylesheet is "${cssRel}" (asked for css/style.css); its rules were still checked.`] : []),
            ...(href && !cssMatch(href) ? [`The link points to "${href}", which isn't in the folder.`] : [])], !!tplNote.length);
    }
    {
        const d = T && T.doc, header = first(d, 'header');
        const logo = header ? byTag(header, 'img').find(i => /logo\.png$/i.test(String(attr(i, 'src') || ''))) : null;
        const h1 = header ? first(header, 'h1') : first(d, 'h1');
        const alt = norm(attr(logo, 'alt'));
        const notes = [...tplNote];
        if (logo) notes.push(`Logo alt text: "${alt || '(empty)'}"`);
        set('j1_header', [
            { label: '<header> element', ok: !!header },
            { label: 'images/logo.png with a relative path', ok: !!logo && relPath(attr(logo, 'src')) === 'images/logo.png' },
            { label: 'logo alt text', ok: !!alt && !/\.(png|jpe?g|gif)$/i.test(alt) },
            { label: 'logo width="100"', ok: !!logo && String(attr(logo, 'width') || '').trim() === '100' },
            { label: 'site name in an <h1>', ok: !!h1 && lc(text(h1)) === lc(TEXT.siteName) },
            { label: 'tagline', ok: !!header && lc(blockText(header)).includes(lc(TEXT.tagline)) }
        ], notes, !!tplNote.length || (!!logo && !!alt && alt.split(' ').length < 2));
    }
    const navHrefs = page => { const nav = page && first(page.doc, 'nav'); return nav ? byTag(nav, 'a').map(a => String(attr(a, 'href') || '').trim()) : []; };
    {
        const hrefs = navHrefs(T).map(relPath);
        const parts = NAV_LINKS.map(h => ({ label: MODE.final ? `${h} link` : `${h} (link + page exists)`, ok: hrefs.includes(h) && (MODE.final || has(h)) }));
        const notes = [...tplNote];
        const missingPages = NAV_LINKS.filter(h => hrefs.includes(h) && !has(h));
        if (missingPages.length && !MODE.final) notes.push(`Linked but the page doesn't exist: ${missingPages.join(', ')}`);
        const wrong = navHrefs(T).filter(h => !NAV_LINKS.includes(relPath(h)));
        if (wrong.length) notes.push(`Other nav links: ${wrong.slice(0, 6).join(', ')}`);
        if (!first(T && T.doc, 'nav')) notes.push('No <nav> element.');
        set('j1_nav', parts, notes, !!tplNote.length);
    }
    {
        const footer = first(T && T.doc, 'footer');
        const ft = norm(text(footer));
        set('j1_main', [
            { label: '<main>', ok: !!first(T && T.doc, 'main') },
            { label: '<footer> with the © line', ok: !!footer && ft.includes('©') && lc(ft).includes('sierra sprouts') }
        ], [...tplNote, ...(footer ? [`Footer reads: "${short(ft)}"`] : [])], !!tplNote.length);
    }
    const v1 = T ? validateHtml(T.src) : [{ line: null, message: 'No template page.' }];
    set('j1_valid', [{ label: '0 HTML errors', ok: v1.length === 0 }], [...tplNote, ...v1.map(e => `${e.line ? `Line ${e.line}: ` : ''}${e.message}`), 'Local check of the common W3C errors (not the full validator).']);
    result.validation = { [tplName || 'template']: v1 };

    // ---- Job 2 (CSS)
    {
        const pages = PAGES.filter(n => P[n]);
        const notLinked = pages.filter(n => !linksCss(P[n]));
        const inline = pages.filter(n => all(P[n].doc, e => attr(e, 'style') !== null).length);
        const styleTags = pages.filter(n => byTag(P[n].doc, 'style').length);
        set('j2_one', [
            { label: `every page links ${cssName}`, ok: pages.length > 0 && !notLinked.length, weight: 2 },
            { label: 'no style="" attributes', ok: pages.length > 0 && !inline.length },
            { label: 'no <style> tags', ok: pages.length > 0 && !styleTags.length }
        ], [...(notLinked.length ? [`Not linked: ${notLinked.map(n => n + '.html').join(', ')}`] : []), ...(inline.length ? [`style="" in: ${inline.map(n => n + '.html').join(', ')}`] : []), ...(styleTags.length ? [`<style> in: ${styleTags.map(n => n + '.html').join(', ')}`] : [])]);
    }
    const cssNotes = cssText === null ? ['No .css file was found, so no styles could be checked.'] : css.error ? [`${cssName} has an error at line ${css.error.line} (${css.error.message}); the rule there was skipped, like a browser does.`] : [];
    // Pick real elements from the student's own pages to test.
    const pageWith = tag => PAGES.map(n => P[n]).find(p => p && first(p.doc, tag));
    const elIn = (tag, preferPage) => { const p = preferPage && P[preferPage] && first(P[preferPage].doc, tag) ? P[preferPage] : pageWith(tag); return p ? first(p.doc, tag) : null; };
    const baseDoc = (P.index || T || {}).doc;
    const bodyEl = first(baseDoc, 'body');
    const mainEl = first(baseDoc, 'main') || bodyEl;
    {
        const ff = computed(css, bodyEl, 'font-family'), bg = bgOf(css, bodyEl), col = computed(css, bodyEl, 'color');
        const margins = SIDES.map(s => computed(css, bodyEl, `margin-${s}`));
        set('j2_body', [
            { label: 'Verdana', ok: fontHas(ff, 'verdana') },
            { label: 'cream background', ok: bg === C.cream || computed(css, first(baseDoc, 'html'), 'background-color') === C.cream },
            { label: 'dark gray text', ok: col === C.gray },
            { label: 'margin 0', ok: margins.every(isZero) }
        ], [...cssNotes, `body: font ${ff || 'not set'} · background ${colorName(bg)} · text ${colorName(col)} · margin ${margins.every(isZero) ? '0' : margins.map(x => x || 'default').join(' ')}`]);
    }
    {
        const h1 = elIn('h1', 'index') || synth('h1', first(baseDoc, 'header'));
        const h2 = (mainEl && first(mainEl, 'h2')) || elIn('h2', 'index') || synth('h2', mainEl);
        const h3 = elIn('h3', 'about') || synth('h3', mainEl);
        const f = [h1, h2, h3].map(e => computed(css, e, 'font-family'));
        const c1 = computed(css, h1, 'color'), c2 = computed(css, h2, 'color');
        set('j2_heads', [
            { label: 'h1 Georgia', ok: fontHas(f[0], 'georgia') }, { label: 'h2 Georgia', ok: fontHas(f[1], 'georgia') }, { label: 'h3 Georgia', ok: fontHas(f[2], 'georgia') },
            { label: 'h1 cream', ok: c1 === C.cream }, { label: 'h2 dark green', ok: c2 === C.darkGreen }
        ], [...cssNotes, `h1 ${colorName(c1)}, h2 ${colorName(c2)}; fonts: ${f.map((x, i) => `h${i + 1} ${x || 'not set'}`).join(' · ')}`]);
    }
    {
        const header = first(baseDoc, 'header') || synth('header', bodyEl), footer = first(baseDoc, 'footer') || synth('footer', bodyEl), nav = first(baseDoc, 'nav') || synth('nav', bodyEl);
        const footText = (footer.children || []).find(isEl) || footer;
        const hb = bgOf(css, header, ['header']), fb = bgOf(css, footer, ['footer']), nb = bgOf(css, nav, ['nav', 'header']);
        const hc = computed(css, header, 'color'), fc = computed(css, footText, 'color');
        set('j2_bars', [
            { label: 'header dark green', ok: hb === C.darkGreen }, { label: 'header text cream', ok: hc === C.cream },
            { label: 'footer dark green', ok: fb === C.darkGreen }, { label: 'footer text cream', ok: fc === C.cream },
            { label: 'nav leaf green', ok: nb === C.leaf }
        ], [...cssNotes, `header ${colorName(hb)}/${colorName(hc)} text · footer ${colorName(fb)}/${colorName(fc)} text · nav ${colorName(nb)}`]);
    }
    {
        const navEl = first(baseDoc, 'nav');
        const a = (navEl && first(navEl, 'a')) || synth('a', navEl || synth('nav', bodyEl));
        if (!attr(a, 'href')) a.attribs = { ...(a.attribs || {}), href: 'index.html' };
        const st = (...s) => new Set(s);
        const normal = computed(css, a, 'color', st('link')), visited = computed(css, a, 'color', st('visited'));
        const hover = computed(css, a, 'color', st('link', 'hover')), active = computed(css, a, 'color', st('link', 'hover', 'active'));
        const focusStyle = computed(css, a, 'outline-style', st('link', 'focus'));
        // Teacher 12/15: the focus style is an underline now; an outline still counts.
        const focusDeco = [computed(css, a, 'text-decoration', st('link', 'focus')), computed(css, a, 'text-decoration-line', st('link', 'focus'))].join(' ').toLowerCase();
        const focusShows = (focusStyle && focusStyle !== 'none') || /underline/.test(focusDeco);
        const focusRule = css.rules.some(r => r.selectors.some(s => !s.bad && s.parts[s.parts.length - 1].pseudos.some(p => p === 'focus' || p === 'focus-visible') && matchSelector(s, a, st('link', 'focus'))));
        // LoVe HAte: the first rule for each state that styles these links, in file order
        const firstLine = state => {
            const r = css.rules.find(rr => rr.selectors.some(s => !s.bad && s.parts[s.parts.length - 1].pseudos.includes(state) && matchSelector(s, a, state === 'link' ? st('link') : state === 'visited' ? st('visited') : state === 'hover' ? st('link', 'hover') : st('link', 'hover', 'active'))));
            return r ? css.rules.indexOf(r) : -1;
        };
        const lines = ['link', 'visited', 'hover', 'active'].map(firstLine);
        // one rule may cover two states (nav a:link, nav a:visited { }), so equal is in order too
        const inOrder = lines.every(x => x >= 0) && lines[0] <= lines[1] && lines[1] <= lines[2] && lines[2] <= lines[3];
        set('j2_links', [
            { label: ':link, :visited, :hover, :active rules in that order', ok: inOrder, weight: 2 },
            { label: 'hover tomato red', ok: hover === C.tomato, partial: MODE.final && hover === '#ff6347' ? 0.5 : 0 },
            { label: ':focus with an underline (or an outline)', ok: !!(focusRule && focusShows) },
            { label: 'link and visited white, active cream', ok: normal === C.white && visited === C.white && active === C.cream }
        ], [...cssNotes, `nav links: normal ${colorName(normal)} · visited ${colorName(visited)} · hover ${colorName(hover)} · active ${colorName(active)} · focus ${focusRule ? (/underline/.test(focusDeco) ? 'underline' : `outline ${focusStyle || 'none'}`) : 'no :focus rule'}`,
            ...(!inOrder ? [`State rules found: ${['link', 'visited', 'hover', 'active'].map((s, i) => `:${s} ${lines[i] < 0 ? 'missing' : '#' + (lines[i] + 1)}`).join(', ')}`] : [])]);
    }
    {
        const bq = elIn('blockquote', 'about') || synth('blockquote', mainEl);
        const w = computed(css, bq, 'border-left-width'), s = computed(css, bq, 'border-left-style'), c = computed(css, bq, 'border-left-color'), it = computed(css, bq, 'font-style');
        set('j2_quote', [
            { label: '5px solid tomato red left border', ok: pxVal(w) === 5 && s === 'solid' && c === C.tomato, partial: MODE.final && pxVal(w) === 5 && s === 'solid' && c === '#ff6347' ? 0.5 : 0 },
            { label: 'italic', ok: /^(italic|oblique)$/i.test(String(it || '')) }
        ], [...cssNotes, `blockquote left border: ${w || '-'} ${s || '-'} ${colorName(c)}; font-style ${it || 'normal'}`]);
    }
    {
        const ar = elIn('article', 'events') || synth('article', mainEl);
        const bg = computed(css, ar, 'background-color');
        const border = SIDES.map(sd => [computed(css, ar, `border-${sd}-width`), computed(css, ar, `border-${sd}-style`), computed(css, ar, `border-${sd}-color`)]);
        const pad = SIDES.map(sd => computed(css, ar, `padding-${sd}`));
        set('j2_article', [
            { label: 'white background', ok: bg === C.white },
            { label: '2px solid leaf green border', ok: border.every(b => pxVal(b[0]) === 2 && b[1] === 'solid' && b[2] === C.leaf) },
            { label: 'padding', ok: pad.some(hasWidth) }
        ], [...cssNotes, `article: background ${colorName(bg)} · border ${border[0].map((x, i) => i === 2 ? colorName(x) : x || '-').join(' ')} · padding ${pad.some(hasWidth) ? pad.join(' ') : 'none'}`]);
    }
    {
        const table = elIn('table', 'plots') || synth('table', mainEl);
        const th = first(table, 'th') || synth('th', table), td = first(table, 'td') || synth('td', table);
        const collapse = computed(css, table, 'border-collapse');
        const cellBorder = cell => SIDES.every(sd => hasWidth(computed(css, cell, `border-${sd}-width`)) && !['none', 'hidden', null].includes(computed(css, cell, `border-${sd}-style`)));
        const thBg = bgOf(css, th, ['table']), thC = computed(css, th, 'color');
        set('j2_table', [
            { label: 'border-collapse: collapse', ok: collapse === 'collapse' },
            { label: 'a border on every cell', ok: cellBorder(th) && cellBorder(td) },
            { label: 'header row dark green with cream text', ok: thBg === C.darkGreen && thC === C.cream }
        ], [...cssNotes, `table: ${collapse || 'separate'} · th ${colorName(thBg)} with ${colorName(thC)} text · borders: th ${cellBorder(th) ? 'yes' : 'no'}, td ${cellBorder(td) ? 'yes' : 'no'}`]);
    }
    const vc = cssText === null ? [{ line: null, message: 'No .css file found.' }] : validateCss(cssText);
    set('j2_valid', [{ label: 'No CSS errors', ok: vc.length === 0 }], [...vc.map(e => `${e.line ? `Line ${e.line}: ` : ''}${e.message}`), 'Local check of the common W3C CSS errors (not the full validator).']);
    result.validation['style.css'] = vc;

    // ---- shared page checks
    const sig = page => {
        if (!page) return null;
        const header = first(page.doc, 'header'), footer = first(page.doc, 'footer');
        return [lc(text(header)), navHrefs(page).map(relPath).join('|'), lc(text(footer))].join('#');
    };
    const tplSig = sig(T);
    const titleOf = page => page ? norm(text(first(page.doc, 'title'))) : '';

    // ---- Job 3
    const I = P.index;
    {
        set('j3_title', [
            { label: 'index.html has the template\'s header, nav and footer', ok: !!I && (!P.template || sig(I) === tplSig) },
            { label: 'title "Home | Sierra Sprouts Community Garden"', ok: !!I && titleOf(I) === TEXT.homeTitle }
        ], I ? [`Title: "${titleOf(I)}"`] : ['index.html not found.']);
    }
    {
        const scope = I ? (first(I.doc, 'main') || first(I.doc, 'body') || I.doc) : null;
        const notes = []; let review = false;
        const want = [['h2', TEXT.homeH2, 'h2'], ['paragraph 1', TEXT.homeP1, 'p'], ['paragraph 2', TEXT.homeP2, 'p']];
        const parts = want.map(([label, exp, tag]) => {
            const els = scope ? byTag(scope, tag) : [];
            const exact = els.some(e => norm(text(e)) === norm(exp));
            if (!exact) {
                const best = els.map(e => ({ t: norm(text(e)), s: similarity(text(e), exp) })).sort((a, b) => b.s - a.s)[0];
                if (best && best.s >= 0.6) { review = true; notes.push(`${label} is close but not exact (${wordDiff(exp, best.t)}): "${short(best.t)}"`); }
                else notes.push(`${label} not found.`);
            }
            return { label, ok: exact };
        });
        set('j3_text', parts, notes, review);
    }
    {
        const img = I ? byTag(I.doc, 'img').find(i => /garden\.png$/i.test(String(attr(i, 'src') || ''))) : null;
        const alt = norm(attr(img, 'alt'));
        const descriptive = !!alt && alt.split(' ').length >= 3 && !/\.(png|jpe?g)$/i.test(alt) && !/^(image|picture|photo|garden|img)$/i.test(alt);
        set('j3_img', [
            { label: 'images/garden.png', ok: !!img && relPath(attr(img, 'src')) === 'images/garden.png' },
            { label: 'descriptive alt text', ok: descriptive },
            { label: 'width="1200" height="500"', ok: !!img && String(attr(img, 'width')).trim() === '1200' && String(attr(img, 'height')).trim() === '500' }
        ], img ? [`Alt text: "${alt || '(empty)'}"`] : ['No garden.png picture on index.html.'], !!img && !!alt && (alt.split(' ').length < 4 || /\b(image|picture|photo|pic)\b/i.test(alt)));
    }
    {
        const a = I ? byTag(first(I.doc, 'main') || I.doc, 'a').find(x => lc(text(x)).includes('newsletter')) : null;
        set('j3_link', [
            { label: 'links to newsletter.html', ok: !!a && relPath(attr(a, 'href')) === 'newsletter.html' },
            { label: 'link text "Sign up for our monthly newsletter"', ok: !!a && lc(text(a)) === lc(TEXT.signUp) }
        ], a ? [`Link: "${short(text(a), 50)}" → ${attr(a, 'href') || '(no href)'}`] : ['No newsletter link found in the home page text.']);
    }
    const v3 = I ? validateHtml(I.src) : [{ line: null, message: 'index.html not found.' }];
    set('j3_valid', [{ label: '0 HTML errors', ok: v3.length === 0 }], [...v3.map(e => `${e.line ? `Line ${e.line}: ` : ''}${e.message}`), 'Local check of the common W3C errors (not the full validator).']);
    result.validation['index.html'] = v3;

    // ---- Job 4
    {
        const A = P.about, d = A && A.doc;
        const sections = byTag(d, 'section');
        const sec = name => sections.find(s => { const h = first(s, 'h3'); return h && lc(text(h)) === lc(name); });
        const bq = first(d, 'blockquote');
        const cite = bq ? (first(bq, 'cite') || (bq.parent ? first(bq.parent, 'cite') : null)) : first(d, 'cite');
        const story = sec('Our Story'), mission = sec('Our Mission');
        const notes = A ? [] : ['about.html not found.'];
        if (story && !lc(blockText(story)).includes(lc(TEXT.story).slice(0, 40))) notes.push('Our Story section is missing the client\'s story text.');
        if (mission && !lc(blockText(mission)).includes(lc(TEXT.mission).slice(0, 40))) notes.push('Our Mission section is missing the client\'s mission text.');
        set('j4_about', [
            { label: '<section> with <h3>Our Story</h3>', ok: !!story },
            { label: '<section> with <h3>Our Mission</h3>', ok: !!mission },
            { label: 'testimonial in a <blockquote>', ok: !!bq && lc(text(bq)).includes(lc(TEXT.quote).slice(0, 40)) },
            { label: '<cite> with Rosa M.', ok: !!cite && lc(text(cite)).includes('rosa m') }
        ], notes);
    }
    {
        const Pp = P.plots, d = Pp && Pp.doc, table = first(d, 'table');
        const ths = table ? byTag(first(table, 'thead') || table, 'th') : [];
        const bodyRows = table ? byTag(first(table, 'tbody') || table, 'tr').filter(tr => byTag(tr, 'td').length) : [];
        const rowText = tr => byTag(tr, 'td').map(td => norm(text(td)));
        const rowsOk = TEXT.rows.filter(r => bodyRows.some(tr => { const t = rowText(tr); return r.every((c, i) => norm(t[i] || '') === norm(c)); })).length;
        const after = (() => { // the discount line comes after the table
            if (!table) return false;
            const idx = Pp.src.toLowerCase().lastIndexOf('</table>');
            return idx >= 0 && norm(Pp.src.slice(idx).replace(/<[^>]+>/g, ' ').replace(/&#36;|&dollar;/g, '$')).includes(TEXT.discount);
        })();
        const notes = Pp ? [] : ['plots.html not found.'];
        if (table && rowsOk < 4) notes.push(`${rowsOk} of 4 rows match the client's table exactly.`);
        set('j4_plots', [
            { label: '<table>', ok: !!table },
            { label: `<caption>${TEXT.caption}</caption>`, ok: !!table && !!first(table, 'caption') && lc(text(first(table, 'caption'))) === lc(TEXT.caption) },
            { label: '<thead>', ok: !!table && !!first(table, 'thead') },
            { label: '<tbody>', ok: !!table && !!first(table, 'tbody') },
            { label: '4 header cells with scope="col"', ok: ths.length >= 4 && ths.slice(0, 4).every(t => lc(attr(t, 'scope')) === 'col') && TEXT.headers.every((h, i) => lc(text(ths[i])) === lc(h)) },
            { label: 'all 4 rows', ok: rowsOk === 4, weight: 2 },
            { label: 'discount line after the table', ok: after }
        ], notes);
    }
    {
        const E = P.events, d = E && E.doc, arts = byTag(d, 'article');
        const notes = E ? [] : ['events.html not found.'];
        let review = false;
        const per = TEXT.events.map(ev => {
            const art = arts.find(a => { const h = first(a, 'h3'); return h && lc(text(h)).includes(lc(ev.name)); });
            const t = art ? lc(blockText(art)) : '';
            const dateOk = !!art && t.includes(lc(ev.date)), descOk = !!art && t.includes(lc(ev.desc));
            if (art && (!dateOk || !descOk)) { review = true; notes.push(`${ev.name}: ${!dateOk ? 'date' : ''}${!dateOk && !descOk ? ' and ' : ''}${!descOk ? 'description' : ''} not copied exactly.`); }
            if (!art) notes.push(`No <article> with an <h3> "${ev.name}".`);
            return { art: !!art, dateOk, descOk };
        });
        const fig = byTag(d, 'figure').find(f => byTag(f, 'img').some(i => /tomatoes\.png$/i.test(String(attr(i, 'src') || ''))));
        const cap = fig ? first(fig, 'figcaption') : null;
        set('j4_events', [
            { label: '3 events, each in its own <article> with an <h3>', ok: per.every(x => x.art), weight: 2 },
            { label: 'each event\'s date', ok: per.every(x => x.dateOk) },
            { label: 'each event\'s description', ok: per.every(x => x.descOk) },
            { label: 'tomatoes.png in a <figure>', ok: !!fig, weight: 1.5 },
            { label: `<figcaption>${TEXT.tomatoCaption}</figcaption>`, ok: !!cap && lc(text(cap)) === lc(TEXT.tomatoCaption), weight: 1.5 }
        ], notes, review);
    }
    {
        const V = P.volunteer, d = V && V.doc;
        const jobsIn = u => { const lis = byTag(u, 'li').map(li => lc(text(li))); return TEXT.jobs.filter(j => lis.includes(lc(j))).length; };
        const ul = byTag(d, 'ul').filter(u => !hasAncestor(u, 'nav')).sort((a, b) => jobsIn(b) - jobsIn(a))[0] || null;
        const jobsOk = ul ? jobsIn(ul) : 0;
        const fig = byTag(d, 'figure').find(f => byTag(f, 'img').some(i => /volunteers\.png$/i.test(String(attr(i, 'src') || ''))));
        const cap = fig ? first(fig, 'figcaption') : null;
        const mail = byTag(d, 'a').find(a => /^mailto:/i.test(String(attr(a, 'href') || '')));
        set('j4_volunteer', [
            { label: 'the 4 jobs in a bulleted list', ok: jobsOk === 4, weight: 2 },
            { label: 'volunteers.png in a <figure>', ok: !!fig },
            { label: `<figcaption>${TEXT.volCaption}</figcaption>`, ok: !!cap && lc(text(cap)) === lc(TEXT.volCaption) },
            { label: `mailto:${TEXT.email} link`, ok: !!mail && lc(attr(mail, 'href')) === `mailto:${TEXT.email}`, weight: 2 }
        ], [...(V ? [] : ['volunteer.html not found.']), ...(ul && jobsOk < 4 ? [`${jobsOk} of 4 jobs match exactly.`] : []), ...(mail ? [`Email link: ${attr(mail, 'href')}`] : [])]);
    }
    {
        const four = ['about', 'plots', 'events', 'volunteer'];
        const titles = four.map(n => titleOf(P[n]));
        const own = four.every((n, i) => P[n] && titles[i] && titles.indexOf(titles[i]) === i && titles[i] !== titleOf(P.template));
        const same = four.every(n => P[n] && sig(P[n]) === tplSig);
        set('j4_same', [
            { label: 'each has its own <title>', ok: own },
            { label: 'same header, nav and footer as the template', ok: same && !!tplSig }
        ], [`Titles: ${four.map((n, i) => `${n} "${titles[i] || '-'}"`).join(' · ')}`, ...(!same ? [`Different header/nav/footer: ${four.filter(n => !P[n] || sig(P[n]) !== tplSig).map(n => n + '.html').join(', ')}`] : [])]);
    }

    // ---- Job 5
    {
        const N = P.newsletter, d = N && N.doc, form = first(d, 'form');
        const inputs = form ? byTag(form, 'input').filter(i => !['submit', 'button', 'reset', 'hidden', 'image'].includes(lc(attr(i, 'type')))) : [];
        const labels = form ? byTag(d, 'label') : [];
        const labelFor = i => labels.find(l => attr(l, 'for') && attr(l, 'for') === attr(i, 'id')) || (ancestors(i).find(a => a.name === 'label') || null);
        const findBox = (...keys) => inputs.find(i => { const l = labelFor(i); const s = lc([attr(i, 'name'), attr(i, 'id'), l ? text(l) : ''].join(' ')); return keys.some(k => s.includes(k)); });
        const firstBox = findBox('first', 'fname'), lastBox = findBox('last', 'lname'), emailBox = inputs.find(i => lc(attr(i, 'type')) === 'email') || findBox('email');
        const zipBox = findBox('zip', 'postal');
        const boxes = [firstBox, lastBox, emailBox, zipBox].filter(Boolean);
        const checks = inputs.filter(i => lc(attr(i, 'type')) === 'checkbox');
        const labeled = i => { const l = labels.find(x => attr(x, 'for') && attr(x, 'for') === attr(i, 'id')); return !!l && !!attr(i, 'name'); };
        const allBoxes = [...boxes, ...checks];
        set('j5_form', [
            { label: `action="${TEXT.action}"`, ok: !!form && String(attr(form, 'action') || '').trim() === TEXT.action },
            { label: 'method="post"', ok: !!form && lc(attr(form, 'method')) === 'post' }
        ], N ? (form ? [] : ['No <form> on newsletter.html.']) : ['newsletter.html not found.']);
        const unl = allBoxes.filter(i => !labeled(i)).map(i => attr(i, 'id') || attr(i, 'name') || attr(i, 'type') || 'a box');
        set('j5_labels', [
            { label: 'first name, last name, email and ZIP boxes', ok: boxes.length === 4 },
            { label: 'every box has a <label for> matching its id, and a name', ok: allBoxes.length >= 4 && !unl.length, weight: 2 }
        ], [...(boxes.length < 4 ? [`Found ${boxes.length} of the 4 boxes.`] : []), ...(unl.length ? [`Missing a matching label or a name: ${unl.slice(0, 7).join(', ')}`] : [])]);
        set('j5_required', [
            { label: 'first name required', ok: !!firstBox && attr(firstBox, 'required') !== null },
            { label: 'email required', ok: !!emailBox && attr(emailBox, 'required') !== null },
            { label: 'email is type="email"', ok: !!emailBox && lc(attr(emailBox, 'type')) === 'email' }
        ]);
        const pat = String(attr(zipBox, 'pattern') || '').trim().replace(/^\^|\$$/g, '');
        set('j5_zip', [
            { label: 'pattern for exactly 5 numbers', ok: ['[0-9]{5}', '\\d{5}', '[0-9]{5,5}', '\\d{5,5}', '[0-9][0-9][0-9][0-9][0-9]'].includes(pat) },
            { label: 'title that explains it', ok: !!zipBox && !!norm(attr(zipBox, 'title')) }
        ], zipBox ? [`ZIP pattern: ${attr(zipBox, 'pattern') || '(none)'}`] : ['No ZIP code box found.']);
        const fs2 = form ? byTag(form, 'fieldset').find(f => byTag(f, 'input').some(i => lc(attr(i, 'type')) === 'checkbox')) : null;
        const legend = fs2 ? first(fs2, 'legend') : null;
        const boxLabels = fs2 ? byTag(fs2, 'input').filter(i => lc(attr(i, 'type')) === 'checkbox').map(i => { const l = labelFor(i); return lc(l ? text(l) : attr(i, 'value')); }) : [];
        const submit = form ? [...byTag(form, 'button').filter(b => !attr(b, 'type') || lc(attr(b, 'type')) === 'submit').map(b => norm(text(b))),
            ...byTag(form, 'input').filter(i => lc(attr(i, 'type')) === 'submit').map(i => norm(attr(i, 'value')))] : [];
        set('j5_fieldset', [
            { label: `3 checkboxes in a <fieldset> with <legend>${TEXT.legend}</legend>`, ok: !!legend && lc(text(legend)) === lc(TEXT.legend) && TEXT.interests.every(x => boxLabels.includes(lc(x))) },
            { label: 'a Subscribe submit button', ok: submit.some(s => lc(s) === 'subscribe') }
        ], [...(fs2 && !legend ? ['The fieldset has no <legend>.'] : []), ...(boxLabels.length ? [`Checkboxes: ${boxLabels.join(', ')}`] : [])]);
    }
    return finish(result, items);
}

function finish(result, items) {
    result.jobs = JOBS.map(j => {
        const its = j.items.map(([key, label, pts]) => ({ key, label, pts, ...(items[key] || { parts: [], notes: [], review: false, earned: 0 }) }));
        const earned = its.reduce((n, i) => n + i.earned, 0);
        return { name: j.name, max: j.items.reduce((n, i) => n + i[2], 0), earned, items: its };
    });
    result.total = result.jobs.reduce((n, j) => n + j.earned, 0);
    result.reviewCount = result.jobs.reduce((n, j) => n + j.items.filter(i => i.review).length, 0);
    return result;
}

// Teacher changes: { itemKey: points } replace the auto points for those items.
function applyOverrides(result, overrides) {
    const o = overrides && typeof overrides === 'object' ? overrides : {};
    let total = 0;
    const jobs = (result.jobs || []).map(j => {
        let earned = 0;
        const items = j.items.map(i => {
            const has = Object.prototype.hasOwnProperty.call(o, i.key) && o[i.key] !== null && o[i.key] !== '';
            const pts = has ? Math.max(0, Math.min(i.pts, Number(o[i.key]))) : i.earned;
            earned += pts;
            return { ...i, final: pts, overridden: has };
        });
        total += earned;
        return { ...j, final: earned, items };
    });
    return { jobs, total: Math.round(total * 2) / 2 };
}

module.exports = { checkSite, findSiteFolder, applyOverrides, validateHtml, validateCss, JOBS, ITEM_KEYS, ITEM_PTS, _test: { parseSelector, matchSelector, buildCss, computed, normColor, expand } };
// The parsing and CSS engine, shared with server/lib/spokeCheck.js (WD1 Semester 2 final, June 2027).
module.exports.engine = { parseDocument, norm, lc, short, similarity, isEl, all, byTag, first, attr, text, blockText, relPath, isRelative,
    normColor, buildCss, computed, bgOf, fontHas, isZero, pxVal, hasWidth, synth, matchSelector, SIDES, validateHtml, validateCss, listFiles, readText, scoreItem };
