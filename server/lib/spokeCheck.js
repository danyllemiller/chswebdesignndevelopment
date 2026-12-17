// server/lib/spokeCheck.js
// Auto-check for the Web Design 1 Semester 2 Final, Part 2 (exams/wd1-s2-final-exam.html, June 2027):
// the Spoke & Sprocket Bike Co-op home page (Job 1, 23 pts) and its one CSS file (Job 2, 25 pts).
// Scored by server/scripts/wd2-practical-scorer.js a few seconds after each turn-in, like the WD2 final.
// Same engine as the Sierra Sprouts checker (server/lib/sierraCheck.js): the HTML is parsed, the CSS
// is parsed, and each CSS item finds the real element on the student's page and works out which of
// their rules apply to it (classes, ids, nesting, order, inheritance, shorthands, var()).
// Final-mode leniency, same as WD2: the nav pages (repairs, classes, contact) need not exist.
'use strict';
const fs = require('fs');
const path = require('path');
const { engine: E } = require('./sierraCheck');
const { parseDocument, norm, lc, short, similarity, all, byTag, first, attr, text, blockText, relPath,
    buildCss, computed, bgOf, fontHas, isZero, synth, matchSelector, SIDES, validateHtml, validateCss, listFiles, readText, scoreItem } = E;

const FOLDER = 'spoke-sprocket';
const NAV_LINKS = ['index.html', 'repairs.html', 'classes.html', 'contact.html'];
const C = { navy: '#1d3557', rust: '#b5452b', sky: '#a8dadc', chalk: '#f4f1ea', charcoal: '#222222', white: '#ffffff' };
const COLOR_NAME = { '#1d3557': 'navy', '#b5452b': 'rust', '#a8dadc': 'sky blue', '#f4f1ea': 'chalk', '#222222': 'charcoal', '#ffffff': 'white', '#000000': 'black' };
const colorName = c => COLOR_NAME[c] || c || 'nothing set';

const TEXT = {
    siteName: 'Spoke & Sprocket Bike Co-op',
    tagline: 'Fix it yourself. Ride it together.',
    h2: 'Welcome to the Shop',
    p1: 'Spoke & Sprocket is a community bike shop in Carson City. Bring your bike, borrow our tools, and learn to fix it with help from a volunteer mechanic.',
    caption: 'Saturday open shop at the co-op',
    h3: 'What We Do',
    services: ['Open shop hours with free tool use', 'Bike repair classes for beginners', 'Refurbished bikes for kids and adults'],
    footer: '© 2027 Spoke & Sprocket Bike Co-op, Carson City, NV'
};

const JOBS = [
    { name: 'Job 1: The Home Page', items: [
        ['j1_folder', 'Folder set up: spoke-sprocket with css and images folders; every file name lowercase, no spaces', 3],
        ['j1_head', 'index.html has the doctype, html lang="en", charset, viewport and a title', 4],
        ['j1_link', 'index.html links css/style.css with a relative path', 2],
        ['j1_header', 'Header: logo.svg 120 wide with alt text, site name in an h1, and the tagline', 4],
        ['j1_nav', 'Nav: all 4 links with relative paths', 3],
        ['j1_main', 'main: h2 and paragraph, the photo in a figure with figcaption, h3 and a 3-item bulleted list; footer', 5],
        ['j1_valid', 'index.html has 0 errors in the W3C validator', 2]] },
    { name: 'Job 2: One CSS File', items: [
        ['j2_one', 'index.html links the one css/style.css; no style="" attributes or <style> tags', 3],
        ['j2_body', 'body: Arial, chalk background, charcoal text, margin 0', 4],
        ['j2_heads', 'h1, h2 and h3 in Trebuchet MS; h2 rust', 3],
        ['j2_bars', 'Header and footer navy with white text; nav sky blue', 4],
        ['j2_links', 'Nav links navy, rust on hover, rules in order (:link, :visited, :hover), plus a :focus underline', 4],
        ['j2_img', 'Images never wider than their box: max-width 100% and height auto', 3],
        ['j2_figure', 'figcaption italic and smaller, sized in em or rem', 2],
        ['j2_valid', 'style.css passes the W3C CSS validator', 2]] }
];
const ITEM_KEYS = JOBS.flatMap(j => j.items.map(i => i[0]));
const ITEM_PTS = Object.fromEntries(JOBS.flatMap(j => j.items.map(i => [i[0], i[2]])));
const STUDENT_LABELS = {
    j1_folder: 'Folder set up (folder and file names)', j1_head: 'index.html page setup in the head', j1_link: 'Stylesheet linked',
    j1_header: 'Header: logo, site name, tagline', j1_nav: 'Nav: all 4 links', j1_main: 'Main area (heading, paragraph, photo, list) and footer',
    j1_valid: 'HTML validator check', j2_one: 'One stylesheet, no inline styles', j2_body: 'body', j2_heads: 'Headings',
    j2_bars: 'Header, footer and nav colors', j2_links: 'Nav link states and focus', j2_img: 'Images fit their box', j2_figure: 'figcaption', j2_valid: 'CSS validator check'
};

// The student's site folder: spoke-sprocket if it's there, otherwise the folder that looks most like it.
function findSiteFolder(uploadsDir) {
    const cands = [];
    (function walk(dir, rel, depth) {
        if (depth > 4) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        const names = entries.map(e => e.name.toLowerCase());
        const nameHit = /spoke|sprocket/i.test(path.basename(dir));
        const textHit = names.includes('index.html') && /spoke\s*(&amp;|&|and)\s*sprocket/i.test(readText(path.join(dir, 'index.html')) || '');
        if ((names.includes('index.html') || names.includes('css')) && (nameHit || textHit)) {
            cands.push({ dir, rel, score: (names.includes('index.html') ? 3 : 0) + (names.includes('css') ? 2 : 0) + (path.basename(dir) === FOLDER ? 10 : nameHit ? 5 : 0) });
        }
        for (const e of entries) if (e.isDirectory() && !/^(node_modules|\.git|__MACOSX)$/i.test(e.name)) walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1);
    })(uploadsDir, '', 0);
    cands.sort((a, b) => b.score - a.score);
    return cands[0] || null;
}

function checkSite(uploadsDir, opts = {}) {
    const found = opts.siteDir ? { dir: opts.siteDir, rel: path.relative(uploadsDir, opts.siteDir) } : findSiteFolder(uploadsDir);
    const result = { version: 1, checkedAt: new Date().toISOString(), folder: found ? found.rel || '(top of uploads)' : null, files: [], jobs: [], total: 0, max: 48, reviewCount: 0 };
    const items = {};
    const set = (key, parts, notes = [], review = false) => { items[key] = { parts, notes, review, earned: scoreItem(ITEM_PTS[key], parts) }; };
    if (!found) {
        ITEM_KEYS.forEach((k, i) => set(k, [{ label: 'spoke-sprocket folder turned in', ok: false }], i ? [] : ['No spoke-sprocket folder was found in this student\'s uploads.']));
        return finish(result, items);
    }
    const root = found.dir;
    result.files = listFiles(root).slice(0, 300);
    const has = rel => result.files.some(f => f.rel === rel);
    // The page: index.html, else the one .html file turned in.
    const htmlFiles = result.files.filter(f => !f.dir && /\.html?$/i.test(f.rel) && !f.rel.includes('/'));
    const pageRel = has('index.html') ? 'index.html' : (htmlFiles[0] || {}).rel || null;
    const src = pageRel ? readText(path.join(root, pageRel)) : null;
    const doc = src === null ? null : parseDocument(src, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
    const pageNote = pageRel && pageRel !== 'index.html' ? [`index.html is missing, so ${pageRel} was checked.`] : (!pageRel ? ['No index.html was turned in.'] : []);

    // The stylesheet: the one the page links (if it's in the folder), else css/style.css, else the one .css file.
    const cssFiles = result.files.filter(f => !f.dir && /\.css$/i.test(f.rel)).map(f => f.rel);
    const cssMatch = h => { const r = lc(relPath(h || '')); return cssFiles.find(f => lc(f) === r) || null; };
    let cssRel = null;
    for (const l of byTag(doc, 'link')) if (/stylesheet/i.test(String(attr(l, 'rel') || '')) && !cssRel) cssRel = cssMatch(attr(l, 'href'));
    if (!cssRel) cssRel = cssMatch('css/style.css');
    if (!cssRel) {
        const inCss = cssFiles.filter(f => /^css\//i.test(f));
        const named = cssFiles.filter(f => /(^|\/)styles?\.css$/i.test(f)).sort((a, b) => a.split('/').length - b.split('/').length);
        cssRel = inCss.length === 1 ? inCss[0] : named[0] || (cssFiles.length === 1 ? cssFiles[0] : null);
    }
    const cssName = cssRel || 'css/style.css';
    const cssText = cssRel ? readText(path.join(root, cssRel)) : null;
    const css = buildCss(cssText);

    // ---- Job 1
    {
        const bad = result.files.filter(f => /[A-Z\s]/.test(f.rel)).map(f => f.rel);
        set('j1_folder', [
            { label: 'Folder named spoke-sprocket', ok: path.basename(root) === FOLDER },
            { label: 'css and images folders', ok: has('css') && has('images') && result.files.some(f => f.rel.startsWith('css/') && f.rel.endsWith('.css')) },
            { label: 'Every file and folder name lowercase with no spaces', ok: !bad.length }
        ], [...(path.basename(root) !== FOLDER ? [`The folder is named "${path.basename(root)}".`] : []), ...(bad.length ? [`Rename: ${bad.slice(0, 6).join(', ')}`] : [])]);
    }
    {
        const html = first(doc, 'html'), metas = byTag(doc, 'meta'), title = first(doc, 'title');
        set('j1_head', [
            { label: '<!DOCTYPE html>', ok: !!src && /^\s*(<!--[\s\S]*?-->\s*)*<!doctype\s+html\s*>/i.test(src) },
            { label: '<html lang="en">', ok: /^en\b/i.test(String(attr(html, 'lang') || '')) },
            { label: 'meta charset', ok: metas.some(m => attr(m, 'charset') !== null || /charset=/i.test(String(attr(m, 'content') || ''))) },
            { label: 'meta viewport', ok: metas.some(m => lc(attr(m, 'name')) === 'viewport' && /width\s*=\s*device-width/i.test(String(attr(m, 'content') || ''))) },
            { label: 'a <title>', ok: !!title && !!norm(text(title)) }
        ], pageNote);
    }
    const linksCss = !!cssRel && byTag(doc, 'link').some(l => /stylesheet/i.test(String(attr(l, 'rel') || '')) && cssMatch(attr(l, 'href')) === cssRel);
    {
        const link = byTag(doc, 'link').find(l => /stylesheet/i.test(String(attr(l, 'rel') || '')));
        const href = link ? attr(link, 'href') : null;
        set('j1_link', [
            { label: '<link rel="stylesheet"> to the stylesheet with a relative path', ok: linksCss },
            { label: 'named css/style.css', ok: cssRel === 'css/style.css' }
        ], [...(cssRel && cssRel !== 'css/style.css' ? [`The stylesheet is "${cssRel}" (asked for css/style.css); its rules were still checked.`] : []),
            ...(href && !cssMatch(href) ? [`The link points to "${href}", which isn't in the folder.`] : [])]);
    }
    {
        const header = first(doc, 'header');
        const logo = header ? byTag(header, 'img').find(i => /logo\.svg$/i.test(String(attr(i, 'src') || ''))) : null;
        const h1 = header ? first(header, 'h1') : first(doc, 'h1');
        const alt = norm(attr(logo, 'alt'));
        set('j1_header', [
            { label: '<header> element', ok: !!header },
            { label: 'images/logo.svg with a relative path', ok: !!logo && relPath(attr(logo, 'src')) === 'images/logo.svg' },
            { label: 'logo alt text', ok: !!alt && !/\.(svg|png|jpe?g|gif)$/i.test(alt) },
            { label: 'logo width="120"', ok: !!logo && String(attr(logo, 'width') || '').trim() === '120' },
            { label: 'site name in an <h1>', ok: !!h1 && lc(text(h1)) === lc(TEXT.siteName) },
            { label: 'tagline', ok: !!header && lc(blockText(header)).includes(lc(TEXT.tagline)) }
        ], logo ? [`Logo alt text: "${alt || '(empty)'}"`] : []);
    }
    {
        const nav = first(doc, 'nav');
        const raw = nav ? byTag(nav, 'a').map(a => String(attr(a, 'href') || '').trim()) : [];
        const hrefs = raw.map(relPath);
        const wrong = raw.filter(h => !NAV_LINKS.includes(relPath(h)));
        set('j1_nav', NAV_LINKS.map(h => ({ label: `${h} link`, ok: hrefs.includes(h) })),
            [...(nav ? [] : ['No <nav> element.']), ...(wrong.length ? [`Other nav links: ${wrong.slice(0, 6).join(', ')}`] : [])]);
    }
    {
        const main = first(doc, 'main');
        const h2 = main && first(main, 'h2');
        const ps = main ? byTag(main, 'p') : [];
        const bestP = ps.map(p => similarity(text(p), TEXT.p1)).sort((a, b) => b - a)[0] || 0;
        const fig = main ? byTag(main, 'figure').find(f => byTag(f, 'img').some(i => /workshop\.jpg$/i.test(String(attr(i, 'src') || '')))) : null;
        const img = fig ? byTag(fig, 'img').find(i => /workshop\.jpg$/i.test(String(attr(i, 'src') || ''))) : null;
        const cap = fig && first(fig, 'figcaption');
        const h3 = main && first(main, 'h3');
        const ul = main && first(main, 'ul');
        const lis = ul ? byTag(ul, 'li').map(li => lc(text(li))) : [];
        const footer = first(doc, 'footer');
        const ft = norm(text(footer));
        set('j1_main', [
            { label: '<main> with the h2 "Welcome to the Shop"', ok: !!h2 && lc(text(h2)) === lc(TEXT.h2) },
            { label: 'the client\'s paragraph', ok: bestP >= 0.9, partial: bestP >= 0.6 ? 0.5 : 0 },
            { label: 'images/workshop.jpg in a <figure>', ok: !!img && relPath(attr(img, 'src')) === 'images/workshop.jpg' },
            { label: 'photo alt text, width and height', ok: !!img && !!norm(attr(img, 'alt')) && !/\.(jpe?g|png)$/i.test(norm(attr(img, 'alt'))) && !!attr(img, 'width') && !!attr(img, 'height') },
            { label: '<figcaption> with the caption', ok: !!cap && lc(text(cap)) === lc(TEXT.caption), partial: cap && norm(text(cap)) ? 0.5 : 0 },
            { label: 'h3 "What We Do" and a <ul> with the 3 services', ok: !!h3 && lc(text(h3)) === lc(TEXT.h3) && TEXT.services.every(s => lis.includes(lc(s))), partial: ul && lis.length >= 3 ? 0.5 : 0 },
            { label: '<footer> with the © line', ok: !!footer && ft.includes('©') && lc(ft).includes('spoke') }
        ], [...(img ? [`Photo alt text: "${norm(attr(img, 'alt')) || '(empty)'}"`] : []), ...(ps.length && bestP < 0.9 ? [`Closest paragraph matches the client's text ${Math.round(bestP * 100)}%.`] : []),
            ...(footer ? [`Footer reads: "${short(ft)}"`] : [])]);
    }
    const v1 = src !== null ? validateHtml(src) : [{ line: null, message: 'No index.html.' }];
    set('j1_valid', [{ label: '0 HTML errors', ok: v1.length === 0 }], [...v1.map(e => `${e.line ? `Line ${e.line}: ` : ''}${e.message}`), 'Local check of the common W3C errors (not the full validator).']);
    result.validation = { [pageRel || 'index.html']: v1 };

    // ---- Job 2 (CSS)
    {
        const inline = doc ? all(doc, e => attr(e, 'style') !== null).length : 0;
        const styleTags = doc ? byTag(doc, 'style').length : 0;
        set('j2_one', [
            { label: `index.html links ${cssName}`, ok: linksCss },
            { label: 'no style="" attributes', ok: !!doc && !inline },
            { label: 'no <style> tags', ok: !!doc && !styleTags }
        ], [...(inline ? [`${inline} style="" attribute${inline === 1 ? '' : 's'} in the page.`] : []), ...(styleTags ? ['The page has a <style> tag.'] : [])]);
    }
    const cssNotes = cssText === null ? ['No .css file was found, so no styles could be checked.'] : css.error ? [`${cssName} has an error at line ${css.error.line} (${css.error.message}); the rule there was skipped, like a browser does.`] : [];
    const bodyEl = first(doc, 'body') || synth('body', null);
    const mainEl = first(doc, 'main') || bodyEl;
    {
        const ff = computed(css, bodyEl, 'font-family'), bg = bgOf(css, bodyEl), col = computed(css, bodyEl, 'color');
        const margins = SIDES.map(s => computed(css, bodyEl, `margin-${s}`));
        set('j2_body', [
            { label: 'Arial', ok: fontHas(ff, 'arial') },
            { label: 'chalk background', ok: bg === C.chalk || computed(css, first(doc, 'html'), 'background-color') === C.chalk },
            { label: 'charcoal text', ok: col === C.charcoal },
            { label: 'margin 0', ok: margins.every(isZero) }
        ], [...cssNotes, `body: font ${ff || 'not set'} · background ${colorName(bg)} · text ${colorName(col)} · margin ${margins.every(isZero) ? '0' : margins.map(x => x || 'default').join(' ')}`]);
    }
    {
        const h1 = first(doc, 'h1') || synth('h1', first(doc, 'header') || bodyEl);
        const h2 = first(mainEl, 'h2') || synth('h2', mainEl);
        const h3 = first(mainEl, 'h3') || synth('h3', mainEl);
        const f = [h1, h2, h3].map(e => computed(css, e, 'font-family'));
        const c2 = computed(css, h2, 'color');
        set('j2_heads', [
            { label: 'h1 Trebuchet MS', ok: fontHas(f[0], 'trebuchet ms') }, { label: 'h2 Trebuchet MS', ok: fontHas(f[1], 'trebuchet ms') },
            { label: 'h3 Trebuchet MS', ok: fontHas(f[2], 'trebuchet ms') }, { label: 'h2 rust', ok: c2 === C.rust }
        ], [...cssNotes, `h2 ${colorName(c2)}; fonts: ${f.map((x, i) => `h${i + 1} ${x || 'not set'}`).join(' · ')}`]);
    }
    {
        const header = first(doc, 'header') || synth('header', bodyEl), footer = first(doc, 'footer') || synth('footer', bodyEl), nav = first(doc, 'nav') || synth('nav', bodyEl);
        const headText = first(header, 'h1') || header;
        const footText = (footer.children || []).find(n => n.type === 'tag') || footer;
        const hb = bgOf(css, header, ['header']), fb = bgOf(css, footer, ['footer']), nb = bgOf(css, nav, ['nav', 'header']);
        const hc = computed(css, headText, 'color'), fc = computed(css, footText, 'color');
        set('j2_bars', [
            { label: 'header navy', ok: hb === C.navy }, { label: 'header text white', ok: hc === C.white },
            { label: 'footer navy', ok: fb === C.navy }, { label: 'footer text white', ok: fc === C.white },
            { label: 'nav sky blue', ok: nb === C.sky }
        ], [...cssNotes, `header ${colorName(hb)}/${colorName(hc)} text · footer ${colorName(fb)}/${colorName(fc)} text · nav ${colorName(nb)}`]);
    }
    {
        const navEl = first(doc, 'nav');
        const a = (navEl && first(navEl, 'a')) || synth('a', navEl || synth('nav', bodyEl));
        if (!attr(a, 'href')) a.attribs = { ...(a.attribs || {}), href: 'index.html' };
        const st = (...s) => new Set(s);
        const normal = computed(css, a, 'color', st('link')), visited = computed(css, a, 'color', st('visited'));
        const hover = computed(css, a, 'color', st('link', 'hover'));
        const focusDeco = [computed(css, a, 'text-decoration', st('link', 'focus')), computed(css, a, 'text-decoration-line', st('link', 'focus'))].join(' ').toLowerCase();
        const focusRule = css.rules.some(r => r.selectors.some(s => !s.bad && s.parts[s.parts.length - 1].pseudos.some(p => p === 'focus' || p === 'focus-visible') && matchSelector(s, a, st('link', 'focus'))));
        const firstLine = state => {
            const r = css.rules.find(rr => rr.selectors.some(s => !s.bad && s.parts[s.parts.length - 1].pseudos.includes(state) && matchSelector(s, a, state === 'link' ? st('link') : state === 'visited' ? st('visited') : st('link', 'hover'))));
            return r ? css.rules.indexOf(r) : -1;
        };
        const lines = ['link', 'visited', 'hover'].map(firstLine);
        const inOrder = lines.every(x => x >= 0) && lines[0] <= lines[1] && lines[1] <= lines[2];
        set('j2_links', [
            { label: 'link and visited navy', ok: normal === C.navy && visited === C.navy },
            { label: 'hover rust', ok: hover === C.rust },
            { label: ':link, :visited, :hover rules in that order', ok: inOrder },
            { label: ':focus with an underline', ok: focusRule && /underline/.test(focusDeco) }
        ], [...cssNotes, `nav links: normal ${colorName(normal)} · visited ${colorName(visited)} · hover ${colorName(hover)} · focus ${focusRule ? (/underline/.test(focusDeco) ? 'underline' : 'no underline') : 'no :focus rule'}`,
            ...(!inOrder ? [`State rules found: ${['link', 'visited', 'hover'].map((s, i) => `:${s} ${lines[i] < 0 ? 'missing' : '#' + (lines[i] + 1)}`).join(', ')}`] : [])]);
    }
    {
        const fig = first(mainEl, 'figure');
        const img = (fig && first(fig, 'img')) || first(mainEl, 'img') || synth('img', mainEl);
        const mw = String(computed(css, img, 'max-width') || '').trim(), h = String(computed(css, img, 'height') || '').trim();
        set('j2_img', [
            { label: 'max-width: 100%', ok: mw === '100%', weight: 2 },
            { label: 'height: auto', ok: h === 'auto' }
        ], [...cssNotes, `photo: max-width ${mw || 'not set'} · height ${h || 'not set'}`]);
    }
    {
        const fig = first(mainEl, 'figure') || synth('figure', mainEl);
        const cap = first(fig, 'figcaption') || synth('figcaption', fig);
        const fs_ = String(computed(css, cap, 'font-style') || ''), size = String(computed(css, cap, 'font-size') || '').trim();
        const m = size.match(/^(\d*\.?\d+)(em|rem)$/i);
        set('j2_figure', [
            { label: 'italic', ok: /^(italic|oblique)$/i.test(fs_) },
            { label: 'smaller, in em or rem (like 0.9em)', ok: !!m && parseFloat(m[1]) < 1, partial: /^(smaller|small|x-small|\d*\.?\d+(px|pt|%))$/i.test(size) ? 0.5 : 0 }
        ], [...cssNotes, `figcaption: font-style ${fs_ || 'normal'} · font-size ${size || 'not set'}`]);
    }
    const vc = cssText === null ? [{ line: null, message: 'No .css file found.' }] : validateCss(cssText);
    set('j2_valid', [{ label: 'No CSS errors', ok: vc.length === 0 }], [...vc.map(e => `${e.line ? `Line ${e.line}: ` : ''}${e.message}`), 'Local check of the common W3C CSS errors (not the full validator).']);
    result.validation['style.css'] = vc;
    return finish(result, items);
}

function finish(result, items) {
    result.jobs = JOBS.map(j => {
        const its = j.items.map(([key, label, pts]) => ({ key, label, pts, ...(items[key] || { parts: [], notes: [], review: false, earned: 0 }) }));
        return { name: j.name, max: j.items.reduce((n, i) => n + i[2], 0), earned: its.reduce((n, i) => n + i.earned, 0), items: its };
    });
    result.total = result.jobs.reduce((n, j) => n + j.earned, 0);
    return result;
}

module.exports = { checkSite, findSiteFolder, JOBS, ITEM_KEYS, ITEM_PTS, STUDENT_LABELS, TEXT, FOLDER };
