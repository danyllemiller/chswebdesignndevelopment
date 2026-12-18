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
    },
    // ---- Chapter 14: The Brain (ByteBox Arcade / Competitive Cody). type 'sql' (sql.js in the browser). ----
    'ch14-schema': {
        chapter: 14, chapterTitle: 'Chapter 14: The Brain', chapterUrl: '/year2/the-brain-databases.html',
        title: "Cody's Leaderboard Tables", points: 25, replaces: 'Milestone 2', dropbox: 'Guided Notebook Day 3',
        filename: 'leaderboard.sql', type: 'sql', setup: '',
        intro: `<p><b>Message from ByteBox Arcade:</b> "Our new developer wrote the tables for Competitive Cody's online leaderboard, and the database won't even build them. Every score has to belong to a real player."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>A <b>primary key</b> is each row's unique ID: <code>user_id INTEGER PRIMARY KEY</code>.</li>
              <li>A <b>foreign key</b> holds another table's primary key. That's how a score knows its player: <code>FOREIGN KEY (user_id) REFERENCES Users(user_id)</code>.</li>
              <li>The table a foreign key points to has to be <b>created first</b>.</li>
              <li>Columns are separated by commas, but there's <b>no comma</b> after the last one, right before the <code>)</code>.</li>
              <li>The preview runs your SQL in a real database and shows ✅ or the error for each statement.</li>
            </ul>`,
        code: `-- ByteBox Arcade leaderboard: every score belongs to one user.
CREATE TABLE HighScores (
  score_id INTEGER PRIMARY KEY,
  game_title TEXT NOT NULL,
  score_value INTEGER,
  user_id INTEGER,
  FOREIGN KEY (user_id) REFERENCES Users(user_id)
);

CREATE TABLE Users (
  user_id INTEGER,
  username TEXT NOT NULL
  city TEXT,
  joined_year INTEGER,
);
`,
        checks: [
            { label: 'Both tables build with no errors',
              hint: 'Look at the Users table: one line is missing a comma, and one has a comma it shouldn\'t.',
              test: ({ runs, q }) => runs.every(r => !r.error) && q("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r[0]).filter(n => /^(Users|HighScores)$/.test(n)).length === 2 },
            { label: 'Users is created first (a foreign key has to point at a table that already exists)',
              hint: 'Move the whole CREATE TABLE Users statement above CREATE TABLE HighScores.',
              test: ({ code }) => { const u = code.search(/CREATE\s+TABLE\s+Users\b/i), h = code.search(/CREATE\s+TABLE\s+HighScores\b/i); return u >= 0 && h >= 0 && u < h; } },
            { label: 'user_id is the PRIMARY KEY of Users',
              hint: 'Each user needs a unique ID. Add PRIMARY KEY after user_id INTEGER in Users.',
              test: ({ q }) => q('PRAGMA table_info(Users)').some(r => r[1] === 'user_id' && r[5] === 1) },
            { label: 'Every user must have a username (NOT NULL)',
              hint: 'Keep NOT NULL on username. Fix the commas so this table builds.',
              test: ({ q }) => q('PRAGMA table_info(Users)').some(r => r[1] === 'username' && r[3] === 1) },
            { label: 'HighScores links to Users with a FOREIGN KEY on user_id',
              hint: 'Keep the FOREIGN KEY line as the last line of HighScores.',
              test: ({ q }) => q('PRAGMA foreign_key_list(HighScores)').some(r => r[2] === 'Users' && r[3] === 'user_id' && r[4] === 'user_id') },
            { label: "The link works: a score for a real player saves, and a score for a player who doesn't exist is rejected",
              hint: 'This works once user_id is the PRIMARY KEY of Users and the foreign key points to it.',
              test: ({ db }) => {
                  db.exec('SAVEPOINT t');
                  try {
                      db.exec("INSERT INTO Users (user_id, username) VALUES (1, 'CompetitiveCody')");
                      db.exec("INSERT INTO HighScores (score_id, game_title, score_value, user_id) VALUES (101, 'Cosmic Comet', 985000, 1)");
                      try { db.exec("INSERT INTO HighScores (score_id, game_title, score_value, user_id) VALUES (102, 'Neon Racers', 45200, 99)"); return false; }
                      catch (e) { return /FOREIGN KEY/i.test(String(e.message || e)); }
                  } catch (e) { return false; } finally { db.exec('ROLLBACK TO t'); }
              } }
        ]
    },

    'ch14-queries': {
        chapter: 14, chapterTitle: 'Chapter 14: The Brain', chapterUrl: '/year2/the-brain-databases.html',
        title: "Cody's Leaderboard Queries", points: 25, replaces: 'Milestone 3', dropbox: 'Guided Notebook Day 5',
        filename: 'queries.sql', type: 'sql',
        setup: `CREATE TABLE Users (user_id INTEGER PRIMARY KEY, username TEXT NOT NULL, city TEXT);
CREATE TABLE HighScores (score_id INTEGER PRIMARY KEY, game_title TEXT NOT NULL, score_value INTEGER, user_id INTEGER, FOREIGN KEY (user_id) REFERENCES Users(user_id));
INSERT INTO Users VALUES (1, 'CompetitiveCody', 'Carson City'), (2, 'PixelPenny', 'Reno'), (3, 'NeonNate', 'Carson City'), (4, 'ByteBella', 'Minden');
INSERT INTO HighScores VALUES (101, 'Cosmic Comet', 985000, 1), (102, 'Neon Racers', 45200, 1), (103, 'Cosmic Comet', 612500, 2), (104, 'Neon Racers', 71000, 3), (105, 'Pixel Pong', 1200, 4), (106, 'Cosmic Comet', 990500, 3), (107, 'Pixel Pong', 3400, 2);`,
        intro: `<p><b>Message from ByteBox Arcade:</b> "The leaderboard database is full of real scores, but none of the 4 queries for our scoreboard screen work right. Can you fix them?"</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>The tables are already built and filled: <b>Users</b> (user_id, username, city) and <b>HighScores</b> (score_id, game_title, score_value, user_id).</li>
              <li><code>WHERE</code> filters rows. Text in single quotes has to match <b>exactly</b>, capitals included. Greater than or equal is <code>&gt;=</code>.</li>
              <li><code>ORDER BY</code> sorts smallest first; add <code>DESC</code> for highest first.</li>
              <li>A <b>JOIN</b> combines two tables using the key they share: <code>FROM HighScores JOIN Users ON HighScores.user_id = Users.user_id</code>.</li>
              <li><code>COUNT(*)</code> with <code>GROUP BY</code> counts each group separately.</li>
              <li>Keep the 4 queries in order. To look at a table, add <code>SELECT * FROM Users;</code> at the very bottom.</li>
            </ul>`,
        code: `-- 1. Every score of 50,000 points or more
SELECT * FROM HighScores WHERE score_value => 50000;

-- 2. Every player from Carson City
SELECT * FROM Users WHERE city = 'carson city';

-- 3. The leaderboard: each username with their score, highest first
SELECT username, score_value FROM HighScores ORDER BY score_value;

-- 4. How many scores each game has
SELECT game_title, COUNT(*) FROM HighScores;
`,
        checks: [
            { label: 'Query 1 finds every score of 50,000 or more',
              hint: '=> is not a SQL operator. Greater than or equal to is >=.',
              test: ({ runs }) => { const r = runs[0]; if (!r || r.error || !r.result) return false; const i = r.result.columns.indexOf('score_value'); return r.result.values.length === 4 && r.result.values.every(v => v[i] >= 50000); } },
            { label: 'Query 2 finds both players from Carson City',
              hint: 'Text has to match exactly, capitals included. Add SELECT * FROM Users; at the bottom to see how the city is spelled.',
              test: ({ runs }) => { const r = runs[1]; return !!r && !r.error && !!r.result && r.result.values.length === 2; } },
            { label: 'Query 3 shows each username next to their score (JOIN)',
              hint: 'username is in Users, not HighScores. FROM HighScores JOIN Users ON HighScores.user_id = Users.user_id',
              test: ({ runs }) => { const r = runs[2]; return !!r && !r.error && !!r.result && r.result.columns.includes('username') && r.result.columns.includes('score_value') && r.result.values.length === 7; } },
            { label: 'Query 3 is sorted highest score first',
              hint: 'ORDER BY sorts smallest first unless you add DESC.',
              test: ({ runs }) => { const r = runs[2]; if (!r || r.error || !r.result) return false; const i = r.result.columns.indexOf('score_value'); const v = r.result.values.map(x => x[i]); return v.length === 7 && v.every((x, k) => k === 0 || v[k - 1] >= x) && v[0] === 990500; } },
            { label: 'Query 4 counts the scores for each game',
              hint: 'COUNT(*) needs GROUP BY game_title at the end to count each game on its own row.',
              test: ({ runs }) => { const r = runs[3]; return !!r && !r.error && !!r.result && r.result.values.length === 3 && r.result.values.reduce((t, x) => t + Number(x[x.length - 1]), 0) === 7; } },
            { label: 'All 4 queries run with no errors',
              hint: 'Fix the red ❌ errors in the preview, top to bottom.',
              test: ({ runs }) => runs.length >= 4 && runs.slice(0, 4).every(r => !r.error) }
        ]
    },
    // ---- Chapter 16 (Emerging Tech half; internal 15): Visionary Victor. type 'json': a smart device's settings. ----
    'ch15-iot-config': {
        chapter: 15, chapterTitle: 'Chapter 16: The "Brain" & the "Future"', chapterUrl: '/year2/the-brain-databases.html#emerging-tech',
        title: "The Smart Pill Bottle's Settings", points: 25, dropbox: 'Guided Notebook Day 12',
        filename: 'pill-bottle-settings.json', type: 'json',
        intro: `<p><b>From Visionary Victor:</b> "A clinic wants to use the <b>MedMinder smart pill bottle</b>: it tells a nurse's app when a patient misses a dose. Before I recommend it, audit its settings file. Right now it would be easy to hack, and the attacker could see which patients take which medicine."</p>
            <p class="mb-1"><b>What you need to know (Chapter 16 page: The Security Nightmare):</b></p>
            <ul class="mb-0">
              <li><b>Weak default passwords:</b> <code>admin</code> / <code>password</code> logins get guessed by scripts in minutes. Use a long, unique password and two-factor login.</li>
              <li><b>No automatic updates:</b> a device that never gets patches stays hackable forever.</li>
              <li><b>Large attack surface:</b> every device on the same network as the clinic's computers is another way in. Put it on its own IoT network and don't leave remote access on all the time.</li>
              <li>Patient data should be <b>encrypted</b> (https, encrypted storage) and never <b>sold</b>. That's data minimization from the databases half of this chapter.</li>
              <li>Keep it valid JSON: double quotes, <code>true</code>/<code>false</code> with no quotes, commas between items.</li>
            </ul>`,
        code: `{
  "device": "MedMinder Smart Pill Bottle",
  "owner": "Riverside Clinic",
  "login": {
    "username": "admin",
    "password": "admin",
    "twoFactor": false
  },
  "firmware": {
    "version": "1.0.2",
    "autoUpdate": false
  },
  "network": {
    "wifi": "ClinicMain",
    "separateIoTNetwork": false,
    "remoteAccess": "always",
    "protocol": "http"
  },
  "dataSharing": {
    "sendToNurseApp": true,
    "sellToAdvertisers": true,
    "encryptData": false
  }
}
`,
        checks: [
            { label: 'The device can still read it: the file is valid JSON',
              hint: 'Double quotes on every key and text value; true/false with no quotes; no comma after the last item.',
              test: ({ data }) => data !== undefined },
            { label: 'The default login is gone: the username isn\'t "admin" and the password is 12+ characters and not a common one',
              hint: 'Weak default passwords are risk #1. Change both. A long passphrase works: "Riverside-Pill-Bottle-2027!"',
              test: ({ data }) => { const l = data && data.login; if (!l) return false; const p = String(l.password || ''), u = String(l.username || '').toLowerCase();
                  return u && u !== 'admin' && p.length >= 12 && !/^(admin|password|123|1234|12345|123456|qwerty|letmein)/i.test(p) && p.toLowerCase() !== u; } },
            { label: 'Two-factor login is on',
              hint: 'Even a strong password can leak. Set twoFactor to true (no quotes).',
              test: ({ data }) => !!data && !!data.login && data.login.twoFactor === true },
            { label: 'Firmware updates itself',
              hint: 'No automatic updates is risk #2. Set autoUpdate to true.',
              test: ({ data }) => !!data && !!data.firmware && data.firmware.autoUpdate === true },
            { label: 'Smaller attack surface: its own IoT network, and remote access is not always on',
              hint: 'Risk #3: set separateIoTNetwork to true, and change remoteAccess from "always" to "app-only" (or "off").',
              test: ({ data }) => { const n = data && data.network; return !!n && n.separateIoTNetwork === true && !!n.remoteAccess && n.remoteAccess !== 'always'; } },
            { label: 'Patient data is encrypted (https, and encryptData is on)',
              hint: 'http sends everything in plain text. Use "https" and set encryptData to true.',
              test: ({ data }) => !!data && !!data.network && data.network.protocol === 'https' && !!data.dataSharing && data.dataSharing.encryptData === true },
            { label: 'Patient data is never sold',
              hint: 'Data minimization (Chapter 14): the nurse needs the alert; advertisers don\'t. Set sellToAdvertisers to false.',
              test: ({ data }) => !!data && !!data.dataSharing && data.dataSharing.sellToAdvertisers === false && data.dataSharing.sendToNurseApp === true }
        ]
    },
    // ---- Chapter 16: The Final Boss (Hireable Hannah). type 'html'. ----
    'ch16-launch-errors': {
        chapter: 16, chapterTitle: 'Chapter 16: The Final Boss', chapterUrl: '/year2/the-final-boss-going-live.html',
        title: "Hannah's Launch Errors", points: 25, replaces: 'Milestone 2', dropbox: 'Guided Notebook Day 3',
        filename: 'index.html', type: 'html',
        intro: `<p><b>Message from Hireable Hannah:</b> "My portfolio looks perfect on my laptop. On the live server, the logo and my photo are broken, the page has no styling, Home shows a folder list, and the Console is full of 404s. A recruiter is looking tomorrow!"</p>
            <p class="mb-1"><b>Files on the live server</b> (it's Linux, so capital letters count):</p>
            <p class="mb-2"><code>index.html · about.html · projects.html · css/style.css · js/app.js · images/logo.png · images/hannah.jpg · images/game-screenshot.png</code></p>
            <p class="mb-1"><b>What you need to know (Ch 16 page: Debugging the Build):</b></p>
            <ul class="mb-0">
              <li>A path like <code>C:/Users/Hannah/…</code> only exists on her laptop. Use <b>relative paths</b>.</li>
              <li>Servers open <code>index.html</code> as the homepage automatically. A link to a file that isn't there is a <b>404</b>.</li>
              <li><code>Images/Logo.png</code> and <code>images/logo.png</code> are different files on a Linux server. Windows and Mac don't care, which is why it worked on her laptop.</li>
              <li>Links that leave your portfolio should open in a new tab: <code>target="_blank" rel="noopener"</code>.</li>
              <li>The preview has no image files, so pictures show their alt text there.</li>
            </ul>`,
        code: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Hannah Lee | Web Developer</title>
  <link rel="stylesheet" href="CSS/Style.css">
</head>
<body>
  <header>
    <img src="C:/Users/Hannah/Desktop/portfolio/images/logo.png" alt="Hannah Lee logo">
    <nav>
      <a href="main.html">Home</a>
      <a href="About.html">About</a>
      <a href="projects.html">Projects</a>
    </nav>
  </header>
  <main>
    <h1>Hi, I'm Hannah. I build websites people can actually use.</h1>
    <img src="Images/Hannah.JPG" alt="Hannah smiling at her laptop">
    <h2>Featured Project</h2>
    <img src="images/game-screenshot.png" alt="Screenshot of Hannah's arcade game">
    <p>See the code on <a href="https://github.com/hannah-lee/arcade-game">GitHub</a>.</p>
  </main>
  <script src="js/main.js"></script>
</body>
</html>
`,
        checks: [
            { label: "No paths from Hannah's laptop (nothing starting with C:/ or file:)",
              hint: 'The logo points at a folder on her laptop. The server only has images/logo.png.',
              test: ({ code }) => !/(["'])\s*(?:[a-z]:[\\/]|file:|\/Users\/)/i.test(code) },
            { label: 'Home goes to the homepage file the server opens: index.html',
              hint: 'There is no main.html on the server. Which file is the default homepage?',
              test: ({ doc }) => { const a = [...doc.querySelectorAll('nav a')].find(x => /home/i.test(x.textContent)); return !!a && /^(\.\/)?index\.html$/.test(a.getAttribute('href') || ''); } },
            { label: 'The stylesheet path matches the server exactly: css/style.css',
              hint: 'Capital letters count on the server. Compare it to the file list.',
              test: ({ doc }) => [...doc.querySelectorAll('link[rel="stylesheet"]')].some(l => l.getAttribute('href') === 'css/style.css') },
            { label: 'Every image path matches a file on the server, capital letters and all',
              hint: 'Check each img src against the file list: images/logo.png, images/hannah.jpg, images/game-screenshot.png.',
              test: ({ doc }) => { const ok = ['images/logo.png', 'images/hannah.jpg', 'images/game-screenshot.png']; const imgs = [...doc.querySelectorAll('img')]; return imgs.length >= 3 && imgs.every(i => ok.includes(i.getAttribute('src'))); } },
            { label: 'Every menu link goes to a page that exists on the server',
              hint: 'About.html isn\'t on the server; about.html is.',
              test: ({ doc }) => { const ok = ['index.html', './index.html', 'about.html', 'projects.html']; const a = [...doc.querySelectorAll('nav a')]; return a.length === 3 && a.every(x => ok.includes(x.getAttribute('href'))); } },
            { label: 'The script file exists on the server (no 404 in the Console)',
              hint: 'There is no js/main.js on the server. Which JavaScript file is in the list?',
              test: ({ doc }) => { const s = [...doc.querySelectorAll('script[src]')]; return s.length >= 1 && s.every(x => x.getAttribute('src') === 'js/app.js'); } },
            { label: 'The GitHub link opens in a new tab safely',
              hint: 'Add target="_blank" rel="noopener" so a recruiter doesn\'t leave your portfolio.',
              test: ({ doc }) => { const a = [...doc.querySelectorAll('a[href^="http"]')]; return a.length >= 1 && a.every(x => x.getAttribute('target') === '_blank' && /noopener/.test(x.getAttribute('rel') || '')); } }
        ]
    },

    'ch16-lighthouse': {
        chapter: 16, chapterTitle: 'Chapter 16: The Final Boss', chapterUrl: '/year2/the-final-boss-going-live.html',
        title: "Hannah's Lighthouse Polish", points: 25, replaces: 'Milestone 4', dropbox: 'Guided Notebook Day 7',
        filename: 'index.html', type: 'html',
        intro: `<p><b>Message from Hireable Hannah:</b> "I ran Lighthouse on my homepage and got low Accessibility and SEO scores. The page looks fine to me! Can you fix everything it flagged before I send the link to recruiters?"</p>
            <p class="mb-1"><b>What Lighthouse checks here (Ch 16 page: QA, Lighthouse, and the Pre-Launch Checklist):</b></p>
            <ul class="mb-0">
              <li><b>SEO:</b> a descriptive <code>&lt;title&gt;</code>, a meta description (about 150 characters), a <code>lang</code> on <code>&lt;html&gt;</code>, and a viewport tag so it works on phones.</li>
              <li><b>Accessibility:</b> descriptive <b>alt text</b> on every image, text with enough <b>contrast</b> (4.5:1 or better), and headings in order (h1, then h2, not a jump to h3).</li>
              <li><b>Polish:</b> a favicon: <code>&lt;link rel="icon" href="favicon.svg"&gt;</code>.</li>
            </ul>`,
        code: `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Home</title>
  <style>
    body { font-family: Arial, sans-serif; background: #ffffff; color: #333333; margin: 0; padding: 0 1.5rem; }
    .tagline { color: #bbbbbb; font-size: 1.1rem; }
    .btn { display: inline-block; background: #1f6feb; color: #ffffff; padding: .6rem 1rem; border-radius: 6px; text-decoration: none; }
  </style>
</head>
<body>
  <h1>Hannah Lee</h1>
  <p class="tagline">Web developer who builds fast, accessible sites.</p>
  <img src="images/hannah.jpg" width="320" height="240">
  <h3>Projects</h3>
  <img src="images/game-screenshot.png" width="320" height="200" alt="">
  <p><a class="btn" href="projects.html">See my work</a></p>
</body>
</html>
`,
        checks: [
            { label: 'The page says what language it is in (lang="en")',
              hint: 'Screen readers need it. Add lang="en" to the <html> tag.',
              test: ({ doc }) => /^en/i.test(doc.documentElement.getAttribute('lang') || '') },
            { label: 'The title describes the page, not just "Home"',
              hint: 'Search results show the title. Try: Hannah Lee | Web Developer Portfolio',
              test: ({ doc }) => { const t = (doc.title || '').trim(); return t.length >= 15 && /hannah/i.test(t); } },
            { label: 'A meta description of about 150 characters (50 to 160)',
              hint: '<meta name="description" content="..."> inside <head>. Say who Hannah is and what she builds.',
              test: ({ doc }) => { const m = doc.querySelector('meta[name="description"]'); const c = (m && m.getAttribute('content') || '').trim(); return c.length >= 50 && c.length <= 160; } },
            { label: 'A viewport tag so it works on phones',
              hint: '<meta name="viewport" content="width=device-width, initial-scale=1">',
              test: ({ doc }) => { const m = doc.querySelector('meta[name="viewport"]'); return !!m && /width=device-width/i.test(m.getAttribute('content') || ''); } },
            { label: 'Every image has alt text that describes it',
              hint: 'One image has no alt, and one has alt="". Describe each picture in a few words.',
              test: ({ doc }) => { const imgs = [...doc.querySelectorAll('img')]; return imgs.length >= 2 && imgs.every(i => (i.getAttribute('alt') || '').trim().length >= 5); } },
            { label: 'The tagline has enough contrast (4.5:1 or better on white)',
              hint: '#bbbbbb on white is about 1.9:1. A darker gray like #595959 (7:1) passes.',
              test: ({ css }) => {
                  const rgb = v => (String(v).match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
                  const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
                  const fg = rgb(css('.tagline', 'color')); if (fg.length < 3) return false;
                  const L1 = lum(fg), L2 = lum([255, 255, 255]);
                  return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05) >= 4.5; } },
            { label: 'Headings go in order (Projects is an h2, not a jump to h3)',
              hint: 'After an h1, the next level is h2.',
              test: ({ doc }) => { const lv = [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(h => Number(h.tagName[1])); return lv.length >= 2 && lv.every((l, i) => i === 0 || l <= lv[i - 1] + 1); } },
            { label: 'A favicon shows in the browser tab',
              hint: 'Add <link rel="icon" href="favicon.svg"> inside <head>.',
              test: ({ doc }) => !!doc.querySelector('link[rel~="icon"][href]') }
        ]
    },
    // ---- Advanced HTML: The Muscles (Coach Cruz, Summit Strength Gym). WD2 2026-27 NOCTI prep
    // chapter, stored as chapter 20 (like Boot Camp = 17). Guided Notebook ch20.json days 2, 3, 5. ----
    'ch20-newsletter-form': {
        chapter: 20, chapterTitle: 'Advanced HTML: The Muscles', chapterUrl: '/year2/the-muscles-advanced-html.html',
        title: "Coach Cruz's Newsletter Form", points: 25, replaces: 'Forms', dropbox: 'Guided Notebook Day 2',
        filename: 'newsletter.html', type: 'html',
        intro: `<p><b>Text from Coach Cruz:</b> "People keep saying they signed up for the Summit Weekly, but my email service gets nothing. Some sign-ups come in as 'jordan at gmail' and ZIP codes like 897. And the Sign Me Up button doesn't do anything when I click it. Can you fix the form? My email service's sign-up address is <code>https://summitstrength.example/subscribe</code>."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li><code>action</code> is the address the form sends to. <code>method="post"</code> sends the data inside the request, which is what sign-ups use.</li>
              <li>Only fields with a <code>name</code> get sent. The name is the label the server sees, like <code>email=jordan@example.com</code>.</li>
              <li>A <code>&lt;label for="x"&gt;</code> belongs to the field with <code>id="x"</code>. A placeholder is a hint, not a label: it disappears when you type.</li>
              <li>The browser checks the form before it sends: <code>required</code>, <code>type="email"</code>, and <code>pattern</code>.</li>
              <li>A group of checkboxes or radio buttons goes in a <code>&lt;fieldset&gt;</code>, with the question as its <code>&lt;legend&gt;</code>.</li>
            </ul>`,
        code: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Newsletter - Summit Strength Gym</title>
  <style>
    body { font-family: Arial, sans-serif; background: #F4F6F8; color: #222222; margin: 0; }
    header { background: #1B3A5C; color: #FFFFFF; padding: 1rem 1.5rem; }
    main { padding: 1.5rem; max-width: 560px; }
    label { display: block; font-weight: bold; margin-top: 0.8rem; }
    input[type="text"], input[type="email"] { width: 100%; padding: 6px; box-sizing: border-box; }
    fieldset { margin-top: 1rem; border: 1px solid #9AA5B1; }
    fieldset label { display: inline; font-weight: normal; margin-right: 1rem; }
    button, input[type="button"] { margin-top: 1rem; background: #E8702A; color: #FFFFFF; border: 0; padding: 10px 18px; font-weight: bold; }
  </style>
</head>
<body>
  <header>
    <h1>Summit Strength Gym</h1>
  </header>
  <main>
    <h2>Get the Summit Weekly</h2>
    <p>Class changes, workout tips, and member specials every Monday.</p>

    <form>
      <input type="text" id="first-name" placeholder="First name">

      <label for="mail">Email</label>
      <input type="text" id="email" name="email">

      <label for="zip">ZIP code</label>
      <input type="text" id="zip" name="zip">

      <p>Which emails do you want?</p>
      <input type="checkbox" id="tips" name="topics" value="tips">
      <label for="tips">Workout tips</label>
      <input type="checkbox" id="schedule" name="topics" value="schedule">
      <label for="schedule">Class schedule changes</label>

      <input type="button" value="Sign Me Up">
    </form>
  </main>
</body>
</html>
`,
        checks: [
            { label: 'The form sends to Coach Cruz\'s email service: action="https://summitstrength.example/subscribe" and method="post"',
              hint: 'The <form> tag needs two attributes: where to send (action) and how (method). Sign-ups use post.',
              test: ({ doc }) => { const f = doc.querySelector('form'); return !!f && /summitstrength\.example\/subscribe/i.test(f.getAttribute('action') || '') && (f.getAttribute('method') || '').toLowerCase() === 'post'; } },
            { label: 'Every box has a label that matches it (for = id)',
              hint: 'The first name box only has a placeholder: give it a <label for="first-name">. And the Email label says for="mail", but the box\'s id is "email".',
              test: ({ doc }) => { const fields = [...doc.querySelectorAll('form input, form select, form textarea')].filter(el => !/^(submit|button|reset|hidden)$/i.test(el.type)); return fields.length >= 5 && fields.every(el => el.closest('label') || (el.id && doc.querySelector(`label[for="${el.id}"]`))); } },
            { label: 'Every box has a name, so its data gets sent',
              hint: 'Without name="…", the browser skips that box when it sends. Look at the first name box: name="firstName".',
              test: ({ doc }) => { const fields = [...doc.querySelectorAll('form input, form select, form textarea')].filter(el => !/^(submit|button|reset|hidden)$/i.test(el.type)); return fields.length >= 5 && fields.every(el => (el.getAttribute('name') || '').trim()); } },
            { label: 'The email box only takes an email address (type="email")',
              hint: 'type="text" takes anything, even "jordan at gmail". Change the email box to type="email".',
              test: ({ doc }) => { const e = doc.querySelector('#email'); return !!e && e.type === 'email'; } },
            { label: 'First name and email can\'t be left blank (required)',
              hint: 'Add the word required inside both <input> tags.',
              test: ({ doc }) => { const e = doc.querySelector('#email'), n = doc.querySelector('#first-name'); return !!e && !!n && e.required && n.required; } },
            { label: 'The ZIP code takes exactly 5 numbers',
              hint: 'Add pattern="[0-9]{5}" to the ZIP box, plus title="5 numbers" so people know why it was refused.',
              test: ({ doc }) => { const z = doc.querySelector('#zip'); if (!z) return false; const ok = v => { z.value = v; return z.checkValidity(); }; const r = !ok('897') && !ok('abcde') && !ok('897011') && ok('89701'); z.value = ''; return r; } },
            { label: 'The two email choices are grouped in a fieldset with a legend',
              hint: 'Wrap the question and both checkboxes in <fieldset>. Change <p>Which emails do you want?</p> to <legend>Which emails do you want?</legend>, right after <fieldset>.',
              test: ({ doc }) => { const boxes = [...doc.querySelectorAll('input[type="checkbox"]')]; return boxes.length >= 2 && boxes.every(b => { const fs = b.closest('fieldset'); const lg = fs && fs.querySelector('legend'); return lg && lg.textContent.trim().length >= 5; }); } },
            { label: 'The Sign Me Up button submits the form',
              hint: 'type="button" doesn\'t do anything by itself. Use <button type="submit">Sign Me Up</button>.',
              test: ({ doc }) => { const b = doc.querySelector('form button:not([type]), form button[type="submit"], form input[type="submit"]'); return !!b && /sign me up/i.test(b.textContent || b.value || ''); } }
        ]
    },

    'ch20-class-schedule': {
        chapter: 20, chapterTitle: 'Advanced HTML: The Muscles', chapterUrl: '/year2/the-muscles-advanced-html.html',
        title: "Coach Cruz's Class Schedule", points: 25, replaces: 'Tables', dropbox: 'Guided Notebook Day 3',
        filename: 'classes.html', type: 'html',
        intro: `<p><b>Email from Coach Cruz:</b> "A member who uses a screen reader says our class schedule is just a pile of words: it never says which time goes with which class. The Friday row sticks out past the edge, Sunday looks broken, and someone said we shouldn't build our header with a table. Can you clean it up?"</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>Tables are for <b>data</b> in rows and columns, never for laying out a page. Layout is CSS's job.</li>
              <li><code>&lt;caption&gt;</code> is the table's title. It goes right after <code>&lt;table&gt;</code>.</li>
              <li>Header cells are <code>&lt;th&gt;</code>, not <code>&lt;td&gt;</code> with bold. <code>scope="col"</code> tells a screen reader the cell heads a column.</li>
              <li>The header row goes in <code>&lt;thead&gt;</code>; the data rows go in <code>&lt;tbody&gt;</code>.</li>
              <li>Every row needs the same number of columns. <code>colspan="3"</code> makes one cell as wide as 3.</li>
            </ul>`,
        code: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Classes - Summit Strength Gym</title>
  <style>
    body { font-family: Arial, sans-serif; background: #F4F6F8; color: #222222; margin: 0; }
    header { background: #1B3A5C; color: #FFFFFF; padding: 0.8rem 1.5rem; display: flex; align-items: center; gap: 2rem; }
    header a { color: #FFFFFF; margin-right: 1rem; }
    main { padding: 1.5rem; }
    main table { border-collapse: collapse; background: #FFFFFF; min-width: 520px; }
    caption { text-align: left; font-weight: bold; padding: 0.5rem 0; }
    main th, main td { border: 1px solid #9AA5B1; padding: 6px 10px; text-align: left; }
    main th { background: #1B3A5C; color: #FFFFFF; }
  </style>
</head>
<body>
  <header>
    <table>
      <tr>
        <td><strong>SUMMIT STRENGTH</strong></td>
        <td><nav><a href="index.html">Home</a> <a href="classes.html">Classes</a> <a href="contact.html">Contact</a></nav></td>
      </tr>
    </table>
  </header>
  <main>
    <h2>Weekly Class Schedule</h2>
    <table>
      <tr>
        <td><b>Day</b></td>
        <td><b>Time</b></td>
        <td><b>Class</b></td>
        <td><b>Coach</b></td>
      </tr>
      <tr>
        <td>Monday</td><td>6:00 AM</td><td>Barbell Basics</td><td>Coach Cruz</td>
      </tr>
      <tr>
        <td>Monday</td><td>5:30 PM</td><td>Kettlebell Circuit</td><td>Coach Lee</td>
      </tr>
      <tr>
        <td>Wednesday</td><td>5:30 PM</td><td>Mobility &amp; Stretch</td><td>Coach Patel</td>
      </tr>
      <tr>
        <td>Friday</td><td>6:00 AM</td><td>Teen Strength (ages 14-17)</td><td>Coach Lee</td><td>Room B</td>
      </tr>
      <tr>
        <td>Saturday</td><td>9:00 AM</td><td>Open Gym</td><td>All coaches</td>
      <tr>
        <td>Sunday</td><td>Closed</td>
      </tr>
    </table>
  </main>
</body>
</html>
`,
        checks: [
            { label: 'The page header is laid out without a table',
              hint: 'Delete the <table>, <tr> and <td> tags around SUMMIT STRENGTH and the nav (keep what\'s inside them). The header\'s CSS already lines them up with flexbox.',
              test: ({ doc }) => !doc.querySelector('header table') && doc.querySelectorAll('table').length === 1 && !!doc.querySelector('header nav') },
            { label: 'The schedule has a caption',
              hint: 'Right after <table>, add <caption>Weekly class schedule</caption>.',
              test: ({ doc }) => { const c = doc.querySelector('main table caption'); return !!c && c.textContent.trim().length >= 5; } },
            { label: 'The header row uses <th>, not <td> with <b>',
              hint: 'Change each <td><b>Day</b></td> to <th>Day</th>. Bold is just a look; <th> tells the browser it\'s a heading.',
              test: ({ doc }) => { const t = doc.querySelector('main table'); const r = t && t.querySelector('tr'); return !!r && r.cells.length === 4 && [...r.cells].every(c => c.tagName === 'TH') && !r.querySelector('b'); } },
            { label: 'The header row is in <thead> and the classes are in <tbody>',
              hint: 'Put <thead> … </thead> around the header row and <tbody> … </tbody> around all the class rows.',
              test: ({ doc, code }) => { const t = doc.querySelector('main table'); return !!t && !!t.tHead && t.tHead.rows.length === 1 && /<tbody\b/i.test(code) && t.tBodies.length === 1 && t.tBodies[0].rows.length >= 6; } },
            { label: 'Each header cell says it heads a column (scope="col")',
              hint: 'Add scope="col" to all four <th> tags: <th scope="col">Day</th>.',
              test: ({ doc }) => { const ths = [...doc.querySelectorAll('main thead th')]; return ths.length === 4 && ths.every(th => (th.getAttribute('scope') || '').toLowerCase() === 'col'); } },
            { label: 'Every <tr> is closed with </tr>',
              hint: 'Count the <tr> and </tr> tags. Look at the end of the Saturday row.',
              test: ({ code }) => count(code, /<tr\b/gi) === count(code, /<\/tr>/gi) },
            { label: 'Every class row has exactly 4 columns: Day, Time, Class, Coach',
              hint: 'The Friday row has a 5th cell. Room B isn\'t a column: put it with the class name, like Teen Strength (ages 14-17), Room B.',
              test: ({ doc }) => { const t = doc.querySelector('main table'); if (!t || !t.tBodies.length) return false; const rows = [...t.tBodies[0].rows]; return rows.length >= 6 && rows.every(r => [...r.cells].reduce((n, c) => n + (c.colSpan || 1), 0) === 4) && /room b/i.test(t.textContent); } },
            { label: 'Sunday\'s "Closed" stretches across the last 3 columns (colspan="3")',
              hint: 'One cell can be as wide as 3: <td colspan="3">Closed</td>.',
              test: ({ doc }) => { const r = [...doc.querySelectorAll('main tbody tr')].find(x => /sunday/i.test(x.textContent)); return !!r && [...r.cells].some(c => c.colSpan === 3 && /closed/i.test(c.textContent)); } }
        ]
    },

    'ch20-form-check': {
        chapter: 20, chapterTitle: 'Advanced HTML: The Muscles', chapterUrl: '/year2/the-muscles-advanced-html.html',
        title: "Coach Cruz's Free-Trial Check", points: 25, replaces: 'Forms + JavaScript', dropbox: 'Guided Notebook Day 4',
        filename: 'script.js', type: 'js',
        intro: `<p><b>Text from Coach Cruz:</b> "My nephew wrote a script so the free-trial form catches bad phone numbers before it sends. Now the message shows up when people just click a checkbox, good phone numbers get yelled at, and forms with mistakes still go through. Can you fix it?"</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>The browser's own checks (<code>required</code>, <code>pattern</code>) can't do everything. HTML can't say "pick <b>at least one</b> checkbox", so JavaScript checks it.</li>
              <li>Listen for the form's <code>"submit"</code> event, not a click. Submit happens whether people click the button or press Enter.</li>
              <li><code>event.preventDefault()</code> stops the form from sending. Only call it when something is wrong.</li>
              <li><code>=</code> puts a value in. To compare, use <code>===</code> (is equal) or <code>!==</code> (is not equal).</li>
              <li><code>getElementById</code> needs the exact id from the page. When everything is right, clear the old message.</li>
              <li>To test: type in the preview and click <b>Start My Free Trial</b>.</li>
            </ul>`,
        template: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>body{font-family:Arial,sans-serif;background:#F4F6F8;color:#222;margin:0}header{background:#1B3A5C;color:#fff;padding:.8rem 1.2rem}header h1{margin:0;font-size:1.3rem}main{padding:1rem 1.2rem;max-width:520px}label{display:block;font-weight:bold;margin-top:.7rem}input[type=text],input[type=tel]{width:100%;padding:6px;box-sizing:border-box}fieldset{margin-top:.9rem;border:1px solid #9AA5B1}fieldset label{display:inline;font-weight:normal;margin-right:.8rem}button{margin-top:1rem;background:#E8702A;color:#fff;border:0;padding:10px 18px;font-weight:bold;cursor:pointer}#trial-error{color:#B3261E;font-weight:bold;min-height:1.2em}#sent{color:#1a7f37;font-weight:bold}</style></head><body>
<header><h1>Summit Strength Gym</h1></header>
<main>
<h2>Free 7-Day Trial</h2>
<form id="trial-form" action="https://summitstrength.example/trial" method="post">
  <label for="name">Name</label>
  <input type="text" id="name" name="name">
  <label for="phone">Phone</label>
  <input type="tel" id="phone" name="phone">
  <fieldset>
    <legend>Your goals (pick at least one)</legend>
    <input type="checkbox" id="g-strength" name="goals" value="strength"><label for="g-strength">Get stronger</label>
    <input type="checkbox" id="g-cardio" name="goals" value="cardio"><label for="g-cardio">Cardio</label>
    <input type="checkbox" id="g-classes" name="goals" value="classes"><label for="g-classes">Try classes</label>
  </fieldset>
  <p id="trial-error" aria-live="polite"></p>
  <button type="submit">Start My Free Trial</button>
</form>
<p id="sent"></p>
</main>
<script>
// Lab page only (not your code): the preview can't really send a form, so the button acts it out.
document.querySelector('#trial-form button').addEventListener('click', function (e) {
  e.preventDefault();
  var f = document.getElementById('trial-form'), ev = new Event('submit', { cancelable: true, bubbles: true });
  var sent = f.dispatchEvent(ev);
  document.getElementById('sent').textContent = sent ? '✅ Sent to the gym! (A real form would leave this page now.)' : '';
});
<\/script>
{{JS}}
</body></html>`,
        scenario: `const f = document.getElementById('trial-form'), p = document.getElementById('phone'), box = document.getElementById('trial-error');
const goals = [...document.querySelectorAll('input[name="goals"]')];
const run = (tag, phone, pick) => { p.value = phone; goals.forEach((g, i) => { g.checked = pick && i === 0; });
  const ev = new Event('submit', { cancelable: true, bubbles: true }); f.dispatchEvent(ev);
  __state.calls.push(tag + '|' + ev.defaultPrevented + '|' + (box ? box.textContent.trim() : '')); };
run('short', '775-555-014', true);
run('good', '(775) 555-0142', true);
run('nogoal', '775 555 0142', false);`,
        watch: [],
        code: `// Summit Strength Gym: check the free-trial form before it sends.
const form = document.getElementById("trial-form");
const phone = document.getElementById("phone");
const error = document.getElementById("form-error");

form.addEventListener("click", function (event) {
  // keep only the numbers: "(775) 555-0142" becomes "7755550142"
  const digits = phone.value.replace(/\\D/g, "");
  const goals = document.querySelectorAll('input[name="goals"]:checked');

  if (digits.length = 10) {
    error.textContent = "Phone numbers need 10 digits, like 775-555-0142.";
    phone.focus();
  } else if (goals.length === 0) {
    error.textContent = "Pick at least one goal.";
  }
});
`,
        checks: [
            { label: 'The check runs when the form is submitted (a "submit" listener on the form)',
              hint: 'A click listener on the form runs every time someone clicks anything in it, even a checkbox. Listen for "submit" instead.',
              test: ({ code }) => /form\s*\.\s*addEventListener\s*\(\s*["'`]submit["'`]/.test(code) },
            { label: 'The script finds the message box (the id matches the page)',
              hint: 'The page\'s message box is <p id="trial-error">. Compare it to the id on line 4.',
              test: ({ code }) => /getElementById\s*\(\s*["'`]trial-error["'`]\s*\)|querySelector\s*\(\s*["'`]#trial-error["'`]\s*\)/.test(code) },
            { label: 'A phone number with only 9 digits is stopped, with the 10-digit message',
              hint: 'digits.length = 10 puts 10 in; it doesn\'t compare. You want "if it is NOT 10": !== 10. And a stopped form needs event.preventDefault().',
              test: ({ state }) => { const r = (state.calls.find(c => c.startsWith('short|')) || '').split('|'); return r[1] === 'true' && /10/.test(r[2] || ''); } },
            { label: 'A form with no goal picked is stopped, with a message',
              hint: 'The goals message shows, but the form still sends. Add event.preventDefault() in that branch too.',
              test: ({ state }) => { const r = (state.calls.find(c => c.startsWith('nogoal|')) || '').split('|'); return r[1] === 'true' && /goal/i.test(r[2] || ''); } },
            { label: 'A good form goes through, and the old message is cleared',
              hint: 'Don\'t call preventDefault when everything is right. Add an else that empties the message: error.textContent = "";',
              test: ({ state }) => { const s = (state.calls.find(c => c.startsWith('short|')) || '').split('|'), r = (state.calls.find(c => c.startsWith('good|')) || '').split('|'); return !!s[2] && r.length === 3 && r[1] === 'false' && r[2] === ''; } },
            { label: 'No errors in the Console when the form is checked',
              hint: 'Most errors here come from the wrong id (the message box is null). Fix that check first.',
              test: ({ state }) => state.errors.length === 0 && !!(state.calls.find(c => c.startsWith('short|')) || '').split('|')[2] }
        ]
    },

    'ch20-stylesheet': {
        chapter: 20, chapterTitle: 'Advanced HTML: The Muscles', chapterUrl: '/year2/the-muscles-advanced-html.html',
        title: 'The Summit Strength Stylesheet', points: 25, replaces: 'One Stylesheet', dropbox: 'Guided Notebook Day 5',
        filename: 'style.css', type: 'css',
        intro: `<p><b>Message from Coach Cruz:</b> "All five of our pages use this one <code>style.css</code>, so when it breaks, everything breaks. The gym name in the header is black on navy, the section titles aren't navy, the nav links don't turn orange when I point at them, and the quote is missing its orange stripe."</p>
            <p class="mb-1"><b>What you need to know:</b></p>
            <ul class="mb-0">
              <li>One linked stylesheet styles every page. Fix it once and all five pages are fixed.</li>
              <li>An element selector has no dot: <code>h2</code> styles every h2. A dot means a class: <code>.h2</code> only styles <code>class="h2"</code>.</li>
              <li>Link states go in this order: <code>:link</code>, <code>:visited</code>, <code>:hover</code>, <code>:active</code> ("<b>L</b>o<b>V</b>e <b>HA</b>te"). A later rule wins a tie, so hover has to come after link and visited.</li>
              <li>Every line ends with <code>;</code>, every hex color starts with <code>#</code>, and every <code>{</code> needs a <code>}</code>.</li>
              <li>The preview is one page of the gym's site, using your stylesheet.</li>
            </ul>`,
        template: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>{{CSS}}</style></head><body>
<header><h1>Summit Strength Gym</h1><nav><a href="#home">Home</a> &nbsp; <a href="#classes">Classes</a> &nbsp; <a href="#trainers">Trainers</a> &nbsp; <a href="#membership">Membership</a> &nbsp; <a href="#contact">Contact</a></nav></header>
<main style="padding:1.5rem"><h2>Meet Our Trainers</h2>
<article><h3>Coach Marisol Cruz</h3><p>Certified strength coach. Teaches Barbell Basics and Teen Strength.</p></article>
<h2>What Members Say</h2>
<blockquote><p>"I couldn't do one push-up in September. Now I do twenty."</p><cite>Jordan R., member since 2026</cite></blockquote>
</main>
<footer style="padding:1rem 1.5rem">&copy; 2027 Summit Strength Gym, Carson City, NV</footer>
</body></html>`,
        code: `/* Summit Strength Gym: one stylesheet for every page */
/* Colors: navy #1B3A5C, orange #E8702A, dark orange #C4561A, light gray #F4F6F8, text #222222 */

body {
  font-family: Arial, Helvetica, sans-serif;
  background-color: #F4F6F8;
  color: #222222;
  margin: 0;
}

header {
  background-color: #1B3A5C;
  padding: 1rem 1.5rem;
}

h1 {
  color: #FFFFFF
  font-size: 2rem;
}

.h2 {
  color: #1B3A5C;
}

/* Nav links: white, orange when you point at them, dark orange while clicking */
nav a:hover { color: #E8702A; }
nav a:link { color: #FFFFFF; }
nav a:visited { color: #FFFFFF; }

blockquote {
  border-left: 6px solid E8702A;
  font-style: italic;
  margin: 1rem 0;
  padding-left: 1rem;
}

article {
  background-color: #FFFFFF;
  border: 1px solid #9AA5B1;
  border-radius: 8px;
  padding: 1rem;
`,
        checks: [
            { label: 'The gym name (h1) is white and 2rem',
              hint: 'One line in the h1 rule is missing its semicolon, so the browser throws away that line and the next one.',
              test: ({ css }) => css('h1', 'color') === 'rgb(255, 255, 255)' && css('h1', 'fontSize') === '32px' },
            { label: 'Every h2 is navy (#1B3A5C)',
              hint: 'The rule says .h2 (a class). The page\'s headings are plain <h2> tags, so the selector is h2 with no dot.',
              test: ({ css }) => css('h2', 'color') === 'rgb(27, 58, 92)' },
            { label: 'The nav links are white',
              hint: 'Check that nav a:link and nav a:visited are both still there and spelled right.',
              test: ({ css }) => css('nav a', 'color') === 'rgb(255, 255, 255)' },
            { label: 'Link states are in LoVe HAte order: :link, :visited, :hover, :active',
              hint: 'Move nav a:hover below nav a:visited, then add nav a:active { color: #C4561A; } at the end of the link rules.',
              test: ({ code }) => { const at = re => { const m = re.exec(code); return m ? m.index : -1; }; const l = at(/nav\s+a:link\b/), v = at(/nav\s+a:visited\b/), h = at(/nav\s+a:hover\b/), a = at(/nav\s+a:active\b/); return l >= 0 && l < v && v < h && h < a; } },
            { label: 'The testimonial quote has a solid orange stripe on the left',
              hint: 'Every hex color starts with #. Look at the border-left line in blockquote.',
              test: ({ css }) => css('blockquote', 'borderLeftColor') === 'rgb(232, 112, 42)' && css('blockquote', 'borderLeftStyle') === 'solid' },
            { label: 'The trainer article is a white card with a gray border',
              hint: 'Check the article rule: white background, a 1px solid border, rounded corners.',
              test: ({ css }) => css('article', 'backgroundColor') === 'rgb(255, 255, 255)' && css('article', 'borderTopStyle') === 'solid' },
            { label: 'Every { has a matching }',
              hint: 'Count the { and } signs. The last rule never closes.',
              test: ({ code }) => count(code, /\{/g) === count(code, /\}/g) }
        ]
    }
};
