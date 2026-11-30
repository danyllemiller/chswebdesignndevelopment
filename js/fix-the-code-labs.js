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
    },

    // ---- Chapter 13: The Network (Astro Anna). type 'json' and 'js' (see js/fix-the-code.js). ----
    'ch13-mission-json': {
        chapter: 13, chapterTitle: 'Chapter 13: The Network', chapterUrl: '/year2/the-network-intro-to-apis.html',
        title: "Anna's Mission File", points: 25, replaces: 'Milestone 1', dropbox: 'Guided Notebook Day 3',
        filename: 'mission.json', type: 'json',
        intro: `<p><b>Message from Astro Anna:</b> "My app is supposed to read our next mission from <code>mission.json</code>, but it shows nothing at all. An intern typed the file by hand. Can you fix it so the app can read it?"</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>JSON is <b>text</b> that apps send each other. One mistake and the app can't read <b>any</b> of it.</li>
              <li>Every key and every text value goes in <b>double quotes</b>: <code>"mission": "Moonwatch 7"</code>.</li>
              <li>Numbers and <code>true</code>/<code>false</code> have <b>no quotes</b>: <code>"stages": 2</code>, <code>"crewed": true</code>.</li>
              <li>Commas go <b>between</b> items, never after the last one. Lists use <code>[ ]</code>; objects use <code>{ }</code>.</li>
              <li>The preview shows what the app reads, or the error if it can't.</li>
            </ul>`,
        code: `{
  "mission": "Moonwatch 7",
  "agency": 'Astro Anna Labs',
  "launchYear": "2027",
  crew: ["Rosa Diaz", "Kenji Sato", "Amara Okafor"],
  "rocket": {
    "name": "Comet X"
    "stages": 2
  },
  "crewed": "true",
  "destinations": ["Moon orbit", "Earth return",],
}
`,
        checks: [
            { label: "Anna's app can read it: the file is valid JSON",
              hint: 'Fix the other checks first. The preview shows where the app gets stuck.',
              test: ({ data }) => data !== undefined },
            { label: 'Text values use double quotes, not single quotes',
              hint: "JSON only understands double quotes. Look at the agency line.",
              test: ({ code }) => !/'/.test(code) },
            { label: 'Every key is in double quotes',
              hint: 'One key is missing its quotes. Look at the start of every line.',
              test: ({ code }) => !/[{,\n]\s*[A-Za-z_$][\w$]*\s*:/.test(code) },
            { label: 'No comma right before a ] or }',
              hint: 'A comma means "another item is coming." Look at the end of the destinations list and the last line.',
              test: ({ code }) => !/,\s*[\]}]/.test(code) },
            { label: 'launchYear is a number, not text',
              hint: 'Numbers have no quotes around them.',
              test: ({ data }) => !!data && typeof data.launchYear === 'number' },
            { label: 'crewed is true or false, not text',
              hint: 'true and false are special JSON values with no quotes.',
              test: ({ data }) => !!data && typeof data.crewed === 'boolean' },
            { label: 'rocket is an object with a name and a number of stages',
              hint: 'Inside rocket, two items sit next to each other with nothing between them.',
              test: ({ data }) => !!data && !!data.rocket && typeof data.rocket.name === 'string' && typeof data.rocket.stages === 'number' }
        ]
    },

    'ch13-fetch': {
        chapter: 13, chapterTitle: 'Chapter 13: The Network', chapterUrl: '/year2/the-network-intro-to-apis.html',
        title: "Anna's Mission Tracker", points: 25, replaces: 'Milestone 2', dropbox: 'Guided Notebook Day 4',
        filename: 'script.js', type: 'js',
        intro: `<p><b>Message from Astro Anna:</b> "The Load Today's Mission button does nothing, and when my nephew 'fixed' it, the page said <i>undefined</i>. The API is <code>https://api.astroanna.space/missions/today</code>."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li><code>fetch(url)</code> asks an API for data. The answer takes time to arrive, so you <b>await</b> it.</li>
              <li>The answer comes back as text; <code>await response.json()</code> turns it into an object. That takes time too.</li>
              <li>Any function that uses <code>await</code> must be marked <b>async</b>.</li>
              <li><code>getElementById</code> needs the exact id from the page.</li>
              <li>This page answers like Anna's real API, with no internet needed. Click the button in the preview to test.</li>
            </ul>`,
        template: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>body{font-family:system-ui,sans-serif;background:#0b1026;color:#e8ecff;margin:0;padding:1.2rem}button{background:#ffb703;color:#111;border:0;border-radius:6px;padding:.55rem 1rem;font-weight:700;cursor:pointer}#results{margin-top:1rem}</style></head><body>
<h1>🚀 Astro Anna's Mission Tracker</h1>
<button id="fetch-btn">Load Today's Mission</button>
<section id="results"></section>
{{JS}}
</body></html>`,
        mockData: { 'https://api.astroanna.space/missions/today': { name: 'Moonwatch 7', launch: 'March 14, 2027', rocket: 'Comet X', crew: 3 } },
        scenario: `document.querySelector('#fetch-btn').click();`,
        watch: ['#results'],
        code: `// Astro Anna's Mission Tracker
// Load today's mission when the button is clicked.
const API_URL = "https://api.astroanna.space/missions/today";

function getData() {
  const response = fetch(API_URL);
  const data = response.json();
  document.getElementById("results").innerHTML = \`<h2>\${data.name}</h2>
    <p>Launch: \${data.launch}</p>\`;
}

document.getElementById("fetch-button").addEventListener("click", getData);
`,
        checks: [
            { label: 'getData is an async function',
              hint: 'A function that uses await has to start with async: async function getData() {',
              test: ({ code }) => /async\s+function\s+getData|getData\s*=\s*async/.test(code) },
            { label: 'await waits for fetch()',
              hint: 'Without await, response is a Promise (an IOU), not the answer.',
              test: ({ code }) => /await\s+fetch\s*\(/.test(code) },
            { label: 'await waits for response.json()',
              hint: 'Turning the answer into an object takes time too. It needs its own await.',
              test: ({ code }) => /await\s+\w+\.json\s*\(\s*\)/.test(code) },
            { label: 'The button runs getData when clicked (the id matches the page)',
              hint: "The page's button is fetch-btn. Compare it to the id in the last line.",
              test: ({ state }) => state.calls.length > 0 },
            { label: "Clicking shows the mission's name and launch date",
              hint: 'Once the awaits and the id are right, the mission appears. The fields are name and launch.',
              test: ({ state }) => { const t = (state.watch['#results'] || {}).text || ''; return t.includes('Moonwatch 7') && t.includes('March 14, 2027'); } },
            { label: 'No errors in the Console',
              hint: 'Most errors here come from a missing await or a wrong id. Fix those checks first.',
              test: ({ state }) => state.errors.length === 0 }
        ]
    },

    'ch13-search': {
        chapter: 13, chapterTitle: 'Chapter 13: The Network', chapterUrl: '/year2/the-network-intro-to-apis.html',
        title: "Anna's Planet Search", points: 25, replaces: 'Milestone 3', dropbox: 'Guided Notebook Day 5',
        filename: 'script.js', type: 'js',
        intro: `<p><b>Message from Astro Anna:</b> "Kids type a planet into the search box and nothing happens. The API takes the planet's name at the end of the address, all lowercase: <code>https://api.astroanna.space/planets/mars</code>."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>A <b>template literal</b> uses backticks <code>\`</code> (the key left of 1), so <code>\${userInput}</code> drops what the user typed into the address. Quote marks don't do that.</li>
              <li>Users type extra spaces and capital letters. <code>.trim()</code> removes spaces; <code>.toLowerCase()</code> makes it lowercase.</li>
              <li>Every image needs <b>alt text</b>.</li>
              <li>The checks type <code>"  Mars "</code> (with spaces) into the box and click Search. Try it in the preview, too.</li>
            </ul>`,
        template: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>body{font-family:system-ui,sans-serif;background:#0b1026;color:#e8ecff;margin:0;padding:1.2rem}input{padding:.5rem;border-radius:6px;border:0;margin-right:.4rem}button{background:#ffb703;color:#111;border:0;border-radius:6px;padding:.55rem 1rem;font-weight:700;cursor:pointer}#results{margin-top:1rem}img{max-width:120px}</style></head><body>
<h1>🪐 Astro Anna's Planet Search</h1>
<input id="search" placeholder="Type a planet, like mars"><button id="search-btn">Search</button>
<section id="results"></section>
{{JS}}
</body></html>`,
        // Only planets whose moon count isn't still changing as new moons are found.
        mockData: Object.fromEntries([['mercury', 'Mercury', 0], ['venus', 'Venus', 0], ['earth', 'Earth', 1], ['mars', 'Mars', 2]]
            .map(([k, name, moons]) => [`https://api.astroanna.space/planets/${k}`, { name, moons, image: `${k}.png` }])),
        scenario: `document.querySelector('#search').value = '  Mars ';
  document.querySelector('#search-btn').click();`,
        watch: ['#results'],
        code: `// Astro Anna's Planet Search
const searchInput = document.getElementById("search");
const searchBtn = document.getElementById("searchBtn");
const resultsSection = document.getElementById("results");

async function getData(userInput) {
  const response = await fetch("https://api.astroanna.space/planets/\${userInput}");
  const data = await response.json();
  resultsSection.innerHTML = \`<h2>\${data.name}</h2>
    <p>Moons: \${data.moons}</p>
    <img src="\${data.image}">\`;
}

searchBtn.addEventListener("click", function () {
  const userInput = searchInput.value;
  getData(userInput);
});
`,
        checks: [
            { label: 'The Search button runs the search (its id matches the page)',
              hint: "The page's button is search-btn. Compare it to the id on line 3.",
              test: ({ state }) => state.calls.length > 0 },
            { label: 'The address uses a template literal, so the planet goes into the URL',
              hint: 'Quote marks keep ${userInput} as plain text. Swap them for backticks.',
              test: ({ state }) => state.calls.length > 0 && !state.calls[0].includes('${') },
            { label: 'What the user typed is cleaned up: "  Mars " becomes mars',
              hint: 'Add .trim().toLowerCase() to searchInput.value.',
              test: ({ state }) => state.calls.length > 0 && /\/planets\/mars$/.test(state.calls[0]) },
            { label: "The result shows the planet's name and its moons",
              hint: 'Once the address is right, Mars should appear with Moons: 2.',
              test: ({ state }) => { const t = (state.watch['#results'] || {}).text || ''; return /Mars/.test(t) && /Moons:\s*2\b/.test(t); } },
            { label: 'The planet picture has alt text',
              hint: 'Add alt="..." to the img. The planet\'s name works: alt="${data.name}".',
              test: ({ state }) => { const a = ((state.watch['#results'] || {}).alts || [])[0]; return !!a && a.trim().length >= 3 && !/undefined/.test(a); } },
            { label: 'No errors in the Console',
              hint: 'Fix the id first; a wrong id stops the whole script.',
              test: ({ state }) => state.errors.length === 0 }
        ]
    }
};
