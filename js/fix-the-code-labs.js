// js/fix-the-code-labs.js
// The fix-the-code assignments for Web 2 (2026-27: they replace the Chapter 12-16 milestones).
// Each lab: a broken file, the client's bug report, and checks that run against the student's
// fixed file. type 'html': the student edits a whole page. type 'css': the student edits a
// stylesheet that the template page uses ({{CSS}}). A check gets { code, doc, css } where doc is
// the rendered page and css(selector, property) is that element's computed style.
const count = (s, re) => (s.match(re) || []).length;

export const LABS = {
    'ch12-menu': {
        chapter: 12, chapterTitle: 'Chapter 12: The Manager', chapterUrl: '/year2/the-manager-cms-platforms.html',
        title: "Mike's Menu Page", points: 25, replaces: 'Milestone 2', dropbox: 'Guided Notebook Day 2',
        filename: 'menu.html', type: 'html',
        intro: `<p><b>Voicemail from Manager Mike:</b> "I pasted our menu into a <b>Custom HTML block</b> and now the page looks broken. The menu links have weird addresses like <code>?p=2</code>, About Us goes nowhere, one drink isn't lined up with the others, and Google says my latte photo has no description. Can you fix it before Saturday?"</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li><b>Permalinks:</b> with <i>Settings → Permalinks → Post name</i>, the Home page is <code>/</code> and the Menu page is <code>/menu/</code>, not <code>/?p=2</code>.</li>
              <li><b>Slugs</b> are the last part of a page's address: lowercase, with dashes instead of spaces, like <code>/about-us/</code>.</li>
              <li>A Custom HTML block needs <b>valid HTML</b>: every tag that opens has to close, in the right order, and list items belong inside a list.</li>
              <li>Every image needs <b>alt text</b> that describes it, for screen readers and for Google.</li>
            </ul>`,
        code: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Menu - Local Legends Coffee</title>
  <style>
    body { font-family: Georgia, serif; background: #FFF8EE; color: #333333; margin: 0; }
    header { background: #6B4226; color: #FFF8EE; padding: 1rem 1.5rem; }
    nav a { color: #FFF8EE; margin-right: 1rem; }
    main { padding: 1.5rem; }
    .price { font-weight: bold; color: #6B4226; }
  </style>
</head>
<body>
  <header>
    <h1>Local Legends Coffee</h1>
    <nav>
      <a href="/?p=2">Home</a>
      <a href="/?page_id=7">Menu</a>
      <a href="/about us">About Us</a>
      <a href="/contact/">Contact
    </nav>
  </header>
  <main>
    <h2>Our Menu</h2>
    <p>Roasted fresh every morning.</p>
    <li>House Drip <span class="price">$2.50</span></li>
    <ul>
      <li>Latte <span class="price">$4.25</li>
      <li>Cold Brew <span class="price">$3.75</span></li>
    </ul>
    <p><strong>Ask about oat milk!</p></strong>
    <img src="pumpkin-latte.jpg">
  </main>
</body>
</html>
`,
        checks: [
            { label: 'Home goes to / and Menu goes to /menu/ (Post name permalinks, no ?p=)',
              hint: 'Look at the first two links in the nav. Pretty permalinks use the page name, not a number.',
              test: ({ doc }) => { const a = [...doc.querySelectorAll('nav a')]; const href = t => (a.find(x => x.textContent.trim().toLowerCase() === t) || {}).getAttribute?.('href') || ''; return href('home') === '/' && /^\/menu\/?$/.test(href('menu')) && a.every(x => !/[?&](p|page_id)=/.test(x.getAttribute('href') || '')); } },
            { label: 'About Us uses a proper slug: /about-us/',
              hint: 'A web address can\'t have a space. Slugs are lowercase with dashes.',
              test: ({ doc }) => [...doc.querySelectorAll('nav a')].some(x => /about us/i.test(x.textContent) && /^\/about-us\/?$/.test(x.getAttribute('href') || '')) },
            { label: 'Every link is closed with </a>',
              hint: 'Count the <a> tags and the </a> tags in the nav. One link never closes.',
              test: ({ code }) => count(code, /<a\b/gi) === count(code, /<\/a>/gi) },
            { label: 'House Drip is inside the list with the other drinks',
              hint: 'An <li> has to be inside a <ul> or <ol>. Move the House Drip line inside the list.',
              test: ({ doc }) => { const lis = [...doc.querySelectorAll('main li')]; return lis.length >= 3 && lis.every(li => /^(UL|OL)$/.test(li.parentElement.tagName)) && lis.some(li => /house drip/i.test(li.textContent)); } },
            { label: 'Every price <span> is closed',
              hint: 'Count <span> and </span>. One price never closes its span.',
              test: ({ code }) => count(code, /<span\b/gi) === count(code, /<\/span>/gi) },
            { label: 'The oat milk line is nested right: <p><strong>…</strong></p>',
              hint: 'Tags close in the opposite order they open: the last one opened is the first one closed.',
              test: ({ code }) => /<p>\s*<strong>[^<]*<\/strong>\s*<\/p>/i.test(code) && !/<\/p>\s*<\/strong>/i.test(code) },
            { label: 'The photo has alt text that describes it',
              hint: 'Add alt="…" to the <img>. Describe the picture in a few words, not the file name.',
              test: ({ doc }) => { const img = doc.querySelector('main img'); const alt = (img && img.getAttribute('alt') || '').trim(); return alt.length >= 5 && !/\.(jpe?g|png|gif|webp)\b/i.test(alt); } }
        ]
    },

    'ch12-child-theme': {
        chapter: 12, chapterTitle: 'Chapter 12: The Manager', chapterUrl: '/year2/the-manager-cms-platforms.html',
        title: "Mike's Child Theme", points: 25, replaces: 'Milestone 3', dropbox: 'Guided Notebook Day 4',
        filename: 'style.css', type: 'css',
        intro: `<p><b>Email from Manager Mike:</b> "Another developer started a <b>child theme</b> for us so our brand colors survive theme updates, but nothing works. WordPress won't even list it as a theme, the background is white, the header isn't brown, and the Order Ahead button is plain. Our colors are brown <code>#6B4226</code>, cream <code>#FFF8EE</code>, and charcoal <code>#333333</code>."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>A child theme's <code>style.css</code> starts with a comment header. It must have a <code>Template:</code> line naming the parent theme's folder (ours is <code>astra</code>), or WordPress won't treat it as a child theme.</li>
              <li>Custom styles go in the <b>child</b> theme because a parent theme update overwrites the parent's files.</li>
              <li>CSS is picky: color codes need <code>#</code>, every line ends with <code>;</code>, property names are spelled the American way, and every <code>{</code> needs a <code>}</code>.</li>
              <li>The preview on the right is Mike's homepage using your stylesheet.</li>
            </ul>`,
        template: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>{{CSS}}</style></head><body style="margin:0">
<header class="site-header" style="padding:1rem 1.5rem"><h1 style="margin:0 0 .3rem">Local Legends Coffee</h1><nav><a href="#">Home</a> &nbsp; <a href="#">Menu</a> &nbsp; <a href="#">About Us</a></nav></header>
<main style="padding:1.5rem"><h2>This Week's Specials</h2><p>Maple oat latte, pumpkin bread, and live music Friday night.</p><a class="button" href="#" style="display:inline-block;text-decoration:none">Order Ahead</a></main>
</body></html>`,
        code: `/*
Theme Name: Local Legends Child
Description: Brand colors for Local Legends Coffee
Version: 1.0
*/

/* Brand colors: brown #6B4226, cream #FFF8EE, charcoal #333333 */

body {
  background-color: FFF8EE;
  color: #333333
  font-family: Georgia, serif;
}

.site-header {
  background-colour: #6B4226;
  color: #FFF8EE;
}

.site-header a {
  color: #FFF8EE;
}

.buton {
  background: #6B4226;
  color: #FFF8EE;
  border-radius: 6px;
  padding: 10px 20px;
}

h2 {
  font-family: "Playfair Display", Georgia, serif;
  color: #6B4226;
`,
        checks: [
            { label: 'The theme header names the parent theme (Template: astra)',
              hint: 'Inside the /* */ comment at the top, add a line: Template: astra',
              test: ({ code }) => { const head = (/\/\*[\s\S]*?\*\//.exec(code) || [''])[0]; return /Theme Name:/i.test(head) && /^\s*Template:\s*astra\s*$/mi.test(head); } },
            { label: 'The page background is cream (#FFF8EE)',
              hint: 'Look at background-color in body. Every hex color code starts with #.',
              test: ({ css }) => css('body', 'backgroundColor') === 'rgb(255, 248, 238)' },
            { label: 'The body text is charcoal (#333333) in Georgia',
              hint: 'One line in body is missing its semicolon, so the browser throws away that line and the next one.',
              test: ({ css }) => css('body', 'color') === 'rgb(51, 51, 51)' && /georgia/i.test(css('body', 'fontFamily')) },
            { label: 'The header is brown (#6B4226)',
              hint: 'CSS uses American spelling. Check how "background-color" is spelled in .site-header.',
              test: ({ css }) => css('.site-header', 'backgroundColor') === 'rgb(107, 66, 38)' },
            { label: 'The Order Ahead button is brown with cream text',
              hint: 'The button\'s class in the page is "button". Check the spelling of the selector.',
              test: ({ css }) => css('.button', 'backgroundColor') === 'rgb(107, 66, 38)' && css('.button', 'color') === 'rgb(255, 248, 238)' },
            { label: 'Every { has a matching }',
              hint: 'Count the { and } signs. The last rule never closes.',
              test: ({ code }) => count(code, /\{/g) === count(code, /\}/g) }
        ]
    }
};
